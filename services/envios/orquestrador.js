// Orquestrador dos envios ao Telegram. Um processo em segundo plano pega os trabalhos da fila
// (SQLite), processa fotos e vídeo, envia na ordem desejada (álbum de fotos -> vídeo completo)
// e grava cada passo no banco. Se o programa fechar, ao abrir de novo o que estava pela metade
// é retomado sem repetir o que o Telegram já confirmou.
const fs = require('node:fs');
const path = require('node:path');
const { consultar, consultarUm, executar, atualizar, configuracao, salvarConfiguracao } = require('./bd');
const { criarEsquema } = require('./esquema');
const fila = require('./fila');
const midia = require('./midia');
const telegram = require('./telegram');
const mensagem = require('./mensagem');
const recebimentos = require('./recebimentos');
const registro = require('./registro');
const { agora, formatarTempo, megabytes, MB } = require('./util');
const { uploadsDirectory: pastaUploads } = require('../../config/paths');

const { Interrupcao } = telegram;
const retencaoDias = Math.max(0, Number.parseFloat(process.env.RETENCAO_DIAS ?? '7') || 0);

const vivos = new Map(); // progresso ao vivo por arquivo (não precisa ir para o banco a cada passo)
const solicitacoes = new Map(); // trabalho -> { tipo: 'pausar' | 'cancelar' } pedido pelo usuário
let atual = null;
let rodando = false;
let pedido = false;

const hora = () => new Date().toLocaleTimeString('pt-BR', { hour12: false });
const comEtapa = (erro, etapa, arquivoId) => Object.assign(erro, { etapa, arquivoId });
const listaDe = (texto) => fila.json(texto, []);
const normalizar = (lista) => lista.map((chat) => telegram.chatAtual(chat));

class Execucao {
  constructor(trabalho) {
    this.trabalho = trabalho;
    this.id = trabalho.id;
    this.log = fila.json(trabalho.log, []);
    this.controlador = new AbortController();
    this.inicio = Date.now();
    this.destinos = telegram.destinos();
  }

  registrar(texto, nivel = 'info') {
    this.log.push({ t: agora(), msg: texto, nivel });
    if (this.log.length > 300) this.log.shift();
    registro.info(`[${this.trabalho.codigo}] ${texto}`);
  }

  salvarLog() {
    return atualizar('envio_trabalhos', this.id, { log: JSON.stringify(this.log) });
  }

  solicitacao() {
    return solicitacoes.get(this.id)?.tipo || null;
  }

  verificar() {
    const tipo = this.solicitacao();
    if (tipo) throw new Interrupcao(tipo);
  }
}

const atualizarItem = (id, campos) => atualizar('envio_arquivos', id, { ...campos, atualizado_em: agora() });

async function sincronizarEquipamento(id, status, erro = null, extra = {}) {
  const colunas = ['telegram_status = ?', 'telegram_erro = ?'];
  const valores = [status, erro];
  if (extra.enviadoEm) { colunas.push('telegram_enviado_em = ?'); valores.push(extra.enviadoEm); }
  if (extra.mensagens !== undefined) { colunas.push('telegram_message_ids = ?'); valores.push(extra.mensagens); }
  await executar(`UPDATE equipamentos_cadastrados SET ${colunas.join(', ')} WHERE id = ?`, [...valores, id]).catch(() => {});
}

// ───────────── Limite que o Telegram realmente aceita ─────────────
// O Telegram diz 50 MB, mas na prática pode recusar antes. Quando recusa por tamanho, o sistema
// guarda o tamanho recusado e passa a mirar abaixo dele nos próximos vídeos.
async function alvoAprendido() {
  const aprendido = Number(await configuracao('telegram_video_max_bytes'));
  return aprendido ? Math.min(midia.alvoArquivoBytes, aprendido) : midia.alvoArquivoBytes;
}

// Quanto o Telegram aceita num álbum com fotos e vídeo juntos (aprendido quando recusa).
async function orcamentoDoAlbum() {
  const aprendido = Number(await configuracao('telegram_album_max_bytes'));
  return aprendido ? Math.min(midia.alvoArquivoBytes, aprendido) : midia.alvoArquivoBytes;
}

async function aprenderAlbum(tamanhoRecusado) {
  const novo = Math.max(4 * MB, Math.floor(tamanhoRecusado * 0.8));
  const atual = Number(await configuracao('telegram_album_max_bytes')) || Infinity;
  if (novo < atual) await salvarConfiguracao('telegram_album_max_bytes', novo);
}

async function aprenderLimite(tamanhoRecusado) {
  const novo = Math.max(4 * MB, Math.floor(tamanhoRecusado * 0.85));
  const atual = Number(await configuracao('telegram_video_max_bytes')) || Infinity;
  if (novo < atual) await salvarConfiguracao('telegram_video_max_bytes', novo);
}

// ───────────── Processamento ─────────────
const referenciaProcessada = (arquivo, item) => (path.dirname(arquivo) === midia.pastaCache ? `cache:${path.basename(arquivo)}` : item.arquivo_original);

