// Recebimento de vídeos em blocos independentes e retomáveis.
//   1. iniciar: registra o arquivo e quantos blocos terá (reaproveita uma sessão do mesmo arquivo);
//   2. receberBloco: confere o tamanho exato de cada bloco e o guarda;
//   3. finalizar: junta os blocos na ordem, confere o tamanho total, valida que é um vídeo de
//      verdade e só então libera o arquivo. Blocos ruins ou ausentes são pedidos de novo, sem
//      refazer os demais.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { consultar, consultarUm, executar, inserir, atualizar } = require('./bd');
const blocos = require('./blocos');
const midia = require('./midia');
const registro = require('./registro');
const { agora, MB } = require('./util');
const { receiptsDirectory: pastaRecebimentos, uploadsDirectory: pastaUploads } = require('../../config/paths');

const EXTENSOES_VIDEO = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.3gp']);
const limiteBytes = Math.max(1, Number.parseInt(process.env.MAX_UPLOAD_MB || '200', 10) || 200) * MB;

class ErroRecebimento extends Error {
  constructor(status, mensagem, extra = {}) {
    super(mensagem);
    this.status = status;
    Object.assign(this, extra);
  }
}

const pastaDe = (codigo) => path.join(pastaRecebimentos, codigo);
const codigoNovo = () => `REC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

async function obter(codigo) {
  const recebimento = await consultarUm('SELECT * FROM envio_recebimentos WHERE codigo = ?', [codigo]);
  if (!recebimento) throw new ErroRecebimento(404, 'Recebimento não encontrado.');
  return recebimento;
}

async function contagem(recebimentoId) {
  const linhas = await consultar('SELECT status, COUNT(*) AS quantidade FROM envio_blocos WHERE recebimento_id = ? GROUP BY status', [recebimentoId]);
  const por = Object.fromEntries(linhas.map((linha) => [linha.status, linha.quantidade]));
  return { concluidos: por.concluido || 0, pendentes: por.pendente || 0, comErro: por.erro || 0 };
}

async function resumo(recebimento) {
  const blocosConcluidos = await consultar("SELECT indice FROM envio_blocos WHERE recebimento_id = ? AND status = 'concluido' ORDER BY indice", [recebimento.id]);
  return {
    id: recebimento.codigo,
    status: recebimento.status,
    tamanho: recebimento.tamanho,
    tamanhoBloco: recebimento.tamanho_bloco,
    blocosTotal: recebimento.blocos_total,
    concluidos: blocosConcluidos.map((linha) => linha.indice)
  };
}

async function iniciar({ nome, tamanho, mime, fingerprint, tamanhoBloco }) {
  const bytes = Number(tamanho);
  if (!Number.isInteger(bytes) || bytes <= 0) throw new ErroRecebimento(400, 'Tamanho do arquivo inválido.');
  if (bytes > limiteBytes) throw new ErroRecebimento(413, `O arquivo passa do limite de ${Math.round(limiteBytes / MB)} MB (MAX_UPLOAD_MB).`);
  const extensao = path.extname(String(nome || '')).toLowerCase();
  if (!EXTENSOES_VIDEO.has(extensao)) throw new ErroRecebimento(400, 'Envie um vídeo MP4, MOV, WEBM, MKV, AVI ou 3GP.');

  // Mesmo arquivo já em andamento: retoma de onde parou (só os blocos que faltam).
  if (fingerprint) {
    const existente = await consultarUm(
      "SELECT * FROM envio_recebimentos WHERE fingerprint = ? AND tamanho = ? AND status = 'recebendo' AND consumido = 0 ORDER BY id DESC LIMIT 1",
      [String(fingerprint), bytes]
    );
    if (existente && fs.existsSync(pastaDe(existente.codigo))) return { ...(await resumo(existente)), retomado: true };
  }
  const tamanhoDoBloco = blocos.limitarTamanhoBloco(tamanhoBloco);
  const total = blocos.quantidadeDeBlocos(bytes, tamanhoDoBloco);
  const codigo = codigoNovo();
  const id = await inserir('envio_recebimentos', {
    codigo, nome: String(nome).slice(0, 200), tamanho: bytes, mime: mime || null, fingerprint: fingerprint ? String(fingerprint) : null,
    tamanho_bloco: tamanhoDoBloco, blocos_total: total, status: 'recebendo', criado_em: agora(), atualizado_em: agora()
  });
  // Várias linhas por comando (cada comando é atômico); sem transação aberta entre esperas, para
  // não misturar com o que outras pessoas estão gravando ao mesmo tempo.
  try {
    for (let inicio = 0; inicio < total; inicio += 100) {
      const indices = Array.from({ length: Math.min(100, total - inicio) }, (_, posicao) => inicio + posicao);
      await executar(
        `INSERT INTO envio_blocos (recebimento_id, indice, tamanho, status, atualizado_em) VALUES ${indices.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
        indices.flatMap((indice) => [id, indice, blocos.tamanhoEsperadoDoBloco(indice, bytes, tamanhoDoBloco), 'pendente', agora()])
      );
    }
  } catch (erro) {
    await executar('DELETE FROM envio_blocos WHERE recebimento_id = ?', [id]).catch(() => {});
    await executar('DELETE FROM envio_recebimentos WHERE id = ?', [id]).catch(() => {});
    throw erro;
  }
  fs.mkdirSync(pastaDe(codigo), { recursive: true });
  registro.info('Recebimento em blocos iniciado', { codigo, nome, bytes, blocos: total });
  return { ...(await resumo(await obter(codigo))), retomado: false };
}

