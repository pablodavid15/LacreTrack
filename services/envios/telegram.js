// Cliente da Bot API do Telegram: envio de textos, álbuns de fotos e vídeos (em stream, com
// contagem de bytes), tentativas automáticas quando a conexão cai e remoção de mensagens.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { esperar } = require('./util');
const registro = require('./registro');
const { limitar } = require('./mensagem');

// Quando um grupo vira supergrupo, o Telegram troca o ID do chat (passa a começar com -100).
const chatsMigrados = new Map();
const chatAtual = (chatId) => (chatId ? chatsMigrados.get(String(chatId)) || String(chatId) : chatId);

function destinos() {
  const lista = [process.env.TELEGRAM_CHAT_ID, process.env.TELEGRAM_GROUP_CHAT_ID]
    .map((chatId) => String(chatId || '').trim()).filter(Boolean).map(chatAtual);
  return [...new Set(lista)];
}

const configurado = () => Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);

// Pausa ou cancelamento pedido pelo usuário durante um envio (não é falha).
class Interrupcao extends Error {
  constructor(motivo) {
    super(motivo === 'cancelar' ? 'Envio cancelado.' : 'Envio pausado.');
    this.motivo = motivo;
  }
}

// ───────────── Corpo multipart em stream ─────────────
class CorpoMultipart {
  constructor() {
    this.campos = new Map();
    this.arquivos = [];
    this.limite = `----LacreTrack${crypto.randomBytes(12).toString('hex')}`;
  }

  has(nome) { return this.campos.has(nome); }

  get(nome) { return this.campos.get(nome); }

  set(nome, valor) { this.campos.set(nome, String(valor)); }

  anexar(campo, caminho, tipo) {
    this.arquivos.push({ campo, caminho, tipo, nome: path.basename(caminho), tamanho: fs.statSync(caminho).size });
  }

  get tipoConteudo() { return `multipart/form-data; boundary=${this.limite}`; }

  cabecalhoCampo(nome, valor) {
    return Buffer.from(`--${this.limite}\r\nContent-Disposition: form-data; name="${nome}"\r\n\r\n${valor}\r\n`);
  }

  cabecalhoArquivo(arquivo) {
    return Buffer.from(`--${this.limite}\r\nContent-Disposition: form-data; name="${arquivo.campo}"; filename="${arquivo.nome}"\r\nContent-Type: ${arquivo.tipo}\r\n\r\n`);
  }

  get rodape() { return Buffer.from(`--${this.limite}--\r\n`); }

  get tamanhoTotal() {
    let total = this.rodape.length;
    for (const [nome, valor] of this.campos) total += this.cabecalhoCampo(nome, valor).length;
    for (const arquivo of this.arquivos) total += this.cabecalhoArquivo(arquivo).length + arquivo.tamanho + 2;
    return total;
  }

  async* gerar() {
    for (const [nome, valor] of this.campos) yield this.cabecalhoCampo(nome, valor);
    for (const arquivo of this.arquivos) {
      yield this.cabecalhoArquivo(arquivo);
      for await (const pedaco of fs.createReadStream(arquivo.caminho, { highWaterMark: 256 * 1024 })) yield pedaco;
      yield Buffer.from('\r\n');
    }
    yield this.rodape;
  }
}

// Conexão nova a cada envio: reaproveitar uma conexão parada há minutos é causa comum de ECONNRESET.
const agenteHttps = new https.Agent({ keepAlive: false });
const agenteHttp = new http.Agent({ keepAlive: false });
const TEMPO_SEM_RESPOSTA_MS = 180000;

