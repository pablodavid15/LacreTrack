// Fila persistente (SQLite): trabalhos, arquivos, tentativas e a leitura usada pela Central de
// Envios. Nada aqui depende de o programa continuar aberto: tudo é gravado no banco.
const fs = require('node:fs');
const path = require('node:path');
const { consultar, consultarUm, inserir, atualizar } = require('./bd');
const recebimentos = require('./recebimentos');
const midia = require('./midia');
const { agora } = require('./util');
const { uploadsDirectory: pastaUploads } = require('../../config/paths');

const STATUS_ABERTOS = ['fila', 'processando', 'enviando', 'pausado'];
const STATUS_FINAIS_ARQUIVO = ['concluido', 'cancelado'];

const json = (texto, padrao) => {
  try {
    return texto ? JSON.parse(texto) : padrao;
  } catch {
    return padrao;
  }
};

// "/uploads/arquivo.jpg" -> caminho real no disco ("cache:nome" aponta para a cópia processada).
function caminhoDoUpload(url) {
  if (!url) return null;
  if (url.startsWith('cache:')) return path.join(midia.pastaCache, url.slice(6));
  return url.startsWith('/uploads/') ? path.join(pastaUploads, path.basename(url)) : null;
}

async function carregarEquipamento(id) {
  const equipamento = await consultarUm(
    `SELECT e.id, e.nome, e.observacoes, e.video_url AS videoUrl, e.telegram_message_ids AS telegramMessageIds,
            e.telegram_status AS telegramStatus, e.telegram_erro AS telegramErro, m.nome AS modelo,
            c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal,
            g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo
     FROM equipamentos_cadastrados e
     JOIN modelos_equipamentos m ON m.id = e.modelo_id
     LEFT JOIN clientes c ON c.id = e.cliente_id
     LEFT JOIN conjuntos_equipamentos g ON g.id = e.conjunto_id
     WHERE e.id = ?`,
    [id]
  );
  if (!equipamento) return null;
  equipamento.partes = await consultar(
    `SELECT ep.parte_id AS parteId, p.nome, ep.codigo, ep.foto_url AS fotoUrl
     FROM equipamento_partes ep JOIN partes_personalizadas p ON p.id = ep.parte_id
     WHERE ep.equipamento_id = ? ORDER BY p.ordem, p.id`,
    [id]
  );
  return equipamento;
}

// Cria o trabalho de envio de um equipamento com um registro por arquivo (fotos, vídeo ou, sem
// fotos, a mensagem de texto).
async function criarTrabalho(equipamento, modo) {
  const titulo = `#${equipamento.id} · ${equipamento.nome || equipamento.modelo}`;
  const detalhe = [
    equipamento.clienteNome && `${equipamento.clienteNome}${equipamento.clienteCodigo ? ` (${equipamento.clienteCodigo})` : ''}`,
    equipamento.clienteLocal,
    equipamento.conjuntoCodigo
  ].filter(Boolean).join(' · ');
  const id = await inserir('envio_trabalhos', {
    equipamento_id: equipamento.id, titulo, detalhe, status: 'fila', modo,
    status_anterior: equipamento.telegramStatus || null, erro_anterior: equipamento.telegramErro || null,
    log: '[]', criado_em: agora()
  });
  const data = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  await atualizar('envio_trabalhos', id, { codigo: `ENV-${data}-${String(id).padStart(4, '0')}` });

  let numero = 0;
  const novo = (dados) => inserir('envio_arquivos', {
    codigo: `ARQ-${id}-${++numero}`, trabalho_id: id, equipamento_id: equipamento.id,
    destinos_ok: '[]', mensagem_ids: '[]', criado_em: agora(), atualizado_em: agora(), ...dados
  });
  const tamanhoDe = (url) => {
    const caminho = caminhoDoUpload(url);
    return caminho && fs.existsSync(caminho) ? fs.statSync(caminho).size : null;
  };
  const fotos = equipamento.partes.filter((parte) => parte.fotoUrl);
  for (const parte of fotos) {
    await novo({ tipo: 'foto', rotulo: `Foto: ${parte.nome}`, arquivo_original: parte.fotoUrl, nome_arquivo: path.basename(parte.fotoUrl), tamanho_original: tamanhoDe(parte.fotoUrl) });
  }
  if (equipamento.videoUrl) {
    const recebimento = await recebimentos.porCaminho(equipamento.videoUrl).catch(() => null);
    await novo({
      tipo: 'video', rotulo: 'Vídeo do teste', arquivo_original: equipamento.videoUrl, nome_arquivo: path.basename(equipamento.videoUrl),
      tamanho_original: tamanhoDe(equipamento.videoUrl),
      ...(recebimento ? { recebimento_id: recebimento.id, blocos_total: recebimento.blocos_total, blocos_concluidos: recebimento.status === 'concluido' ? recebimento.blocos_total : 0 } : {})
    });
  }
  if (!fotos.length) await novo({ tipo: 'texto', rotulo: 'Mensagem com os dados', status: 'aguardando_envio' });
  return id;
}

const obterTrabalho = (id) => consultarUm('SELECT * FROM envio_trabalhos WHERE id = ?', [id]);
const itensDoTrabalho = (trabalhoId) => consultar('SELECT * FROM envio_arquivos WHERE trabalho_id = ? ORDER BY id', [trabalhoId]);
const obterItem = (id) => consultarUm('SELECT * FROM envio_arquivos WHERE id = ?', [id]);
const trabalhoAbertoDoEquipamento = (equipamentoId) => consultarUm(
  `SELECT * FROM envio_trabalhos WHERE equipamento_id = ? AND status IN (${STATUS_ABERTOS.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`,
  [equipamentoId, ...STATUS_ABERTOS]
);