async function processarItem(exec, item) {
  const inicio = Date.now();
  const numero = item.tentativas + 1;
  const etapa = item.tipo === 'foto' ? 'processamento_foto' : 'compressao_video';
  await atualizarItem(item.id, { status: 'em_processamento', tentativas: numero, erro: null, etapa_falha: null });
  vivos.set(item.id, { progProc: 0 });
  try {
    const caminho = fila.caminhoDoUpload(item.arquivo_original);
    exec.registrar(`${item.rotulo}: validando e preparando ${item.nome_arquivo}.`);
    await midia.validarMidia(caminho, item.tipo);
    const tamanhoOriginal = fs.statSync(caminho).size;
    let campos;
    if (item.tipo === 'foto') {
      const foto = await midia.processarFoto(caminho);
      campos = { arquivo_processado: referenciaProcessada(foto.arquivo, item), tamanho_processado: foto.tamanho, formato: path.extname(foto.arquivo).slice(1).toLowerCase() };
      exec.registrar(`${item.rotulo}: ${foto.otimizada ? `otimizada (${megabytes(tamanhoOriginal)} → ${megabytes(foto.tamanho)} MB)` : 'já é leve, enviada como está'}.`);
    } else {
      const resultado = await midia.processarVideo(caminho, {
        alvoBytes: await alvoAprendido(),
        sinal: exec.controlador.signal,
        aoLog: (texto, nivel) => exec.registrar(`${item.rotulo}: ${texto}`, nivel),
        aoTentativa: (t) => vivos.set(item.id, { ...vivos.get(item.id), tentativaProc: t.tentativa, totalProc: t.total }),
        aoProgresso: (p) => vivos.set(item.id, { ...vivos.get(item.id), progProc: p.percentual, restanteProcS: p.restanteS, tentativaProc: p.tentativa, totalProc: p.total })
      });
      campos = {
        arquivo_processado: referenciaProcessada(resultado.video.arquivo, item), tamanho_processado: resultado.video.tamanho,
        formato: resultado.sonda.formato, duracao_s: resultado.sonda.duracaoSegundos,
        largura: resultado.plano?.largura || resultado.sonda.largura, altura: resultado.plano?.altura || resultado.sonda.altura
      };
    }
    await atualizarItem(item.id, { ...campos, tamanho_original: tamanhoOriginal, status: 'processado', processamento_ms: item.processamento_ms + (Date.now() - inicio) });
    vivos.set(item.id, { progProc: 100 });
    await fila.registrarTentativa({ trabalhoId: exec.id, arquivoId: item.id, numero, etapa, resultado: 'ok', inicio });
    await exec.salvarLog();
  } catch (erro) {
    if (exec.solicitacao() || erro instanceof Interrupcao) {
      await atualizarItem(item.id, { status: 'aguardando_processamento' });
      throw new Interrupcao(exec.solicitacao() || 'pausar');
    }
    let motivo = String(erro.message || 'Falha no processamento.').slice(0, 500);
    if (/não encontrado/i.test(motivo)) {
      motivo = `${item.rotulo} (${item.nome_arquivo}): o arquivo não existe mais no servidor (foi apagado ou movido). Abra Editar no equipamento e envie o arquivo de novo.`;
    }
    await atualizarItem(item.id, { status: 'falhou', etapa_falha: etapa, erro: motivo, processamento_ms: item.processamento_ms + (Date.now() - inicio) });
    await fila.registrarTentativa({ trabalhoId: exec.id, arquivoId: item.id, numero, etapa, resultado: 'erro', erro: motivo, inicio });
    registro.erro(`Falha no processamento de ${item.nome_arquivo}`, { erro: erro.message });
    exec.registrar(`${item.rotulo}: ${motivo}`, 'erro');
    throw comEtapa(new Error(motivo), etapa, item.id);
  }
}

async function processarArquivos(exec) {
  const itens = await fila.itensDoTrabalho(exec.id);
  for (const item of itens.filter((registro_) => registro_.status === 'aguardando_processamento')) {
    exec.verificar();
    await processarItem(exec, item);
  }
}