function enviarMultipart(url, corpo, aoBytes, sinal) {
  return new Promise((resolve, reject) => {
    const alvo = new URL(url);
    const usaHttp = alvo.protocol === 'http:';
    // Em envios grandes, o servidor é perguntado se aceita ANTES de o arquivo subir (Expect:
    // 100-continue). Se recusar por tamanho, a resposta (413) vem na hora, sem desperdiçar o upload.
    const perguntarAntes = corpo.tamanhoTotal > 1024 * 1024;
    let respondido = false;
    let corpoIniciado = false;
    let espera = null;
    const requisicao = (usaHttp ? http : https).request(alvo, {
      method: 'POST',
      agent: usaHttp ? agenteHttp : agenteHttps,
      timeout: TEMPO_SEM_RESPOSTA_MS,
      headers: { 'Content-Type': corpo.tipoConteudo, 'Content-Length': corpo.tamanhoTotal, Connection: 'close', ...(perguntarAntes ? { Expect: '100-continue' } : {}) }
    }, (resposta) => {
      respondido = true;
      clearTimeout(espera);
      const partes = [];
      resposta.on('data', (parte) => partes.push(parte));
      resposta.on('end', () => {
        const texto = Buffer.concat(partes).toString('utf8');
        let dados;
        try {
          dados = JSON.parse(texto);
        } catch {
          dados = { ok: false, error_code: resposta.statusCode, description: texto.trim().slice(0, 200) || 'Resposta inválida do Telegram.' };
        }
        resolve({ ok: resposta.statusCode >= 200 && resposta.statusCode < 300, status: resposta.statusCode, dados });
        if (!corpoIniciado) requisicao.destroy(); // recusou antes do arquivo: nada foi enviado
      });
      resposta.on('error', reject);
    });
    requisicao.on('timeout', () => requisicao.destroy(new Error('ETIMEDOUT: o Telegram parou de responder durante o envio.')));
    requisicao.on('error', (erro) => {
      clearTimeout(espera);
      // Servidor que recusa e fecha a conexão enquanto o arquivo ainda sobe: a resposta (413) pode
      // chegar um instante depois do erro de escrita. Espera um pouco antes de dar como falha de rede.
      if (!respondido) setTimeout(() => { if (!respondido) reject(erro); }, 400);
    });
    // Pausar/cancelar derruba a conexão na hora (mesmo que o arquivo já esteja nos buffers da rede).
    if (sinal) {
      const abortar = () => requisicao.destroy(sinal.reason instanceof Error ? sinal.reason : new Interrupcao('pausar'));
      if (sinal.aborted) abortar();
      else sinal.addEventListener('abort', abortar, { once: true });
    }
    const enviarCorpo = () => {
      if (corpoIniciado || respondido) return;
      corpoIniciado = true;
      clearTimeout(espera);
      (async () => {
        try {
          for await (const pedaco of corpo.gerar()) {
            if (!requisicao.write(pedaco)) await new Promise((liberado) => requisicao.once('drain', liberado));
            aoBytes?.(pedaco.length); // pode lançar Interrupcao: derruba o envio na hora
          }
          requisicao.end();
        } catch (erro) {
          requisicao.destroy(erro);
        }
      })();
    };
    if (perguntarAntes) {
      requisicao.on('continue', enviarCorpo);
      espera = setTimeout(enviarCorpo, 2500); // servidor que não responde ao Expect: segue mesmo assim
    } else {
      enviarCorpo();
    }
  });
}

function tipoMime(arquivo) {
  return {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm'
  }[path.extname(arquivo).toLowerCase()] || 'application/octet-stream';
}

// ───────────── Erros e tentativas ─────────────
const REDE = /ECONNRESET|ETIMEDOUT|EPIPE|ECONNABORTED|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|Resposta inválida|parou de responder/i;

function erroDeRede(erro) {
  return !(erro instanceof Interrupcao) && (Boolean(erro?.retryAfter) || erro?.status >= 500 || REDE.test(String(erro?.message || '')));
}

// Mensagem em português para o painel (o detalhe técnico vai para o log local).
function traduzirErro(erro) {
  const texto = String(erro?.message || erro || '');
  if (/Request Entity Too Large|file is too big/i.test(texto)) return 'O Telegram recusou o envio por causa do tamanho dos arquivos.';
  if (/Too Many Requests/i.test(texto)) return 'O Telegram pediu para esperar (muitos envios seguidos). Tente de novo em alguns minutos.';
  if (REDE.test(texto)) return `A conexão com o Telegram caiu durante o envio (${texto.slice(0, 70)}). Verifique a internet.`;
  return texto;
}