async function status(codigo) {
  const recebimento = await obter(codigo);
  const { concluidos, pendentes, comErro } = await contagem(recebimento.id);
  return { ...(await resumo(recebimento)), blocosConcluidos: concluidos, blocosPendentes: pendentes, blocosComErro: comErro, erro: recebimento.erro };
}

async function receberBloco(codigo, indice, conteudo) {
  const recebimento = await obter(codigo);
  if (recebimento.status !== 'recebendo') throw new ErroRecebimento(409, `Este recebimento está "${recebimento.status}" e não aceita mais blocos.`);
  const posicao = Number(indice);
  if (!Number.isInteger(posicao) || posicao < 0 || posicao >= recebimento.blocos_total) throw new ErroRecebimento(400, 'Bloco fora da sequência.');
  const bloco = await consultarUm('SELECT * FROM envio_blocos WHERE recebimento_id = ? AND indice = ?', [recebimento.id, posicao]);
  if (bloco.status === 'concluido') return { indice: posicao, repetido: true };

  if (conteudo.length !== bloco.tamanho) {
    await executar("UPDATE envio_blocos SET status = 'erro', tentativas = tentativas + 1, atualizado_em = ? WHERE recebimento_id = ? AND indice = ?", [agora(), recebimento.id, posicao]);
    registro.aviso(`Bloco ${posicao} de ${codigo} recusado: tamanho ${conteudo.length} em vez de ${bloco.tamanho}`);
    throw new ErroRecebimento(422, `Bloco ${posicao} chegou incompleto (${conteudo.length} de ${bloco.tamanho} bytes). Envie-o novamente.`, { indice: posicao });
  }
  const destino = path.join(pastaDe(codigo), blocos.nomeDoBloco(posicao));
  fs.mkdirSync(pastaDe(codigo), { recursive: true });
  fs.writeFileSync(`${destino}.tmp`, conteudo);
  fs.renameSync(`${destino}.tmp`, destino);
  await executar("UPDATE envio_blocos SET status = 'concluido', tentativas = tentativas + 1, atualizado_em = ? WHERE recebimento_id = ? AND indice = ?", [agora(), recebimento.id, posicao]);
  await executar('UPDATE envio_recebimentos SET atualizado_em = ? WHERE id = ?', [agora(), recebimento.id]);
  return { indice: posicao, ...(await contagem(recebimento.id)) };
}

// O vídeo terminou de subir depois do cadastro do equipamento: anexa sozinho.
async function anexarAoEquipamento(recebimento, url) {
  if (!recebimento.equipamento_id) return false;
  const antigo = await consultarUm('SELECT video_url FROM equipamentos_cadastrados WHERE id = ?', [recebimento.equipamento_id]);
  if (!antigo) return false;
  await executar(
    `UPDATE equipamentos_cadastrados
     SET video_url = ?, versao = versao + 1,
         telegram_status = CASE WHEN telegram_status = 'enviado' THEN 'alterado' ELSE telegram_status END
     WHERE id = ?`,
    [url, recebimento.equipamento_id]
  );
  if (antigo.video_url && antigo.video_url !== url && antigo.video_url.startsWith('/uploads/')) {
    fs.rmSync(path.join(pastaUploads, path.basename(antigo.video_url)), { force: true });
  }
  registro.info('Vídeo anexado ao equipamento', { equipamento: recebimento.equipamento_id });
  return true;
}