// ───────────── Envio ─────────────
async function enviarGrupo(exec, destino, itens, enviarFn, { reduzivel = false } = {}) {
  exec.verificar();
  const total = itens.reduce((soma, item) => soma + (item.tamanho_processado || 0), 0);
  const estado = { enviado: 0, ultimaAtualizacao: 0 };
  const inicio = Date.now();
  for (const item of itens) {
    await atualizarItem(item.id, { status: 'enviando', tentativas: item.tentativas + 1, erro: null, etapa_falha: null });
  }
  const atualizarVivos = (forcar = false) => {
    if (!forcar && Date.now() - estado.ultimaAtualizacao < 250) return;
    estado.ultimaAtualizacao = Date.now();
    const segundos = (Date.now() - inicio) / 1000;
    const velocidade = segundos > 0.5 && estado.enviado ? estado.enviado / segundos : null;
    for (const item of itens) {
      vivos.set(item.id, {
        ...vivos.get(item.id), progEnv: total ? Math.min(99, Math.floor((estado.enviado / total) * 100)) : 0,
        enviadoBytes: estado.enviado, totalBytes: total, velocidadeBps: velocidade,
        restanteEnvS: velocidade ? Math.max(0, (total - estado.enviado) / velocidade) : null
      });
    }
  };
  atualizarVivos(true);
  const ctx = {
    sinal: exec.controlador.signal,
    aoBytes: (bytes) => { exec.verificar(); estado.enviado += bytes; atualizarVivos(); },
    marcarBytes: () => { const antes = estado.enviado; return () => { estado.enviado = antes; }; },
    aoAviso: (texto) => exec.registrar(texto, 'aviso'),
    aoTentativa: ({ rotulo, tentativa, total: tentativas, erro, espera }) => {
      exec.registrar(`${rotulo}: ${erro}. Nova tentativa ${tentativa + 1} de ${tentativas} em ${Math.round(espera / 1000)} s.`, 'aviso');
      fila.registrarTentativa({ trabalhoId: exec.id, arquivoId: itens[0].id, numero: tentativa, etapa: 'envio_telegram', resultado: 'erro', erro, inicio: Date.now() - 1000 }).catch(() => {});
    }
  };
  try {
    const idsAlinhados = await enviarFn(ctx);
    const duracao = Date.now() - inicio;
    for (const [indice, item] of itens.entries()) {
      const mensagens = [...listaDe(item.mensagem_ids), { chatId: telegram.chatAtual(destino), messageId: idsAlinhados[indice] ?? idsAlinhados[0] }];
      const confirmados = [...new Set([...normalizar(listaDe(item.destinos_ok)), telegram.chatAtual(destino)])];
      const completo = normalizar(exec.destinos).every((chat) => confirmados.includes(chat));
      await atualizarItem(item.id, {
        mensagem_ids: JSON.stringify(mensagens), destinos_ok: JSON.stringify(confirmados), envio_ms: item.envio_ms + duracao,
        status: completo ? 'concluido' : 'enviando', concluido_em: completo ? agora() : null
      });
      if (completo) vivos.set(item.id, { ...vivos.get(item.id), progEnv: 100, restanteEnvS: 0 });
      await fila.registrarTentativa({ trabalhoId: exec.id, arquivoId: item.id, numero: item.tentativas + 1, etapa: 'envio_telegram', resultado: 'ok', inicio });
    }
    await exec.salvarLog();
  } catch (erro) {
    if (erro instanceof Interrupcao || exec.solicitacao()) {
      for (const item of itens) await atualizarItem(item.id, { status: 'aguardando_envio' });
      throw new Interrupcao(exec.solicitacao() || erro.motivo || 'pausar');
    }
    const motivo = telegram.traduzirErro(erro).slice(0, 500);
    exec.registrar(`Envio recusado (${itens.map((item) => item.rotulo).join(', ')}; ${megabytes(erro.tamanhoBytes || total)} MB; ${erro.metodo || 'envio'}): ${erro.message}`, 'aviso');
    if (reduzivel && erro.status === 413) {
      // O Telegram recusou por tamanho: quem chamou comprime de novo, menor, e tenta outra vez.
      for (const item of itens) await atualizarItem(item.id, { status: 'aguardando_envio' });
      throw Object.assign(new Error('Recusado por tamanho.'), { reduzir: true, tamanhoRecusado: erro.tamanhoBytes || total });
    }
    for (const item of itens) await atualizarItem(item.id, { status: 'falhou', etapa_falha: 'envio_telegram', erro: motivo });
    await fila.registrarTentativa({ trabalhoId: exec.id, arquivoId: itens[0].id, numero: itens[0].tentativas + 1, etapa: 'envio_telegram', resultado: 'erro', erro: motivo, inicio });
    registro.erro('Falha no envio ao Telegram', { trabalho: exec.trabalho.codigo, erro: erro.message });
    exec.registrar(`Falha no envio: ${motivo}`, 'erro');
    throw comEtapa(new Error(motivo), 'envio_telegram', itens[0].id);
  }
}

// Fotos: refaz com resolução e qualidade menores (1280, 1024 e 800 px).
const PERFIS_FOTO = [{ ladoMaximo: 1280, qualidade: 5 }, { ladoMaximo: 1024, qualidade: 7 }, { ladoMaximo: 800, qualidade: 9 }];

async function reduzirFotos(exec, itens, passo) {
  const perfil = PERFIS_FOTO[passo];
  exec.registrar(`O Telegram recusou as fotos por tamanho. Refazendo menores (até ${perfil.ladoMaximo} px, tentativa ${passo + 1} de ${PERFIS_FOTO.length}).`, 'aviso');
  const novos = [];
  for (const item of itens) {
    const original = fila.caminhoDoUpload(item.arquivo_original);
    const foto = await midia.processarFoto(original, { ...perfil, forcar: true });
    await atualizarItem(item.id, { arquivo_processado: referenciaProcessada(foto.arquivo, item), tamanho_processado: foto.tamanho, status: 'aguardando_envio' });
    novos.push(await fila.obterItem(item.id));
  }
  return novos;
}

// Vídeo: comprime de novo mirando 80%, 60% e 45% do tamanho que o Telegram recusou (sempre a
// partir do original), e lembra o limite para os próximos vídeos.
async function reduzirVideo(exec, item, tamanhoRecusado, passo) {
  const fator = [0.8, 0.6, 0.45][passo];
  const meta = Math.floor(tamanhoRecusado * fator);
  await aprenderLimite(tamanhoRecusado);
  exec.registrar(`O Telegram recusou o vídeo (${megabytes(tamanhoRecusado)} MB). Comprimindo de novo, menor: meta de ${megabytes(meta)} MB (tentativa ${passo + 1} de 3).`, 'aviso');
  await atualizarItem(item.id, { status: 'em_processamento' });
  const inicio = Date.now();
  const original = fila.caminhoDoUpload(item.arquivo_original);
  vivos.set(item.id, { progProc: 0 });
  const resultado = await midia.processarVideo(original, {
    alvoBytes: meta, forcar: true, sinal: exec.controlador.signal,
    aoLog: (texto, nivel) => exec.registrar(`${item.rotulo}: ${texto}`, nivel),
    aoProgresso: (p) => vivos.set(item.id, { ...vivos.get(item.id), progProc: p.percentual, restanteProcS: p.restanteS, tentativaProc: p.tentativa, totalProc: p.total })
  });
  vivos.set(item.id, { progProc: 100 });
  await atualizarItem(item.id, {
    arquivo_processado: referenciaProcessada(resultado.video.arquivo, item), tamanho_processado: resultado.video.tamanho,
    largura: resultado.plano?.largura || item.largura, altura: resultado.plano?.altura || item.altura,
    processamento_ms: item.processamento_ms + (Date.now() - inicio), status: 'aguardando_envio'
  });
  return fila.obterItem(item.id);
}

const caminhoProcessado = (item) => fila.caminhoDoUpload(item.arquivo_processado || item.arquivo_original);