// Repete a tarefa quando a conexão cai (até `tentativas` vezes, com espera crescente).
async function comRetentativas(rotulo, tarefa, ctx = {}, tentativas = 4) {
  for (let tentativa = 1; ; tentativa += 1) {
    const restaurar = ctx.marcarBytes?.();
    try {
      return await tarefa();
    } catch (erro) {
      if (!erroDeRede(erro) || tentativa >= tentativas) throw erro;
      restaurar?.();
      const espera = erro.retryAfter ? erro.retryAfter * 1000 : ([4000, 10000, 20000][tentativa - 1] || 20000);
      registro.aviso(`${rotulo}: ${erro.message}`, { tentativa, tentativas });
      ctx.aoTentativa?.({ rotulo, tentativa, total: tentativas, erro: erro.message, espera });
      await esperar(espera);
      if (ctx.sinal?.aborted) throw (ctx.sinal.reason instanceof Error ? ctx.sinal.reason : new Interrupcao('pausar'));
    }
  }
}

async function telegramRequest(metodo, corpo, { jaMigrou = false, aoBytes, aoAviso, sinal } = {}) {
  const url = `${process.env.TELEGRAM_API_URL || 'https://api.telegram.org'}/bot${process.env.TELEGRAM_BOT_TOKEN}/${metodo}`;
  let ok;
  let status;
  let dados;
  if (corpo instanceof CorpoMultipart) {
    ({ ok, status, dados } = await enviarMultipart(url, corpo, aoBytes, sinal));
  } else {
    let resposta;
    try {
      resposta = await fetch(url, { method: 'POST', body: corpo, signal: sinal });
    } catch (erro) {
      if (sinal?.aborted) throw (sinal.reason instanceof Error ? sinal.reason : new Interrupcao('pausar'));
      throw erro;
    }
    ok = resposta.ok;
    status = resposta.status;
    dados = await resposta.json().catch(() => ({ ok: false, description: 'Resposta inválida do Telegram.' }));
  }
  if (!ok || !dados.ok) {
    const novoChat = dados.parameters?.migrate_to_chat_id;
    if (novoChat && !jaMigrou && corpo.has?.('chat_id')) {
      const antigo = corpo.get('chat_id');
      chatsMigrados.set(String(antigo), String(novoChat));
      const aviso = `O grupo ${antigo} virou supergrupo. Usando o novo ID ${novoChat}. Atualize o .env com TELEGRAM_CHAT_ID=${novoChat} (ou TELEGRAM_GROUP_CHAT_ID, se for o grupo).`;
      registro.aviso(aviso);
      aoAviso?.(aviso);
      corpo.set('chat_id', String(novoChat));
      return telegramRequest(metodo, corpo, { jaMigrou: true, aoBytes, aoAviso, sinal });
    }
    let mensagem = dados.description || 'O Telegram recusou o envio.';
    if (dados.description === 'Bad Request: chat not found') mensagem = 'Chat do Telegram não encontrado. Envie uma mensagem para o bot e confirme o TELEGRAM_CHAT_ID.';
    else if (dados.description === 'Forbidden: bot was blocked by the user') mensagem = 'O bot foi bloqueado no Telegram. Desbloqueie o bot e envie uma mensagem para ele.';
    else if (novoChat) mensagem = `O grupo do Telegram virou supergrupo. Atualize o TELEGRAM_CHAT_ID no .env para ${novoChat}.`;
    const erro = new Error(mensagem);
    erro.status = status;
    erro.metodo = metodo;
    erro.tamanhoBytes = corpo instanceof CorpoMultipart ? corpo.tamanhoTotal : null;
    erro.retryAfter = dados.parameters?.retry_after;
    throw erro;
  }
  return dados.result;
}

// ───────────── Envios ─────────────
const idsDe = (resultado) => (Array.isArray(resultado) ? resultado : [resultado]).map((mensagem) => mensagem.message_id);

async function enviarTexto(chatId, texto, ctx = {}) {
  const resultado = await comRetentativas('Envio da mensagem', () => telegramRequest('sendMessage', new URLSearchParams({ chat_id: chatAtual(chatId), text: texto }), ctx), ctx);
  return idsDe(resultado);
}