async function finalizar(codigo) {
  const recebimento = await obter(codigo);
  if (recebimento.status === 'concluido') return { id: codigo, url: recebimento.caminho_final, tamanho: recebimento.tamanho };
  if (!['recebendo', 'falhou'].includes(recebimento.status)) throw new ErroRecebimento(409, `Este recebimento está "${recebimento.status}".`);
  const lista = await consultar('SELECT * FROM envio_blocos WHERE recebimento_id = ? ORDER BY indice', [recebimento.id]);
  const faltando = lista.filter((bloco) => bloco.status !== 'concluido').map((bloco) => bloco.indice);
  if (faltando.length) throw new ErroRecebimento(409, `Faltam ${faltando.length} bloco(s).`, { faltando });

  const pasta = pastaDe(recebimento.codigo);
  const extensao = path.extname(recebimento.nome).toLowerCase();
  const montado = path.join(pasta, `montado${extensao}`);
  try {
    await atualizar('envio_recebimentos', recebimento.id, { status: 'reconstruindo', erro: null, atualizado_em: agora() });
    let resultado;
    try {
      resultado = await blocos.reconstruirArquivo(lista.map((bloco) => ({ indice: bloco.indice, tamanho: bloco.tamanho, caminho: path.join(pasta, blocos.nomeDoBloco(bloco.indice)) })), montado);
    } catch (erro) {
      // Blocos ruins voltam a "pendente": o cliente refaz só esses.
      for (const invalido of erro.invalidos || []) {
        fs.rmSync(path.join(pasta, blocos.nomeDoBloco(invalido.indice)), { force: true });
        await executar("UPDATE envio_blocos SET status = 'erro', atualizado_em = ? WHERE recebimento_id = ? AND indice = ?", [agora(), recebimento.id, invalido.indice]);
      }
      await atualizar('envio_recebimentos', recebimento.id, { status: 'recebendo', erro: erro.message, atualizado_em: agora() });
      throw new ErroRecebimento(422, erro.message, { faltando: (erro.invalidos || []).map((item) => item.indice) });
    }

    await atualizar('envio_recebimentos', recebimento.id, { status: 'verificando', atualizado_em: agora() });
    if (resultado.tamanho !== recebimento.tamanho) throw new ErroRecebimento(422, `O arquivo montado tem ${resultado.tamanho} bytes em vez de ${recebimento.tamanho}.`);
    await midia.validarMidia(montado, 'video');

    // Só agora o vídeo é liberado: vai para a pasta de uploads com nome próprio.
    fs.mkdirSync(pastaUploads, { recursive: true });
    const nomeFinal = `${crypto.randomUUID()}${extensao}`;
    const destinoFinal = path.join(pastaUploads, nomeFinal);
    fs.copyFileSync(montado, destinoFinal);
    await atualizar('envio_recebimentos', recebimento.id, {
      status: 'concluido', caminho_final: `/uploads/${nomeFinal}`, erro: null, atualizado_em: agora()
    });
    fs.rmSync(pasta, { recursive: true, force: true }); // blocos temporários: integridade confirmada
    registro.info('Recebimento em blocos concluído', { codigo, bytes: resultado.tamanho });
    await anexarAoEquipamento(recebimento, `/uploads/${nomeFinal}`);
    return { id: codigo, url: `/uploads/${nomeFinal}`, tamanho: resultado.tamanho };
  } catch (erro) {
    if (!(erro instanceof ErroRecebimento && erro.faltando)) {
      await atualizar('envio_recebimentos', recebimento.id, { status: 'falhou', erro: erro.message, atualizado_em: agora() }).catch(() => {});
    }
    throw erro instanceof ErroRecebimento ? erro : new ErroRecebimento(422, erro.message);
  }
}