// "Tudo junto": se algo falha no meio (por exemplo, o vídeo), o que já foi publicado deste
// equipamento é removido do chat, para nunca ficar só parte dos arquivos. No próximo envio tudo vai
// junto. Com `destino`, só mexe nesse chat (um destino já completo em outro chat é preservado).
async function desfazerPublicacaoParcial(exec, destino = null) {
  const alvo = destino ? telegram.chatAtual(destino) : null;
  let removidas = 0;
  let mantidas = 0;
  for (const item of await fila.itensDoTrabalho(exec.id)) {
    const mensagens = listaDe(item.mensagem_ids);
    const paraApagar = mensagens.filter((mensagem) => !alvo || telegram.chatAtual(mensagem.chatId) === alvo);
    if (!paraApagar.length) continue;
    const resultado = telegram.configurado() ? await telegram.apagarMensagens(paraApagar, { ignorarErros: true }) : { apagadas: 0, falhas: paraApagar.length, falhados: paraApagar };
    removidas += resultado.apagadas;
    mantidas += resultado.falhas;
    const restantes = [...mensagens.filter((mensagem) => !paraApagar.includes(mensagem)), ...resultado.falhados];
    const destinosOk = [...new Set(restantes.map((mensagem) => telegram.chatAtual(mensagem.chatId)))];
    const completo = normalizar(exec.destinos).every((chat) => destinosOk.includes(chat));
    await atualizarItem(item.id, {
      mensagem_ids: JSON.stringify(restantes), destinos_ok: JSON.stringify(destinosOk),
      status: completo ? 'concluido' : 'aguardando_envio', concluido_em: completo ? item.concluido_em : null
    });
    vivos.delete(item.id);
  }
  if (removidas) exec.registrar(`Nada ficou publicado pela metade: ${removidas} mensagem(ns) já enviada(s) foram removidas do chat. No próximo envio, fotos e vídeo vão juntos.`, 'aviso');
  if (mantidas) exec.registrar(`${mantidas} mensagem(ns) não puderam ser removidas agora (sem conexão?) e ficam registradas: não serão enviadas de novo.`, 'aviso');
}

async function enviar(exec) {
  const equipamento = exec.equipamento;
  const itens = await fila.itensDoTrabalho(exec.id);
  const pendente = (item) => !fila.STATUS_FINAIS_ARQUIVO.includes(item.status);
  for (const item of itens.filter((registro_) => registro_.status === 'processado')) await atualizarItem(item.id, { status: 'aguardando_envio' });
  const fotos = itens.filter((item) => item.tipo === 'foto' && pendente(item));
  const texto = itens.find((item) => item.tipo === 'texto' && pendente(item));
  let video = itens.find((item) => item.tipo === 'video' && pendente(item));
  if (!fotos.length && !texto && !video) return;
  if (!telegram.configurado()) throw comEtapa(new Error('Configure TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no arquivo .env.'), 'envio_telegram');
  for (const item of [...fotos, ...(video ? [video] : [])]) {
    const caminho = caminhoProcessado(item);
    if (!caminho || !fs.existsSync(caminho)) throw comEtapa(new Error(`O arquivo processado de "${item.rotulo}" não foi encontrado. Use "Reprocessar" nesse arquivo.`), 'envio_telegram', item.id);
  }
  await atualizar('envio_trabalhos', exec.id, { status: 'enviando' });
  exec.registrar(`Enviando ${fotos.length} foto(s)${video ? ' e o vídeo' : ''} para ${exec.destinos.length} destino(s).`);
  const legenda = mensagem.legendaDoEquipamento(equipamento);
  const faltaEnviar = (lista, destino) => lista.filter((item) => !normalizar(listaDe(item.destinos_ok)).includes(telegram.chatAtual(destino)));

  for (const destino of exec.destinos) {
   try {
    // 0) O ideal: fotos e vídeo no MESMO álbum, quando couberem juntos. Se o Telegram recusar (ou não
    //    couber), o sistema aprende o limite e segue o plano B: álbum de fotos e depois o vídeo.
    if (fotos.length && fotos.length <= 9 && video
      && faltaEnviar(fotos, destino).length === fotos.length && faltaEnviar([video], destino).length === 1) {
      const juntos = [...fotos, video];
      const total = juntos.reduce((soma, item) => soma + (item.tamanho_processado || 0), 0);
      const orcamento = await orcamentoDoAlbum();
      if (total <= orcamento) {
        try {
          exec.registrar(`Tentando enviar as fotos e o vídeo no mesmo álbum (${megabytes(total)} MB no total).`);
          await enviarGrupo(exec, destino, juntos, (ctx) => telegram.enviarAlbumMisto(destino, [
            ...fotos.map((item, indice) => ({ tipo: 'foto', arquivo: caminhoProcessado(item), legenda: indice === 0 ? legenda : null })),
            { tipo: 'video', arquivo: caminhoProcessado(video), largura: video.largura, altura: video.altura, duracaoSegundos: video.duracao_s }
          ], ctx), { reduzivel: true });
          continue; // álbum único enviado: próximo destino
        } catch (erro) {
          if (!erro.reduzir) throw erro;
          await aprenderAlbum(erro.tamanhoRecusado);
          exec.registrar('O Telegram não aceitou fotos e vídeo juntos neste tamanho. Enviando o álbum de fotos e depois o vídeo.', 'aviso');
        }
      } else {
        exec.registrar(`Fotos e vídeo somam ${megabytes(total)} MB, mais do que cabe em um álbum (${megabytes(orcamento)} MB). Enviando o álbum de fotos e depois o vídeo.`);
      }
    }
    // 1) Fotos: todas em um único álbum (o Telegram aceita até 10 por álbum). Sem fotos, só o texto.
    const fotosDoDestino = faltaEnviar(fotos, destino);
    if (fotosDoDestino.length) {
      if (fotosDoDestino.length > 10) exec.registrar('O Telegram limita o álbum a 10 fotos: as demais vão em um segundo álbum.', 'aviso');
      for (let inicio = 0; inicio < fotosDoDestino.length; inicio += 10) {
        let grupo = fotosDoDestino.slice(inicio, inicio + 10);
        for (let passo = 0; ; passo += 1) {
          try {
            await enviarGrupo(exec, destino, grupo, (ctx) => telegram.enviarFotos(
              destino, grupo.map((item) => ({ arquivo: caminhoProcessado(item) })), inicio === 0 ? legenda : `${legenda}\n\n(continuação das fotos)`, ctx
            ), { reduzivel: passo < PERFIS_FOTO.length });
            break;
          } catch (erro) {
            if (!erro.reduzir) throw erro;
            grupo = await reduzirFotos(exec, grupo, passo);
          }
        }
      }
    } else if (texto && faltaEnviar([texto], destino).length) {
      await enviarGrupo(exec, destino, [texto], (ctx) => telegram.enviarTexto(destino, legenda, ctx));
    }
    // 2) Só depois da confirmação das fotos: o vídeo completo, em uma única mensagem. Se o Telegram
    //    recusar por tamanho, comprime de novo, menor, e tenta outra vez (até 3 reduções).
    if (video && faltaEnviar([video], destino).length) {
      for (let passo = 0; ; passo += 1) {
        try {
          await enviarGrupo(exec, destino, [video], (ctx) => telegram.enviarVideo(destino, {
            arquivo: caminhoProcessado(video), legenda: mensagem.legendaDoVideo(equipamento),
            largura: video.largura, altura: video.altura, duracaoSegundos: video.duracao_s
          }, ctx), { reduzivel: passo < 3 });
          break;
        } catch (erro) {
          if (!erro.reduzir) throw erro;
          video = await reduzirVideo(exec, video, erro.tamanhoRecusado, passo);
        }
      }
    }
   } catch (erro) {
    // Falha de verdade (não pausa/cancelamento): não deixa só parte dos arquivos no chat.
    if (!(erro instanceof Interrupcao)) await desfazerPublicacaoParcial(exec, destino);
    throw erro;
   }
  }
}