async function registrarTentativa({ trabalhoId, arquivoId = null, numero, etapa, resultado, erro = null, inicio }) {
  const fim = Date.now();
  await inserir('envio_tentativas', {
    trabalho_id: trabalhoId, arquivo_id: arquivoId, numero, etapa, resultado, erro: erro ? String(erro).slice(0, 500) : null,
    iniciado_em: new Date(inicio).toISOString(), concluido_em: new Date(fim).toISOString(), duracao_ms: fim - inicio
  });
}

const tentativasDoArquivo = (arquivoId) => consultar('SELECT * FROM envio_tentativas WHERE arquivo_id = ? ORDER BY id', [arquivoId]);

// ───────────── Leitura para a Central de Envios ─────────────
function itemParaApi(item, vivo = {}) {
  const concluido = item.status === 'concluido';
  const processado = !['aguardando_processamento', 'em_processamento'].includes(item.status) && item.status !== 'falhou' ? true : Boolean(item.arquivo_processado);
  return {
    id: item.id, codigo: item.codigo, tipo: item.tipo, rotulo: item.rotulo, nome: item.nome_arquivo,
    status: item.status, tentativas: item.tentativas, etapaFalha: item.etapa_falha, erro: item.erro,
    tamanhoOriginal: item.tamanho_original, tamanhoProcessado: item.tamanho_processado,
    formato: item.formato, duracaoS: item.duracao_s, largura: item.largura, altura: item.altura,
    processamentoMs: item.processamento_ms, envioMs: item.envio_ms,
    blocosTotal: item.blocos_total, blocosConcluidos: item.blocos_concluidos, blocosPendentes: Math.max(0, item.blocos_total - item.blocos_concluidos),
    progressoProcessamento: vivo.progProc ?? (processado ? 100 : 0),
    progressoEnvio: vivo.progEnv ?? (concluido ? 100 : 0),
    restanteProcessamentoS: vivo.restanteProcS ?? null,
    restanteEnvioS: vivo.restanteEnvS ?? null,
    velocidadeBps: vivo.velocidadeBps ?? null,
    enviadoBytes: vivo.enviadoBytes ?? null, totalBytes: vivo.totalBytes ?? null,
    tentativaCompressao: vivo.tentativaProc ?? null, totalCompressao: vivo.totalProc ?? null,
    mensagens: json(item.mensagem_ids, []).length, destinosOk: json(item.destinos_ok, []).length,
    concluidoEm: item.concluido_em
  };
}

async function listarTrabalhos(limite, vivos) {
  const trabalhos = await consultar('SELECT * FROM envio_trabalhos ORDER BY CASE WHEN status IN (\'processando\',\'enviando\') THEN 0 WHEN status IN (\'fila\',\'pausado\') THEN 1 ELSE 2 END, id DESC LIMIT ?', [limite]);
  const naFila = (await consultar("SELECT id FROM envio_trabalhos WHERE status = 'fila' ORDER BY id")).map((linha) => linha.id);
  const trabalhando = (await consultarUm("SELECT COUNT(*) AS n FROM envio_trabalhos WHERE status IN ('processando', 'enviando')")).n;
  const resultado = [];
  for (const trabalho of trabalhos) {
    const itens = await itensDoTrabalho(trabalho.id);
    resultado.push({
      id: trabalho.id, codigo: trabalho.codigo, equipamentoId: trabalho.equipamento_id, titulo: trabalho.titulo, detalhe: trabalho.detalhe,
      status: trabalho.status, posicao: naFila.includes(trabalho.id) ? naFila.indexOf(trabalho.id) + 1 + trabalhando : null,
      modo: trabalho.modo, tentativas: trabalho.tentativas, erro: trabalho.erro, etapaFalha: trabalho.etapa_falha,
      criadoEm: trabalho.criado_em, iniciadoEm: trabalho.iniciado_em, concluidoEm: trabalho.concluido_em,
      totalMs: trabalho.total_ms || (trabalho.iniciado_em && !trabalho.concluido_em ? Date.now() - Date.parse(trabalho.iniciado_em) : 0),
      log: json(trabalho.log, []),
      itens: itens.map((item) => itemParaApi(item, vivos.get(item.id)))
    });
  }
  return resultado;
}

async function resumo() {
  const trabalhos = await consultar('SELECT status, COUNT(*) AS n FROM envio_trabalhos GROUP BY status');
  const arquivos = await consultar('SELECT status, COUNT(*) AS n FROM envio_arquivos GROUP BY status');
  const por = (linhas) => Object.fromEntries(linhas.map((linha) => [linha.status, linha.n]));
  return { trabalhos: por(trabalhos), arquivos: por(arquivos) };
}

module.exports = {
  STATUS_ABERTOS, STATUS_FINAIS_ARQUIVO, json, caminhoDoUpload, carregarEquipamento, criarTrabalho, obterTrabalho,
  itensDoTrabalho, obterItem, trabalhoAbertoDoEquipamento, registrarTentativa, tentativasDoArquivo, listarTrabalhos, resumo, itemParaApi
};