// O formulário de equipamento consome o vídeo já validado (uma única vez).
async function consumir(codigo) {
  const recebimento = await obter(codigo);
  if (recebimento.status !== 'concluido') throw new ErroRecebimento(409, 'O vídeo ainda não foi recebido por completo.');
  if (recebimento.consumido) throw new ErroRecebimento(409, 'Este vídeo já foi usado em um cadastro.');
  await atualizar('envio_recebimentos', recebimento.id, { consumido: 1, atualizado_em: agora() });
  return { id: recebimento.id, url: recebimento.caminho_final, tamanho: recebimento.tamanho };
}

// Reserva o vídeo para um cadastro. Se ainda está subindo, o cadastro é salvo sem esperar e o
// vídeo se anexa sozinho quando terminar (pronto = false).
async function reservar(codigo) {
  const recebimento = await obter(codigo);
  if (recebimento.consumido) throw new ErroRecebimento(409, 'Este vídeo já foi usado em um cadastro.');
  if (recebimento.status === 'concluido') {
    await atualizar('envio_recebimentos', recebimento.id, { consumido: 1, atualizado_em: agora() });
    return { pronto: true, url: recebimento.caminho_final };
  }
  if (!['recebendo', 'reconstruindo', 'verificando'].includes(recebimento.status)) throw new ErroRecebimento(409, `O envio do vídeo está "${recebimento.status}". Envie o vídeo novamente.`);
  await atualizar('envio_recebimentos', recebimento.id, { consumido: 1, atualizado_em: agora() });
  return { pronto: false };
}

// Liga o vídeo ao equipamento recém-criado (se já terminou, anexa na hora).
async function vincular(codigo, equipamentoId) {
  const recebimento = await obter(codigo);
  await atualizar('envio_recebimentos', recebimento.id, { equipamento_id: equipamentoId, atualizado_em: agora() });
  if (recebimento.status === 'concluido') return anexarAoEquipamento({ ...recebimento, equipamento_id: equipamentoId }, recebimento.caminho_final);
  return false;
}

async function pendentesDoEquipamento(equipamentoId) {
  const linhas = await consultar("SELECT * FROM envio_recebimentos WHERE equipamento_id = ? AND status IN ('recebendo', 'reconstruindo', 'verificando')", [equipamentoId]);
  const resultado = [];
  for (const linha of linhas) resultado.push({ id: linha.codigo, nome: linha.nome, blocosTotal: linha.blocos_total, ...(await contagem(linha.id)) });
  return resultado;
}

async function desfazerConsumo(codigo) {
  await executar('UPDATE envio_recebimentos SET consumido = 0 WHERE codigo = ?', [codigo]);
}

async function cancelar(codigo) {
  const recebimento = await obter(codigo);
  if (recebimento.status === 'concluido') return;
  fs.rmSync(pastaDe(codigo), { recursive: true, force: true });
  await atualizar('envio_recebimentos', recebimento.id, { status: 'cancelado', atualizado_em: agora() });
}

async function porCaminho(url) {
  return consultarUm('SELECT * FROM envio_recebimentos WHERE caminho_final = ?', [url]);
}

async function listar(limite = 30) {
  const linhas = await consultar('SELECT * FROM envio_recebimentos ORDER BY id DESC LIMIT ?', [limite]);
  const resultado = [];
  for (const linha of linhas) {
    resultado.push({
      id: linha.codigo, nome: linha.nome, tamanho: linha.tamanho, status: linha.status, erro: linha.erro,
      blocosTotal: linha.blocos_total, criadoEm: linha.criado_em, atualizadoEm: linha.atualizado_em,
      ...(await contagem(linha.id))
    });
  }
  return resultado;
}

// Sessões abandonadas (sem blocos novos há muito tempo) liberam o espaço.
async function limparAbandonados(horas = 24) {
  const limite = new Date(Date.now() - horas * 3600 * 1000).toISOString();
  const velhos = await consultar("SELECT codigo FROM envio_recebimentos WHERE status IN ('recebendo', 'falhou') AND atualizado_em < ?", [limite]);
  for (const { codigo } of velhos) await cancelar(codigo).catch(() => {});
  return velhos.length;
}

module.exports = {
  ErroRecebimento, iniciar, status, receberBloco, finalizar, consumir, reservar, vincular, pendentesDoEquipamento, desfazerConsumo, cancelar, porCaminho, listar, limparAbandonados
};