// ───────────── Desfecho do trabalho ─────────────
async function todasAsMensagens(trabalhoId) {
  return (await fila.itensDoTrabalho(trabalhoId)).flatMap((item) => listaDe(item.mensagem_ids));
}

async function concluir(exec) {
  const mensagens = await todasAsMensagens(exec.id);
  const total = (exec.trabalho.total_ms || 0) + (Date.now() - exec.inicio);
  exec.registrar(`Envio concluído em ${formatarTempo(total / 1000)}.`, 'ok');
  await atualizar('envio_trabalhos', exec.id, { status: 'concluido', concluido_em: agora(), total_ms: total, erro: null, etapa_falha: null, log: JSON.stringify(exec.log) });
  await sincronizarEquipamento(exec.trabalho.equipamento_id, 'enviado', null, { enviadoEm: agora(), mensagens: JSON.stringify(mensagens) });
  console.log(`[${hora()}] 📨 EQUIPAMENTO ENVIADO AO TELEGRAM — id ${exec.trabalho.equipamento_id} (${exec.trabalho.codigo})`);
}

async function falhar(exec, erro) {
  const motivo = String(telegram.traduzirErro(erro)).slice(0, 500);
  const etapa = erro.etapa || 'envio_telegram';
  console.error(`[${hora()}] 🔴 ENVIO FALHOU — ${exec.trabalho.codigo}: ${motivo}`);
  registro.erro(`Trabalho ${exec.trabalho.codigo} falhou na etapa ${etapa}`, { erro: erro.message });
  const itens = await fila.itensDoTrabalho(exec.id);
  for (const item of itens.filter((registro_) => registro_.status === 'enviando')) await atualizarItem(item.id, { status: 'aguardando_envio' });
  if (!exec.log.some((linha) => linha.nivel === 'erro' && linha.msg.includes(motivo))) exec.registrar(`Falhou: ${motivo}`, 'erro');
  const total = (exec.trabalho.total_ms || 0) + (Date.now() - exec.inicio);
  await atualizar('envio_trabalhos', exec.id, { status: 'falhou', erro: motivo, etapa_falha: etapa, total_ms: total, concluido_em: agora(), log: JSON.stringify(exec.log) });
  // O que já chegou ao Telegram fica registrado: no próximo envio completo é substituído (sem duplicar).
  await sincronizarEquipamento(exec.trabalho.equipamento_id, 'erro', motivo, { mensagens: JSON.stringify(await todasAsMensagens(exec.id)) });
}

async function tratarInterrupcao(exec, tipo) {
  const itens = await fila.itensDoTrabalho(exec.id);
  const total = (exec.trabalho.total_ms || 0) + (Date.now() - exec.inicio);
  const mensagens = JSON.stringify(await todasAsMensagens(exec.id));
  if (tipo === 'cancelar') {
    await desfazerPublicacaoParcial(exec).catch(() => {});
    for (const item of (await fila.itensDoTrabalho(exec.id)).filter((registro_) => !fila.STATUS_FINAIS_ARQUIVO.includes(registro_.status))) await atualizarItem(item.id, { status: 'cancelado' });
    exec.registrar('Trabalho cancelado pelo usuário.', 'aviso');
    await atualizar('envio_trabalhos', exec.id, { status: 'cancelado', concluido_em: agora(), total_ms: total, log: JSON.stringify(exec.log) });
    await sincronizarEquipamento(exec.trabalho.equipamento_id, exec.trabalho.status_anterior || null, exec.trabalho.erro_anterior || null, { mensagens });
  } else {
    for (const item of itens.filter((registro_) => !fila.STATUS_FINAIS_ARQUIVO.includes(registro_.status) && registro_.status !== 'falhou')) {
      await atualizarItem(item.id, { status: 'pausado' });
    }
    exec.registrar('Trabalho pausado pelo usuário.', 'aviso');
    await atualizar('envio_trabalhos', exec.id, { status: 'pausado', total_ms: total, log: JSON.stringify(exec.log) });
    await sincronizarEquipamento(exec.trabalho.equipamento_id, 'pausado', null, { mensagens });
  }
}