// Fotos: uma foto vai como sendPhoto; várias, como álbum (até 10). A legenda fica na primeira.
async function enviarFotos(chatId, fotos, legenda, ctx = {}) {
  if (fotos.length === 1) {
    const resultado = await comRetentativas('Envio da foto', () => {
      const corpo = new CorpoMultipart();
      corpo.set('chat_id', chatAtual(chatId));
      corpo.set('caption', limitar(legenda, 1024));
      corpo.anexar('photo', fotos[0].arquivo, tipoMime(fotos[0].arquivo));
      return telegramRequest('sendPhoto', corpo, ctx);
    }, ctx);
    return idsDe(resultado);
  }
  const resultado = await comRetentativas(`Envio do álbum de ${fotos.length} fotos`, () => {
    const corpo = new CorpoMultipart();
    corpo.set('chat_id', chatAtual(chatId));
    corpo.set('media', JSON.stringify(fotos.map((foto, indice) => ({
      type: 'photo', media: `attach://arquivo${indice}`, ...(indice === 0 ? { caption: limitar(legenda, 1024) } : {})
    }))));
    fotos.forEach((foto, indice) => corpo.anexar(`arquivo${indice}`, foto.arquivo, tipoMime(foto.arquivo)));
    return telegramRequest('sendMediaGroup', corpo, ctx);
  }, ctx);
  return idsDe(resultado);
}

// Álbum único com fotos e vídeo: a legenda do equipamento fica só na primeira foto,
// para aparecer como legenda do álbum em vez de se repetir junto ao vídeo.
async function enviarAlbumMisto(chatId, itens, ctx = {}) {
  const resultado = await comRetentativas(`Envio do álbum com ${itens.length} arquivos`, () => {
    const corpo = new CorpoMultipart();
    corpo.set('chat_id', chatAtual(chatId));
    corpo.set('media', JSON.stringify(itens.map((item, indice) => ({
      type: item.tipo === 'video' ? 'video' : 'photo',
      media: `attach://arquivo${indice}`,
      ...(item.legenda ? { caption: limitar(item.legenda, 1024) } : {}),
      ...(item.tipo === 'video' ? {
        supports_streaming: true,
        ...(item.largura ? { width: item.largura } : {}),
        ...(item.altura ? { height: item.altura } : {}),
        ...(item.duracaoSegundos ? { duration: Math.round(item.duracaoSegundos) } : {})
      } : {})
    }))));
    itens.forEach((item, indice) => corpo.anexar(`arquivo${indice}`, item.arquivo, tipoMime(item.arquivo)));
    return telegramRequest('sendMediaGroup', corpo, ctx);
  }, ctx);
  return idsDe(resultado);
}

// Vídeo: sempre completo, em uma única mensagem (sendVideo).
async function enviarVideo(chatId, video, ctx = {}) {
  const resultado = await comRetentativas('Envio do vídeo', () => {
    const corpo = new CorpoMultipart();
    corpo.set('chat_id', chatAtual(chatId));
    corpo.set('caption', limitar(video.legenda, 1024));
    corpo.set('supports_streaming', 'true');
    if (video.largura) corpo.set('width', video.largura);
    if (video.altura) corpo.set('height', video.altura);
    if (video.duracaoSegundos) corpo.set('duration', Math.round(video.duracaoSegundos));
    corpo.anexar('video', video.arquivo, tipoMime(video.arquivo));
    return telegramRequest('sendVideo', corpo, ctx);
  }, ctx);
  return idsDe(resultado);
}

// Remove mensagens enviadas antes. Cada uma só é apagada no chat em que foi enviada.
async function apagarMensagens(ids, { ignorarErros = false } = {}) {
  const resultado = { apagadas: 0, falhas: 0, falhados: [] };
  if (!ids?.length || !process.env.TELEGRAM_BOT_TOKEN) return resultado;
  for (const item of ids) {
    const chatId = typeof item === 'object' ? item.chatId : process.env.TELEGRAM_CHAT_ID;
    const messageId = typeof item === 'object' ? item.messageId : item;
    if (!chatId || !messageId) continue;
    try {
      await telegramRequest('deleteMessage', new URLSearchParams({ chat_id: String(chatId), message_id: String(messageId) }));
      resultado.apagadas += 1;
    } catch (erro) {
      if (erro.message.includes('message to delete not found')) continue;
      if (!ignorarErros) throw erro;
      resultado.falhas += 1;
      resultado.falhados.push(item);
      registro.aviso(`Mensagem ${messageId} do chat ${chatId} não pôde ser apagada: ${erro.message}`);
    }
  }
  return resultado;
}

module.exports = {
  chatAtual, destinos, configurado, Interrupcao, erroDeRede, traduzirErro,
  enviarTexto, enviarFotos, enviarAlbumMisto, enviarVideo, apagarMensagens
};