// Mensagens da versão anterior (envio completo): só apaga o que pertence a este equipamento.
async function removerVersaoAnterior(exec, equipamento) {
  try {
    const antigas = fila.json(equipamento.telegramMessageIds, []);
    const outros = await consultar('SELECT telegram_message_ids FROM equipamentos_cadastrados WHERE id != ? AND telegram_message_ids IS NOT NULL', [equipamento.id]);
    const deOutros = new Set();
    for (const outro of outros) {
      for (const item of fila.json(outro.telegram_message_ids, [])) if (typeof item === 'object') deOutros.add(`${item.chatId}:${item.messageId}`);
    }
    const proprias = antigas.filter((item) => typeof item !== 'object' || !deOutros.has(`${item.chatId}:${item.messageId}`));
    if (proprias.length && telegram.configurado()) {
      exec.registrar(`Removendo ${proprias.length} mensagem(ns) da versão anterior.`);
      const { apagadas, falhas } = await telegram.apagarMensagens(proprias, { ignorarErros: true });
      exec.registrar(falhas ? `${apagadas} removida(s); ${falhas} não puderam ser apagadas (ficam no chat).` : `${apagadas} mensagem(ns) antiga(s) removida(s).`, falhas ? 'aviso' : 'info');
    }
  } catch (erro) {
    exec.registrar(`Não foi possível apagar a mensagem antiga: ${erro.message}`, 'aviso');
  }
  await sincronizarEquipamento(equipamento.id, 'enviando', null, { mensagens: null });
  exec.trabalho.modo = 'retomada';
  await atualizar('envio_trabalhos', exec.id, { modo: 'retomada' }); // se o programa fechar, não apaga de novo
}

async function executarTrabalho(linha) {
  const exec = new Execucao(linha);
  atual = exec;
  try {
    exec.trabalho.tentativas = linha.tentativas + 1;
    await atualizar('envio_trabalhos', exec.id, { status: 'processando', tentativas: exec.trabalho.tentativas, iniciado_em: linha.iniciado_em || agora(), erro: null, etapa_falha: null, concluido_em: null });
    await sincronizarEquipamento(linha.equipamento_id, 'enviando', null);
    exec.registrar(linha.modo === 'retomada' && linha.tentativas ? `Retomando o envio (tentativa ${exec.trabalho.tentativas}).` : 'Início do envio.');
    exec.equipamento = await fila.carregarEquipamento(linha.equipamento_id);
    if (!exec.equipamento) throw comEtapa(new Error('O equipamento não existe mais.'), 'equipamento');
    if (linha.modo === 'completo') await removerVersaoAnterior(exec, exec.equipamento);
    await processarArquivos(exec);
    await enviar(exec);
    await concluir(exec);
  } catch (erro) {
    try {
      if (erro instanceof Interrupcao) await tratarInterrupcao(exec, erro.motivo);
      else await falhar(exec, erro);
    } catch (segundo) {
      registro.erro('Erro ao registrar o desfecho do trabalho', { erro: segundo.message });
    }
  } finally {
    atual = null;
    solicitacoes.delete(exec.id);
    for (const item of await fila.itensDoTrabalho(exec.id).catch(() => [])) {
      if (fila.STATUS_FINAIS_ARQUIVO.includes(item.status) || ['falhou'].includes(item.status)) vivos.delete(item.id);
    }
  }
}

// ───────────── Laço principal ─────────────
async function limpeza() {
  try {
    const emAberto = await consultar("SELECT a.arquivo_original FROM envio_arquivos a JOIN envio_trabalhos t ON t.id = a.trabalho_id WHERE t.status IN ('fila','processando','enviando','pausado','falhou')");
    midia.limparCache({ pastaUploads, retencaoDias, emUso: new Set(emAberto.map((linha) => path.basename(linha.arquivo_original || ''))) });
    await recebimentos.limparAbandonados(24);
  } catch (erro) {
    registro.aviso('Limpeza de temporários falhou', { erro: erro.message });
  }
}

async function laco() {
  for (;;) {
    const proximo = await consultarUm("SELECT * FROM envio_trabalhos WHERE status = 'fila' ORDER BY id LIMIT 1");
    if (!proximo) break;
    await executarTrabalho(proximo);
  }
  await limpeza();
}

function acordar() {
  if (rodando) {
    pedido = true;
    return;
  }
  rodando = true;
  (async () => {
    try {
      do {
        pedido = false;
        await laco();
      } while (pedido);
    } catch (erro) {
      registro.erro('Erro inesperado na fila de envios', { erro: erro.message });
    } finally {
      rodando = false;
    }
  })();
}

// Ao abrir o programa: o que ficou "em andamento" volta para a fila e continua de onde parou.
async function recuperar() {
  const interrompidos = await consultar("SELECT * FROM envio_trabalhos WHERE status IN ('processando', 'enviando')");
  for (const trabalho of interrompidos) {
    const log = fila.json(trabalho.log, []);
    log.push({ t: agora(), msg: 'O programa foi fechado durante o envio. Retomando de onde parou (o que já foi confirmado não é reenviado).', nivel: 'aviso' });
    await atualizar('envio_trabalhos', trabalho.id, { status: 'fila', modo: 'retomada', log: JSON.stringify(log) });
    await fila.registrarTentativa({ trabalhoId: trabalho.id, numero: trabalho.tentativas, etapa: 'recuperacao', resultado: 'erro', erro: 'Interrompido pelo fechamento do programa.', inicio: Date.now() });
    await sincronizarEquipamento(trabalho.equipamento_id, 'fila', null);
    registro.aviso(`Trabalho ${trabalho.codigo} retomado após reinício`);
  }
  await executar("UPDATE envio_arquivos SET status = 'aguardando_processamento' WHERE status = 'em_processamento'");
  await executar("UPDATE envio_arquivos SET status = 'aguardando_envio' WHERE status = 'enviando'");
  await executar("UPDATE envio_recebimentos SET status = 'recebendo' WHERE status IN ('reconstruindo', 'verificando')");
  return interrompidos.length;
}

async function iniciar() {
  await criarEsquema();
  const retomados = await recuperar();
  if (retomados) console.log(`[${hora()}] ♻️  ${retomados} envio(s) ao Telegram interrompido(s) serão retomados.`);
  acordar();
  setInterval(() => limpeza(), 6 * 3600 * 1000).unref();
}

// ───────────── Comandos (usados pela API) ─────────────
class ErroDeComando extends Error {
  constructor(status, texto) {
    super(texto);
    this.status = status;
  }
}

// Arquivos cadastrados que não existem mais no disco (apagados ou movidos).
function arquivosAusentes(equipamento) {
  const faltando = [];
  const existe = (url) => {
    const caminho = fila.caminhoDoUpload(url);
    return Boolean(caminho && fs.existsSync(caminho));
  };
  for (const parte of equipamento.partes || []) {
    if (parte.fotoUrl && !existe(parte.fotoUrl)) faltando.push(`Foto de ${parte.nome}`);
  }
  if (equipamento.videoUrl && !existe(equipamento.videoUrl)) faltando.push('Vídeo do teste');
  return faltando;
}

// Coloca equipamentos na fila. Antes de entrar, confere: já está na fila? falta algum arquivo?
// o vídeo ainda está subindo? Quem não pode entrar volta no resultado com o motivo.
async function enfileirar(equipamentoIds, { modo = 'completo' } = {}) {
  const resultado = { enfileirados: [], jaNaFila: [], ausentes: [], subindo: [] };
  for (const id of equipamentoIds) {
    if (await fila.trabalhoAbertoDoEquipamento(id)) {
      resultado.jaNaFila.push(id);
      continue;
    }
    const equipamento = await fila.carregarEquipamento(id);
    if (!equipamento) continue;
    const titulo = `#${equipamento.id} ${equipamento.nome || equipamento.modelo}`;
    const faltando = arquivosAusentes(equipamento);
    if (faltando.length) {
      resultado.ausentes.push({ id, titulo, arquivos: faltando });
      continue;
    }
    const subindo = await recebimentos.pendentesDoEquipamento(id);
    if (subindo.length) {
      const [primeiro] = subindo;
      resultado.subindo.push({ id, titulo, progresso: primeiro.blocosTotal ? Math.floor((primeiro.concluidos / primeiro.blocosTotal) * 100) : 0 });
      continue;
    }
    const trabalhoId = await fila.criarTrabalho(equipamento, modo);
    await atualizar('envio_trabalhos', trabalhoId, { log: JSON.stringify([{ t: agora(), msg: 'Entrou na fila de envio.', nivel: 'info' }]) });
    await sincronizarEquipamento(id, 'fila', null);
    resultado.enfileirados.push(id);
  }
  acordar();
  return resultado;
}

async function trabalhoEditavel(id) {
  const trabalho = await fila.obterTrabalho(id);
  if (!trabalho) throw new ErroDeComando(404, 'Trabalho não encontrado.');
  return trabalho;
}

function solicitar(trabalhoId, tipo) {
  solicitacoes.set(trabalhoId, { tipo });
  if (atual?.id === trabalhoId) atual.controlador.abort(new Interrupcao(tipo));
}

async function pausar(id) {
  const trabalho = await trabalhoEditavel(id);
  if (['processando', 'enviando'].includes(trabalho.status)) return solicitar(id, 'pausar');
  if (trabalho.status !== 'fila') throw new ErroDeComando(409, 'Só dá para pausar um trabalho na fila ou em andamento.');
  for (const item of (await fila.itensDoTrabalho(id)).filter((registro_) => !fila.STATUS_FINAIS_ARQUIVO.includes(registro_.status) && registro_.status !== 'falhou')) {
    await atualizarItem(item.id, { status: 'pausado' });
  }
  await atualizar('envio_trabalhos', id, { status: 'pausado' });
  return sincronizarEquipamento(trabalho.equipamento_id, 'pausado', null);
}

async function cancelar(id) {
  const trabalho = await trabalhoEditavel(id);
  if (['processando', 'enviando'].includes(trabalho.status)) return solicitar(id, 'cancelar');
  if (['concluido', 'cancelado'].includes(trabalho.status)) throw new ErroDeComando(409, 'Este trabalho já terminou.');
  const itens = await fila.itensDoTrabalho(id);
  for (const item of itens.filter((registro_) => !fila.STATUS_FINAIS_ARQUIVO.includes(registro_.status))) await atualizarItem(item.id, { status: 'cancelado' });
  const log = fila.json(trabalho.log, []);
  log.push({ t: agora(), msg: 'Trabalho cancelado pelo usuário.', nivel: 'aviso' });
  await atualizar('envio_trabalhos', id, { status: 'cancelado', concluido_em: agora(), log: JSON.stringify(log) });
  return sincronizarEquipamento(trabalho.equipamento_id, trabalho.status_anterior || null, trabalho.erro_anterior || null);
}

// Continua um trabalho pausado ou com falha: só o que ainda não foi confirmado é refeito.
async function retomar(id) {
  const trabalho = await trabalhoEditavel(id);
  if (!['pausado', 'falhou'].includes(trabalho.status)) throw new ErroDeComando(409, 'Só dá para retomar um trabalho pausado ou com falha.');
  const itens = await fila.itensDoTrabalho(id);
  for (const item of itens.filter((registro_) => ['falhou', 'pausado'].includes(registro_.status))) {
    const jaProcessado = item.arquivo_processado && (item.status === 'pausado' || String(item.etapa_falha || '').startsWith('envio'));
    await atualizarItem(item.id, { status: item.tipo === 'texto' || jaProcessado ? 'aguardando_envio' : 'aguardando_processamento', erro: null, etapa_falha: null });
  }
  await atualizar('envio_trabalhos', id, { status: 'fila', modo: 'retomada', erro: null, etapa_falha: null, concluido_em: null });
  await sincronizarEquipamento(trabalho.equipamento_id, 'fila', null);
  acordar();
}

// Recomeça do zero: apaga a versão anterior no Telegram e envia tudo de novo.
async function reiniciar(id) {
  const trabalho = await trabalhoEditavel(id);
  if (['processando', 'enviando'].includes(trabalho.status)) throw new ErroDeComando(409, 'Espere o envio terminar ou cancele antes de reiniciar.');
  if (['fila', 'pausado'].includes(trabalho.status)) await cancelar(id);
  const resultado = await enfileirar([trabalho.equipamento_id], { modo: 'completo' });
  if (resultado.ausentes.length) throw new ErroDeComando(409, `Faltam arquivos: ${resultado.ausentes[0].arquivos.join(', ')}. Abra Editar e envie de novo.`);
  if (resultado.subindo.length) throw new ErroDeComando(409, `O vídeo ainda está subindo (${resultado.subindo[0].progresso}%). Aguarde terminar.`);
  return resultado;
}

async function reabrirArquivo(itemId, { reprocessar }) {
  const item = await fila.obterItem(itemId);
  if (!item) throw new ErroDeComando(404, 'Arquivo não encontrado.');
  const trabalho = await fila.obterTrabalho(item.trabalho_id);
  if (['processando', 'enviando'].includes(trabalho.status)) throw new ErroDeComando(409, 'Espere o envio terminar para mexer neste arquivo.');
  // Mensagens que este arquivo já tinha no Telegram saem, para não duplicar.
  const mensagens = listaDe(item.mensagem_ids);
  if (mensagens.length && telegram.configurado()) await telegram.apagarMensagens(mensagens, { ignorarErros: true });
  if (reprocessar && item.tipo !== 'texto') midia.esquecerCache(fila.caminhoDoUpload(item.arquivo_original));
  const temProcessado = !reprocessar && item.arquivo_processado && fs.existsSync(caminhoProcessado(item) || '');
  await atualizarItem(item.id, {
    status: item.tipo === 'texto' || temProcessado ? 'aguardando_envio' : 'aguardando_processamento',
    erro: null, etapa_falha: null, mensagem_ids: '[]', destinos_ok: '[]', concluido_em: null,
    ...(reprocessar ? { arquivo_processado: null, tamanho_processado: null } : {})
  });
  const log = fila.json(trabalho.log, []);
  log.push({ t: agora(), msg: `${item.rotulo}: ${reprocessar ? 'reprocessamento' : 'reenvio'} pedido pelo usuário.`, nivel: 'info' });
  await atualizar('envio_trabalhos', trabalho.id, { status: 'fila', modo: 'retomada', erro: null, etapa_falha: null, concluido_em: null, log: JSON.stringify(log) });
  await sincronizarEquipamento(trabalho.equipamento_id, 'fila', null);
  acordar();
}

const reprocessarArquivo = (id) => reabrirArquivo(id, { reprocessar: true });
const reenviarArquivo = (id) => reabrirArquivo(id, { reprocessar: false });

async function removerEquipamento(equipamentoId) {
  const abertos = await consultar("SELECT id, status FROM envio_trabalhos WHERE equipamento_id = ? AND status IN ('fila','processando','enviando','pausado')", [equipamentoId]);
  for (const trabalho of abertos) await cancelar(trabalho.id).catch(() => {});
}

async function limparHistorico() {
  const finais = "SELECT id FROM envio_trabalhos WHERE status IN ('concluido', 'falhou', 'cancelado')";
  await executar(`DELETE FROM envio_tentativas WHERE trabalho_id IN (${finais})`);
  await executar(`DELETE FROM envio_arquivos WHERE trabalho_id IN (${finais})`);
  await executar("DELETE FROM envio_trabalhos WHERE status IN ('concluido', 'falhou', 'cancelado')");
}

async function central(limite = 40) {
  const trabalhos = await fila.listarTrabalhos(limite, vivos);
  return {
    agora: agora(),
    resumo: await fila.resumo(),
    pendentes: trabalhos.filter((trabalho) => fila.STATUS_ABERTOS.includes(trabalho.status)).length,
    trabalhos,
    recebimentos: await recebimentos.listar(15)
  };
}

const pendentes = async () => (await consultarUm("SELECT COUNT(*) AS n FROM envio_trabalhos WHERE status IN ('fila','processando','enviando','pausado')")).n;

module.exports = {
  iniciar, enfileirar, pausar, cancelar, retomar, reiniciar, reprocessarArquivo, reenviarArquivo,
  removerEquipamento, limparHistorico, central, pendentes, ErroDeComando
};
