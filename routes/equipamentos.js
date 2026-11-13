const express = require('express');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { promisify } = require('node:util');
const { spawn } = require('node:child_process');
const multer = require('multer');
const db = require('../database/db');

// Este módulo concentra cadastros, uploads, sincronização e envio ao Telegram.
const router = express.Router();
const uploadDirectory = path.join(__dirname, '..', 'data', 'uploads');
const maxUploadMegabytes = Math.max(1, Number.parseInt(process.env.MAX_UPLOAD_MB || '200', 10) || 200);
const maxUploadBytes = maxUploadMegabytes * 1024 * 1024;
const telegramMaxFileMegabytes = Math.max(1, Number.parseInt(process.env.TELEGRAM_MAX_FILE_MB || '50', 10) || 50);
const telegramMaxFileBytes = telegramMaxFileMegabytes * 1024 * 1024;
const compressVideosForTelegram = process.env.TELEGRAM_COMPRESS_VIDEO !== 'false';
const cacheTelegramDirectory = path.join(__dirname, '..', 'data', 'cache-telegram');
const execFileAsync = promisify(execFile);
fs.mkdirSync(uploadDirectory, { recursive: true });

function registrarMovimentacao(emoji, acao, detalhes) {
  const hora = new Date().toLocaleTimeString('pt-BR', { hour12: false });
  console.log(`[${hora}] ${emoji} ${acao}${detalhes ? ` — ${detalhes}` : ''}`);
}

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, uploadDirectory),
  filename: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, `${crypto.randomUUID()}${extension}`);
  }
});

const upload = multer({
  // Os arquivos são guardados no Raspberry/PC; o banco armazena somente as URLs.
  storage,
  limits: { fileSize: maxUploadBytes },
  fileFilter: (_req, file, callback) => {
    // Só entram os campos conhecidos: fotos fixas, vídeo e fotos das partes personalizadas.
    if (!campoArquivoValido(file.fieldname)) return callback(null, false);
    const permitido = file.fieldname === 'video'
      ? file.mimetype.startsWith('video/')
      : file.mimetype.startsWith('image/');
    callback(permitido ? null : new Error('Envie imagens nos campos de foto e um vídeo no campo de vídeo.'), permitido);
  }
});

function campoArquivoValido(nome) {
  // Só entram o vídeo e as fotos das partes (fotoParte_<id>).
  return nome === 'video' || /^fotoParte_\d+$/.test(nome);
}

// Como cada parte gera um campo de foto dinâmico, o multer recebe qualquer campo
// válido (upload.any()). Aqui os arquivos voltam ao formato { campo: [arquivo] }
// usado pelo restante do código; só o primeiro de cada campo vale.
function agruparArquivos(req, _res, next) {
  const agrupados = {};
  for (const arquivo of Array.isArray(req.files) ? req.files : []) {
    if (agrupados[arquivo.fieldname]) {
      fs.rmSync(path.join(uploadDirectory, arquivo.filename), { force: true });
    } else {
      agrupados[arquivo.fieldname] = [arquivo];
    }
  }
  req.files = agrupados;
  next();
}

function obterDuracaoFfmpeg(saida) {
  const correspondencia = saida.match(/Duration:\s*(\d{2}):(\d{2}):([\d.]+)/);
  if (!correspondencia) return 0;
  return Number(correspondencia[1]) * 3600
    + Number(correspondencia[2]) * 60
    + Number(correspondencia[3]);
}

function formatarTempo(segundos) {
  const total = Math.max(0, Math.round(segundos));
  const minutos = Math.floor(total / 60);
  const restante = total % 60;
  return `${String(minutos).padStart(2, '0')}:${String(restante).padStart(2, '0')}`;
}

function executarFfmpegComProgresso(ffmpegPath, argumentos, duracaoSegundos, inicio, aoProgresso) {
  return new Promise((resolve, reject) => {
    const processo = spawn(ffmpegPath, argumentos, { windowsHide: true });
    let progresso = '';
    let erros = '';
    let ultimoPercentual = -1;
    processo.stdout.on('data', (dados) => {
      progresso += dados.toString();
      // O FFmpeg repete o bloco de progresso a cada ~0,5 s: guarda só o final e lê o ÚLTIMO tempo.
      if (progresso.length > 8000) progresso = progresso.slice(-4000);
      const tempos = progresso.match(/out_time_ms=(\d+)/g);
      const tempo = tempos ? Number(tempos[tempos.length - 1].split('=')[1]) / 1000000 : 0;
      if (!duracaoSegundos || tempo <= 0) return;
      const percentual = Math.min(100, Math.floor((tempo / duracaoSegundos) * 100));
      if (percentual === ultimoPercentual) return;
      ultimoPercentual = percentual;
      const decorrido = (Date.now() - inicio) / 1000;
      const estimado = percentual ? (decorrido * (100 - percentual)) / percentual : 0;
      process.stdout.write(`\r[Telegram] Progresso: ${percentual}% | restante estimado: ${formatarTempo(estimado)}   `);
      aoProgresso?.({ percentual, restanteS: estimado });
    });
    processo.stderr.on('data', (dados) => {
      erros += dados.toString();
      if (erros.length > 4000) erros = erros.slice(-2000);
    });
    processo.on('error', reject);
    processo.on('close', (codigo) => {
      process.stdout.write('\n');
      if (codigo) return reject(new Error(`FFmpeg encerrou com código ${codigo}: ${erros.slice(-1000)}`));
      return resolve();
    });
  });
}

function arquivoDoEquipamento(url) {
  if (!url || !url.startsWith('/uploads/')) return null;
  const nome = path.basename(url);
  const arquivo = path.join(uploadDirectory, nome);
  return fs.existsSync(arquivo) ? arquivo : null;
}

// Quando um grupo vira supergrupo, o Telegram troca o ID do chat (passa a começar com
// -100). O ID antigo para de funcionar e a resposta traz o novo: guardamos a troca
// para o envio continuar funcionando até o .env ser atualizado.
const chatsMigrados = new Map();

function chatAtual(chatId) {
  if (!chatId) return chatId;
  return chatsMigrados.get(String(chatId)) || String(chatId);
}

// Corpo multipart montado "na mão" para enviar os arquivos em stream (direto do disco,
// sem carregar o vídeo inteiro na memória) e poder contar os bytes já enviados.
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

function enviarMultipart(url, corpo, aoBytes) {
  return new Promise((resolve, reject) => {
    const alvo = new URL(url);
    const cliente = alvo.protocol === 'http:' ? http : https;
    const requisicao = cliente.request(alvo, {
      method: 'POST',
      headers: { 'Content-Type': corpo.tipoConteudo, 'Content-Length': corpo.tamanhoTotal }
    }, (resposta) => {
      const partes = [];
      resposta.on('data', (parte) => partes.push(parte));
      resposta.on('end', () => {
        try {
          resolve({ ok: resposta.statusCode >= 200 && resposta.statusCode < 300, dados: JSON.parse(Buffer.concat(partes).toString('utf8')) });
        } catch {
          reject(new Error('Resposta inválida do Telegram.'));
        }
      });
    });
    requisicao.on('error', reject);
    (async () => {
      try {
        for await (const pedaco of corpo.gerar()) {
          if (!requisicao.write(pedaco)) await new Promise((liberado) => requisicao.once('drain', liberado));
          aoBytes?.(pedaco.length);
        }
        requisicao.end();
      } catch (error) {
        requisicao.destroy(error);
      }
    })();
  });
}

function tipoMimeDoArquivo(arquivo) {
  return {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm'
  }[path.extname(arquivo).toLowerCase()] || 'application/octet-stream';
}

async function telegramRequest(method, body, { jaMigrou = false, aoBytes, aoAviso } = {}) {
  // Centraliza chamadas à Bot API e transforma respostas de erro em mensagens úteis.
  const url = `${process.env.TELEGRAM_API_URL || 'https://api.telegram.org'}/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`;
  let ok;
  let dados;
  if (body instanceof CorpoMultipart) {
    ({ ok, dados } = await enviarMultipart(url, body, aoBytes));
  } else {
    const resposta = await fetch(url, { method: 'POST', body });
    ok = resposta.ok;
    dados = await resposta.json();
  }
  if (!ok || !dados.ok) {
    const novoChat = dados.parameters?.migrate_to_chat_id;
    if (novoChat && !jaMigrou && body.has?.('chat_id')) {
      const antigo = body.get('chat_id');
      chatsMigrados.set(String(antigo), String(novoChat));
      const aviso = `O grupo ${antigo} virou supergrupo. Usando o novo ID ${novoChat}. Atualize o .env com TELEGRAM_CHAT_ID=${novoChat} (ou TELEGRAM_GROUP_CHAT_ID, se for o grupo).`;
      console.warn(`[Telegram] ${aviso}`);
      aoAviso?.(aviso);
      body.set('chat_id', String(novoChat));
      return telegramRequest(method, body, { jaMigrou: true, aoBytes, aoAviso });
    }
    if (dados.description === 'Bad Request: chat not found') {
      throw new Error('Chat do Telegram não encontrado. Envie uma mensagem para o bot e confirme o TELEGRAM_CHAT_ID.');
    }
    if (dados.description === 'Forbidden: bot was blocked by the user') {
      throw new Error('O bot foi bloqueado no Telegram. Desbloqueie o bot e envie uma mensagem para ele.');
    }
    if (novoChat) {
      throw new Error(`O grupo do Telegram virou supergrupo. Atualize o TELEGRAM_CHAT_ID no .env para ${novoChat}.`);
    }
    throw new Error(dados.description || 'O Telegram recusou o envio.');
  }
  return dados.result;
}

function caminhoCacheTelegram(arquivo) {
  return path.join(cacheTelegramDirectory, `${path.basename(arquivo)}.tg.mp4`);
}

function cacheTelegramValido(arquivo) {
  const emCache = caminhoCacheTelegram(arquivo);
  if (!fs.existsSync(emCache)) return false;
  const copia = fs.statSync(emCache);
  return copia.size > 0 && copia.size <= telegramMaxFileBytes && copia.mtimeMs >= fs.statSync(arquivo).mtimeMs;
}

// 'nenhum' (sem vídeo), 'dispensada' (já cabe no limite), 'cache' (cópia comprimida de um
// envio anterior) ou 'necessaria' (precisa comprimir agora).
function situacaoCompressao(arquivo) {
  if (!arquivo) return 'nenhum';
  if (!compressVideosForTelegram || fs.statSync(arquivo).size <= telegramMaxFileBytes) return 'dispensada';
  return cacheTelegramValido(arquivo) ? 'cache' : 'necessaria';
}

async function comprimirVideoParaTelegram(arquivo, acompanhamento = {}) {
  // Gera uma cópia menor; o vídeo original nunca é sobrescrito.
  const situacao = situacaoCompressao(arquivo);
  if (situacao === 'nenhum' || situacao === 'dispensada') return null;

  // Reenvios aproveitam a cópia já comprimida (guardada em data/cache-telegram).
  fs.mkdirSync(cacheTelegramDirectory, { recursive: true });
  const emCache = caminhoCacheTelegram(arquivo);
  if (situacao === 'cache') {
    console.log('[Telegram] Usando o vídeo já comprimido de um envio anterior.');
    return emCache;
  }

  const ffmpegPath = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const temporario = path.join(os.tmpdir(), `lacretrack-telegram-${crypto.randomUUID()}.mp4`);
  try {
    let duracaoSegundos = 0;
    try {
      const { stdout } = await execFileAsync(ffmpegPath, ['-i', arquivo], {
        windowsHide: true,
        maxBuffer: 1024 * 1024 * 4
      });
      duracaoSegundos = obterDuracaoFfmpeg(stdout);
    } catch (error) {
      duracaoSegundos = obterDuracaoFfmpeg(`${error.stdout || ''}\n${error.stderr || ''}`);
    }

    const qualidades = ['28', '32', '36'];
    for (const [indice, crf] of qualidades.entries()) {
      const inicio = Date.now();
      console.log(`[Telegram] Comprimindo vídeo (qualidade ${crf})...`);
      acompanhamento.aoTentativa?.({ tentativa: indice + 1, total: qualidades.length, crf });
      await executarFfmpegComProgresso(ffmpegPath, [
        '-y', '-i', arquivo,
        '-vf', 'scale=1280:-2:force_original_aspect_ratio=decrease',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', crf,
        '-c:a', 'aac', '-b:a', '96k',
        '-movflags', '+faststart',
        '-progress', 'pipe:1',
        '-nostats',
        temporario
      ], duracaoSegundos, inicio, acompanhamento.aoProgresso);
      const tamanhoMb = fs.statSync(temporario).size / 1024 / 1024;
      console.log(`[Telegram] Compressão concluída: ${tamanhoMb.toFixed(2)} MB.`);
      const coube = tamanhoMb <= telegramMaxFileBytes / 1024 / 1024;
      acompanhamento.aoTentativaConcluida?.({ tentativa: indice + 1, total: qualidades.length, tamanhoMb, coube });
      if (coube) {
        // copyFileSync (e não rename) porque a pasta temporária pode estar em outro disco.
        fs.copyFileSync(temporario, emCache);
        fs.rmSync(temporario, { force: true });
        return emCache;
      }
    }
    throw new Error(`Não foi possível comprimir o vídeo para menos de ${telegramMaxFileMegabytes} MB.`);
  } catch (error) {
    fs.rmSync(temporario, { force: true });
    if (error.code === 'ENOENT') {
      throw new Error('FFmpeg não está instalado. Instale o FFmpeg para enviar vídeos grandes automaticamente.');
    }
    throw error;
  }
}

function destinosTelegram() {
  // O primeiro destino é o chat principal; o segundo é opcional e representa o grupo.
  const destinos = [process.env.TELEGRAM_CHAT_ID, process.env.TELEGRAM_GROUP_CHAT_ID]
    .map((chatId) => String(chatId || '').trim())
    .filter(Boolean)
    .map(chatAtual);
  return [...new Set(destinos)];
}

// Divide em grupos de até `tamanho` itens, sem deixar um grupo com apenas 1 (o álbum exige 2 ou mais).
function dividirEmGrupos(itens, tamanho) {
  const grupos = [];
  for (let i = 0; i < itens.length; i += tamanho) grupos.push(itens.slice(i, i + tamanho));
  const ultimo = grupos[grupos.length - 1];
  if (grupos.length > 1 && ultimo.length === 1) ultimo.unshift(grupos[grupos.length - 2].pop());
  return grupos;
}

// Monta a mensagem (legenda organizada) e a lista de mídias de um equipamento.
function prepararMensagemTelegram(equipamento, videoTelegram) {
  const partesComCodigo = (equipamento.partes || []).filter((parte) => parte.codigo);
  const blocos = [
    [
      `📦 ${equipamento.nome || equipamento.modelo}`,
      `🆔 ID do equipamento: #${equipamento.id}`,
      equipamento.nome ? `Modelo: ${equipamento.modelo}` : null
    ],
    [
      equipamento.clienteCodigo ? `👤 Cliente: ${equipamento.clienteNome} (${equipamento.clienteCodigo})` : null,
      equipamento.clienteLocal ? `📍 Local: ${equipamento.clienteLocal}` : null,
      equipamento.conjuntoCodigo ? `⚡ ETEN: ${equipamento.conjuntoCodigo}${equipamento.conjuntoNome ? ` (${equipamento.conjuntoNome})` : ''}` : null
    ],
    partesComCodigo.length
      ? ['🔢 Códigos', ...partesComCodigo.map((parte) => `• ${parte.nome}: ${parte.codigo}`)]
      : []
  ];
  const legenda = blocos
    .map((linhas) => linhas.filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n');
  const video = videoTelegram || arquivoDoEquipamento(equipamento.videoUrl);
  const arquivos = [
    ...(equipamento.partes || []).map((parte) => {
      const arquivoParte = arquivoDoEquipamento(parte.fotoUrl);
      return arquivoParte
        ? { arquivo: arquivoParte, tipo: 'photo', rotulo: `foto: ${parte.nome.toLowerCase()}`, legenda: `📷 Foto: ${parte.nome.toLowerCase()}` }
        : null;
    }),
    video ? { arquivo: video, tipo: 'video', rotulo: 'vídeo do teste', legenda: '🎬 Vídeo do teste do equipamento' } : null
  ].filter(Boolean);
  const arquivosEnviaveis = arquivos.filter((item) => fs.statSync(item.arquivo).size <= telegramMaxFileBytes);
  const arquivosExcedentes = arquivos.filter((item) => !arquivosEnviaveis.includes(item));
  const legendaFinal = arquivosExcedentes.length
    ? `${legenda}\n\n⚠️ Não enviado (acima de ${telegramMaxFileMegabytes} MB): ${arquivosExcedentes.map((item) => item.rotulo).join(', ')}.`
    : legenda;
  // O Telegram limita a legenda de mídias a 1024 caracteres (e mensagens de texto a 4096).
  const legendaMidia = legendaFinal.length > 1024 ? `${legendaFinal.slice(0, 1020)}...` : legendaFinal;
  const bytes = arquivosEnviaveis.reduce((soma, item) => soma + fs.statSync(item.arquivo).size, 0);
  return { legendaFinal, legendaMidia, arquivosEnviaveis, arquivosExcedentes, bytes };
}

async function enviarParaChatTelegram(preparo, chatId, opcoes = {}) {
  // Envia a mensagem pronta para um destino específico.
  const { legendaFinal, legendaMidia, arquivosEnviaveis } = preparo;

  if (arquivosEnviaveis.length > 1) {
    console.log(`[Telegram] Enviando mídias para ${chatId}.`);
    // O Telegram aceita no máximo 10 mídias por álbum; acima disso o envio é dividido em grupos.
    const idsEnviados = [];
    for (const [indiceGrupo, grupo] of dividirEmGrupos(arquivosEnviaveis, 10).entries()) {
      const corpo = new CorpoMultipart();
      corpo.set('chat_id', chatId);
      const media = grupo.map((item, index) => {
        const entrada = { type: item.tipo, media: `attach://arquivo${index}` };
        if (indiceGrupo === 0 && index === 0) entrada.caption = legendaMidia;
        return entrada;
      });
      corpo.set('media', JSON.stringify(media));
      grupo.forEach((item, index) => corpo.anexar(`arquivo${index}`, item.arquivo, tipoMimeDoArquivo(item.arquivo)));
      const mensagens = await telegramRequest('sendMediaGroup', corpo, opcoes);
      idsEnviados.push(...mensagens.map((mensagem) => mensagem.message_id));
    }
    return idsEnviados;
  }
  if (arquivosEnviaveis.length === 1) {
    console.log(`[Telegram] Enviando mídia para ${chatId}.`);
    const item = arquivosEnviaveis[0];
    const corpo = new CorpoMultipart();
    corpo.set('chat_id', chatId);
    corpo.set('caption', `${legendaMidia}\n\n${item.legenda}`.slice(0, 1024));
    corpo.anexar(item.tipo === 'photo' ? 'photo' : 'video', item.arquivo, tipoMimeDoArquivo(item.arquivo));
    const mensagem = await telegramRequest(item.tipo === 'photo' ? 'sendPhoto' : 'sendVideo', corpo, opcoes);
    return [mensagem.message_id];
  }
  const form = new URLSearchParams({ chat_id: chatId, text: legendaFinal });
  console.log(`[Telegram] Enviando informações para ${chatId}.`);
  const mensagem = await telegramRequest('sendMessage', form, opcoes);
  return [mensagem.message_id];
}

// ───────────── Acompanhamento de cada envio (fila de envio) ─────────────
// Cada envio ao Telegram é um "job" com fases (fila → apagando → comprimindo → enviando →
// concluído/erro), porcentagem, tempos e um log. O estado ao vivo fica na memória e o
// histórico fica na tabela telegram_envios (a página "Fila de envio" lê os dois).
const FASES_ATIVAS = ['apagando', 'comprimindo', 'enviando'];
const MAX_LINHAS_LOG = 150;
const MAX_HISTORICO = 200;
const ROTULOS_FASE = {
  fila: 'Na fila',
  apagando: 'Removendo mensagens antigas',
  comprimindo: 'Comprimindo vídeo',
  enviando: 'Enviando ao Telegram',
  concluido: 'Concluído',
  erro: 'Falhou',
  cancelado: 'Cancelado'
};

const megabytes = (bytes) => (bytes / 1024 / 1024).toFixed(1).replace('.', ',');

function logJob(job, mensagem, nivel = 'info') {
  if (!job) return;
  job.log.push({ t: new Date().toISOString(), msg: mensagem, nivel });
  if (job.log.length > MAX_LINHAS_LOG) job.log.shift();
}

function persistirJob(job) {
  const dados = serializarJob(job);
  return executar(
    `UPDATE telegram_envios
     SET status = ?, progresso = ?, erro = ?, tamanho_bytes = ?, compressao_ms = ?, upload_ms = ?,
         total_ms = ?, log = ?, iniciado_em = ?, concluido_em = ?
     WHERE id = ?`,
    [
      job.status, dados.progresso, job.erro || null, job.totalBytes || null, dados.compressao.ms || null,
      dados.upload.ms || null, dados.decorridoMs || null, JSON.stringify(job.log),
      job.iniciadoEm ? new Date(job.iniciadoEm).toISOString() : null,
      job.concluidoEm ? new Date(job.concluidoEm).toISOString() : null,
      job.id
    ]
  ).catch(() => {});
}

function mudarFaseJob(job, status, mensagem) {
  if (!job) return;
  job.status = status;
  if (mensagem) logJob(job, mensagem);
  persistirJob(job);
}

// Estado do job no formato da API (porcentagens, tempos e velocidade calculados na hora).
function serializarJob(job) {
  const agora = Date.now();
  const terminou = ['concluido', 'erro', 'cancelado'].includes(job.status);
  const fimCompressao = job.compFim || (job.compInicio && !terminou ? agora : job.compFim);
  const compMs = job.compInicio ? (fimCompressao || agora) - job.compInicio : 0;
  const compPct = job.compFim ? 100 : (job.compPct || 0);
  const compRestanteS = !job.compFim && compPct > 0 && job.compInicio
    ? ((agora - job.compInicio) / 1000) * (100 - compPct) / compPct
    : null;
  const upMs = job.upInicio ? (job.upFim || agora) - job.upInicio : 0;
  const enviado = job.enviadoBytes || 0;
  const total = job.totalBytes || 0;
  let upPct = 0;
  if (job.upFim) upPct = 100;
  else if (total > 0) upPct = Math.min(99, Math.floor((enviado / total) * 100));
  else if (job.chatsTotal) upPct = Math.floor(((job.chatsFeitos || 0) / job.chatsTotal) * 100);
  const velocidade = job.upInicio && enviado > 0 && upMs > 500 ? enviado / (upMs / 1000) : null;
  const upRestanteS = velocidade && !job.upFim ? Math.max(0, (total - enviado) / velocidade) : null;
  const peso = job.pesoCompressao || 0;
  let progresso = job.status === 'concluido' ? 100 : Math.floor(peso * compPct + (1 - peso) * upPct);
  if (job.status === 'fila') progresso = 0;
  const decorridoMs = job.iniciadoEm ? (job.concluidoEm || agora) - job.iniciadoEm : 0;
  return {
    id: job.id,
    equipamentoId: job.equipamentoId,
    titulo: job.titulo,
    detalhe: job.detalhe,
    status: job.status,
    etapa: ROTULOS_FASE[job.status] || job.status,
    progresso,
    compressao: {
      usada: Boolean(job.compInicio),
      pct: compPct,
      ms: compMs,
      restanteS: compRestanteS,
      tentativa: job.compTentativa || null,
      totalTentativas: job.compTotalTentativas || null
    },
    upload: {
      pct: upPct,
      ms: upMs,
      enviadoBytes: enviado,
      totalBytes: total,
      velocidadeBps: velocidade,
      restanteS: upRestanteS,
      destinosFeitos: job.chatsFeitos || 0,
      destinosTotal: job.chatsTotal || 0
    },
    decorridoMs,
    esperaMs: (job.iniciadoEm || agora) - job.criadoEm,
    erro: job.erro || null,
    log: job.log,
    criadoEm: new Date(job.criadoEm).toISOString(),
    iniciadoEm: job.iniciadoEm ? new Date(job.iniciadoEm).toISOString() : null,
    concluidoEm: job.concluidoEm ? new Date(job.concluidoEm).toISOString() : null
  };
}

function jobDoBanco(linha) {
  let log = [];
  try {
    log = JSON.parse(linha.log || '[]');
  } catch {
    log = [];
  }
  const criado = Date.parse(linha.criado_em);
  const iniciado = linha.iniciado_em ? Date.parse(linha.iniciado_em) : null;
  return {
    id: linha.id,
    equipamentoId: linha.equipamento_id,
    titulo: linha.titulo,
    detalhe: linha.detalhe,
    status: linha.status,
    etapa: ROTULOS_FASE[linha.status] || linha.status,
    progresso: linha.status === 'concluido' ? 100 : (linha.progresso || 0),
    compressao: { usada: Boolean(linha.compressao_ms), pct: linha.compressao_ms ? 100 : 0, ms: linha.compressao_ms || 0, restanteS: null },
    upload: {
      pct: linha.status === 'concluido' ? 100 : 0,
      ms: linha.upload_ms || 0,
      enviadoBytes: linha.status === 'concluido' ? (linha.tamanho_bytes || 0) : 0,
      totalBytes: linha.tamanho_bytes || 0,
      velocidadeBps: linha.upload_ms && linha.tamanho_bytes ? linha.tamanho_bytes / (linha.upload_ms / 1000) : null,
      restanteS: null
    },
    decorridoMs: linha.total_ms || 0,
    esperaMs: iniciado ? iniciado - criado : 0,
    erro: linha.erro,
    log,
    criadoEm: linha.criado_em,
    iniciadoEm: linha.iniciado_em,
    concluidoEm: linha.concluido_em
  };
}

function apagarMensagensDeEnvioAntigo() {
  return executar(
    `DELETE FROM telegram_envios WHERE id NOT IN (SELECT id FROM telegram_envios ORDER BY id DESC LIMIT ${MAX_HISTORICO})`
  ).catch(() => {});
}

async function apagarMensagensTelegram(ids, { ignorarErros = false } = {}) {
  // Remove mensagens antigas ao reenviar ou excluir um equipamento. Cada mensagem só é
  // apagada no chat em que foi enviada (o ID da mensagem só vale dentro do próprio chat).
  // Com ignorarErros, as que não puderem ser apagadas (por exemplo, com mais de 48 h) ficam
  // no chat e as demais continuam sendo apagadas.
  const resultado = { apagadas: 0, falhas: 0 };
  if (!ids?.length || !process.env.TELEGRAM_BOT_TOKEN) return resultado;
  for (const item of ids) {
    const chatId = typeof item === 'object' ? item.chatId : process.env.TELEGRAM_CHAT_ID;
    const messageId = typeof item === 'object' ? item.messageId : item;
    if (!chatId || !messageId) continue;
    const body = new URLSearchParams({
      chat_id: String(chatId),
      message_id: String(messageId)
    });
    try {
      await telegramRequest('deleteMessage', body);
      resultado.apagadas += 1;
    } catch (error) {
      if (error.message.includes('message to delete not found')) continue;
      if (!ignorarErros) throw error;
      resultado.falhas += 1;
      console.error(`[Telegram] Mensagem ${messageId} do chat ${chatId} não pôde ser apagada: ${error.message}`);
    }
  }
  return resultado;
}

// Repete o envio para cada chat configurado e guarda os IDs por destino.
async function enviarParaTelegram(equipamento, job = null) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatIds = destinosTelegram();
  if (!token || !process.env.TELEGRAM_CHAT_ID) {
    throw new Error('Configure TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no arquivo .env.');
  }
  // Partes: usa as já carregadas ou busca no banco.
  equipamento = { ...equipamento, partes: equipamento.partes || await carregarPartesDoEquipamento(equipamento.id) };

  // 1) Vídeo: comprimir só se for maior que o limite do Telegram.
  const videoOriginal = arquivoDoEquipamento(equipamento.videoUrl);
  const situacao = situacaoCompressao(videoOriginal);
  if (job) job.pesoCompressao = situacao === 'necessaria' ? 0.5 : 0;
  let videoTelegram = null;
  if (situacao === 'necessaria') {
    const tamanhoOriginal = fs.statSync(videoOriginal).size;
    job.compInicio = Date.now();
    mudarFaseJob(job, 'comprimindo', `Comprimindo o vídeo (${megabytes(tamanhoOriginal)} MB) para caber no limite de ${telegramMaxFileMegabytes} MB.`);
    videoTelegram = await comprimirVideoParaTelegram(videoOriginal, {
      aoTentativa: ({ tentativa, total, crf }) => {
        if (!job) return;
        job.compTentativa = tentativa;
        job.compTotalTentativas = total;
        job.compPct = 0;
        job.compInicio = Date.now();
        logJob(job, `Compressão, tentativa ${tentativa} de ${total} (qualidade ${crf}).`);
      },
      aoProgresso: ({ percentual }) => { if (job) job.compPct = percentual; },
      aoTentativaConcluida: ({ tamanhoMb, coube, tentativa, total }) => {
        logJob(job, coube
          ? `Vídeo comprimido: ${tamanhoMb.toFixed(1).replace('.', ',')} MB.`
          : `Ainda ficou com ${tamanhoMb.toFixed(1).replace('.', ',')} MB (acima de ${telegramMaxFileMegabytes} MB)${tentativa < total ? '; tentando uma qualidade menor.' : '.'}`,
        coube ? 'info' : 'aviso');
      }
    });
    if (job) {
      job.compFim = Date.now();
      job.compPct = 100;
      logJob(job, `Compressão concluída em ${formatarTempo((job.compFim - job.compInicio) / 1000)}.`);
    }
  } else if (situacao === 'cache') {
    videoTelegram = await comprimirVideoParaTelegram(videoOriginal);
    logJob(job, 'Usando o vídeo já comprimido de um envio anterior (sem comprimir de novo).');
  } else if (situacao === 'dispensada') {
    logJob(job, `Vídeo de ${megabytes(fs.statSync(videoOriginal).size)} MB dentro do limite: enviado sem compressão.`);
  }

  // 2) Mensagem e mídias.
  const preparo = prepararMensagemTelegram(equipamento, videoTelegram);
  if (job) {
    job.totalBytes = preparo.bytes * chatIds.length;
    job.enviadoBytes = 0;
    job.chatsTotal = chatIds.length;
    job.chatsFeitos = 0;
  }
  if (preparo.arquivosExcedentes.length) {
    logJob(job, `Não enviado por exceder ${telegramMaxFileMegabytes} MB: ${preparo.arquivosExcedentes.map((item) => item.rotulo).join(', ')}.`, 'aviso');
  }

  // 3) Upload para cada destino.
  mudarFaseJob(
    job,
    'enviando',
    `Enviando ${preparo.arquivosEnviaveis.length} arquivo(s) (${megabytes(preparo.bytes)} MB) para ${chatIds.length} destino(s).`
  );
  if (job) job.upInicio = Date.now();
  const mensagens = [];
  for (const [indice, chatId] of chatIds.entries()) {
    logJob(job, `Enviando para o destino ${indice + 1} (…${String(chatId).slice(-4)}).`);
    const ids = await enviarParaChatTelegram(preparo, chatId, {
      aoBytes: (bytes) => { if (job) job.enviadoBytes += bytes; },
      aoAviso: (aviso) => logJob(job, aviso, 'aviso')
    });
    // chatAtual: se o grupo migrou durante este envio, guarda o ID novo.
    mensagens.push(...ids.map((messageId) => ({ chatId: chatAtual(chatId), messageId })));
    if (job) job.chatsFeitos += 1;
    logJob(job, `Destino ${indice + 1}: ${ids.length} mensagem(ns) enviada(s).`);
  }
  if (job) job.upFim = Date.now();
  return mensagens;
}

// Reenvio: apaga a versão antiga (se houver) e envia a nova no lugar. O que não puder ser
// apagado (como mensagens com mais de 48 h) fica no chat e a nova é enviada mesmo assim.
async function substituirNoTelegram(equipamento, job = null) {
  try {
    // Trava de segurança: só apaga o que está registrado neste equipamento e que não
    // conste também no registro de outro (nunca remove a mensagem de outro equipamento).
    const outros = await consultar(
      'SELECT telegram_message_ids FROM equipamentos_cadastrados WHERE id != ? AND telegram_message_ids IS NOT NULL',
      [equipamento.id]
    );
    const deOutros = new Set();
    for (const outro of outros) {
      for (const item of idsTelegram({ telegramMessageIds: outro.telegram_message_ids })) {
        if (typeof item === 'object') deOutros.add(`${item.chatId}:${item.messageId}`);
      }
    }
    const proprios = idsTelegram(equipamento).filter(
      (item) => typeof item !== 'object' || !deOutros.has(`${item.chatId}:${item.messageId}`)
    );
    if (proprios.length) {
      mudarFaseJob(job, 'apagando', `Removendo ${proprios.length} mensagem(ns) da versão anterior.`);
      const { apagadas, falhas } = await apagarMensagensTelegram(proprios, { ignorarErros: true });
      logJob(job, falhas
        ? `${apagadas} mensagem(ns) removida(s); ${falhas} não puderam ser apagadas (ficam no chat).`
        : `${apagadas} mensagem(ns) antiga(s) removida(s).`,
      falhas ? 'aviso' : 'info');
    }
  } catch (error) {
    console.error(`[Telegram] Não foi possível apagar a mensagem antiga do equipamento ${equipamento.id}: ${error.message}`);
    logJob(job, `Não foi possível apagar a mensagem antiga: ${error.message}`, 'aviso');
  }
  return enviarParaTelegram(equipamento, job);
}

// ───────────── Fila de envio ao Telegram ─────────────
// Apertar "Telegram" só coloca o equipamento na fila e libera a tela na hora. Um
// processo em segundo plano envia um equipamento de cada vez (comprimir o vídeo e
// subir as mídias leva tempo), enquanto o usuário continua cadastrando e editando.
// O estado de cada equipamento fica em telegram_status (fila, enviando, enviado,
// alterado ou erro) e o detalhe de cada envio na tabela telegram_envios.
const filaTelegram = [];
let envioEmAndamento = null;
let filaRodando = false;

function limparCacheTelegram() {
  // Apaga vídeos comprimidos cujo original não existe mais.
  try {
    for (const nome of fs.readdirSync(cacheTelegramDirectory)) {
      const original = nome.replace(/\.tg\.mp4$/, '');
      if (!fs.existsSync(path.join(uploadDirectory, original))) {
        fs.rmSync(path.join(cacheTelegramDirectory, nome), { force: true });
      }
    }
  } catch {
    // Sem cache ainda: nada a limpar.
  }
}

function removerDaFilaTelegram(equipamentoId) {
  for (let i = filaTelegram.length - 1; i >= 0; i -= 1) {
    if (filaTelegram[i].equipamentoId !== Number(equipamentoId)) continue;
    const [job] = filaTelegram.splice(i, 1);
    job.status = 'cancelado';
    job.erro = 'O equipamento foi excluído.';
    job.concluidoEm = Date.now();
    logJob(job, 'Cancelado: o equipamento foi excluído.', 'aviso');
    persistirJob(job);
  }
}

// Cancela um envio que ainda está esperando na fila (o que já começou não é interrompido).
async function cancelarJobTelegram(jobId) {
  const posicao = filaTelegram.findIndex((job) => job.id === Number(jobId));
  if (posicao < 0) return false;
  const [job] = filaTelegram.splice(posicao, 1);
  job.status = 'cancelado';
  job.concluidoEm = Date.now();
  logJob(job, 'Cancelado pelo usuário antes de começar.', 'aviso');
  await persistirJob(job);
  await executar(
    'UPDATE equipamentos_cadastrados SET telegram_status = ?, telegram_erro = ? WHERE id = ?',
    [job.statusAnterior || null, job.erroAnterior || null, job.equipamentoId]
  ).catch(() => {});
  return true;
}

async function finalizarJob(job, status, erro = null) {
  job.status = status;
  job.erro = erro;
  job.concluidoEm = Date.now();
  if (job.compInicio && !job.compFim) job.compFim = job.concluidoEm;
  if (job.upInicio && !job.upFim && status === 'concluido') job.upFim = job.concluidoEm;
  const total = formatarTempo((job.concluidoEm - (job.iniciadoEm || job.criadoEm)) / 1000);
  logJob(job, status === 'concluido' ? `Envio concluído em ${total}.` : `Falhou: ${erro}`, status === 'concluido' ? 'ok' : 'erro');
  await persistirJob(job);
  await apagarMensagensDeEnvioAntigo();
}

async function processarFilaTelegram() {
  if (filaRodando) return;
  filaRodando = true;
  try {
    while (filaTelegram.length) {
      const job = filaTelegram.shift();
      envioEmAndamento = job;
      job.iniciadoEm = Date.now();
      logJob(job, 'Início do envio.');
      try {
        const equipamento = await buscarEquipamentoComPromessa(job.equipamentoId);
        if (!equipamento) {
          await finalizarJob(job, 'erro', 'O equipamento não existe mais.');
          continue;
        }
        await executar("UPDATE equipamentos_cadastrados SET telegram_status = 'enviando', telegram_erro = NULL WHERE id = ?", [job.equipamentoId]);
        const mensagens = await substituirNoTelegram(equipamento, job);
        await executar(
          `UPDATE equipamentos_cadastrados
           SET telegram_message_ids = ?, telegram_status = 'enviado', telegram_erro = NULL, telegram_enviado_em = ?
           WHERE id = ?`,
          [JSON.stringify(mensagens), new Date().toISOString(), job.equipamentoId]
        );
        registrarMovimentacao('📨', 'EQUIPAMENTO ENVIADO AO TELEGRAM', `id ${job.equipamentoId}`);
        await finalizarJob(job, 'concluido');
      } catch (error) {
        console.error(`[Telegram] Falha ao enviar equipamento ${job.equipamentoId}: ${error.message}`);
        const motivo = String(error.message || 'Falha ao enviar.').slice(0, 300);
        await executar(
          "UPDATE equipamentos_cadastrados SET telegram_status = 'erro', telegram_erro = ? WHERE id = ?",
          [motivo, job.equipamentoId]
        ).catch(() => {});
        await finalizarJob(job, 'erro', motivo);
      }
    }
  } finally {
    envioEmAndamento = null;
    filaRodando = false;
    limparCacheTelegram();
  }
}

// Coloca equipamentos na fila (ignora os que já estão nela) e inicia o envio em segundo plano.
async function enfileirarTelegram(ids) {
  let novos = 0;
  for (const id of ids) {
    if (filaTelegram.some((job) => job.equipamentoId === id) || envioEmAndamento?.equipamentoId === id) continue;
    const equipamento = await consultarUm(
      `SELECT e.id, e.nome, e.telegram_status AS statusAnterior, e.telegram_erro AS erroAnterior,
              m.nome AS modelo, c.nome AS clienteNome, c.codigo AS clienteCodigo, g.codigo AS conjuntoCodigo
       FROM equipamentos_cadastrados e
       JOIN modelos_equipamentos m ON m.id = e.modelo_id
       LEFT JOIN clientes c ON c.id = e.cliente_id
       LEFT JOIN conjuntos_equipamentos g ON g.id = e.conjunto_id
       WHERE e.id = ?`,
      [id]
    );
    if (!equipamento) continue;
    const criadoEm = Date.now();
    const titulo = `#${equipamento.id} · ${equipamento.nome || equipamento.modelo}`;
    const detalhe = [equipamento.clienteNome && `${equipamento.clienteNome}${equipamento.clienteCodigo ? ` (${equipamento.clienteCodigo})` : ''}`, equipamento.conjuntoCodigo]
      .filter(Boolean).join(' · ');
    const resultado = await executar(
      "INSERT INTO telegram_envios (equipamento_id, titulo, detalhe, status, criado_em) VALUES (?, ?, ?, 'fila', ?)",
      [id, titulo, detalhe, new Date(criadoEm).toISOString()]
    );
    const job = {
      id: resultado.lastID,
      equipamentoId: id,
      titulo,
      detalhe,
      status: 'fila',
      criadoEm,
      statusAnterior: equipamento.statusAnterior,
      erroAnterior: equipamento.erroAnterior,
      log: []
    };
    logJob(job, 'Entrou na fila de envio.');
    await executar("UPDATE equipamentos_cadastrados SET telegram_status = 'fila', telegram_erro = NULL WHERE id = ?", [id]);
    await persistirJob(job);
    filaTelegram.push(job);
    novos += 1;
  }
  processarFilaTelegram();
  return novos;
}

function telegramConfigurado() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

function idsTelegram(equipamento) {
  try {
    const ids = equipamento.telegramMessageIds ? JSON.parse(equipamento.telegramMessageIds) : [];
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

// Impede códigos repetidos dentro do equipamento e em outros equipamentos.
// Devolve a mensagem de erro ou null quando todos estão livres.
async function verificarCodigosDisponiveis(codigos, equipamentoId) {
  const valores = codigos.map((valor) => String(valor || '').trim()).filter(Boolean);
  const repetido = valores.find((valor, indice) => valores.indexOf(valor) !== indice);
  if (repetido) return `Código duplicado: ${repetido}. Cada parte precisa ter um código diferente.`;
  if (!valores.length) return null;

  const parametros = [...valores];
  if (equipamentoId) parametros.push(equipamentoId);
  const existente = await consultarUm(
    `SELECT equipamento_id FROM equipamento_partes
     WHERE codigo IN (${valores.map(() => '?').join(',')}) ${equipamentoId ? 'AND equipamento_id != ?' : ''}
     LIMIT 1`,
    parametros
  );
  return existente ? 'Código já cadastrado: use um código diferente do registrado em outro equipamento.' : null;
}

// Campos e junções usados para listar e enviar equipamentos (as partes vêm de equipamento_partes).
const CAMPOS_EQUIPAMENTO = `e.id, e.modelo_id AS modeloId, e.cliente_id AS clienteId,
            e.conjunto_id AS conjuntoId, e.nome, e.observacoes, e.video_url AS videoUrl,
            e.telegram_message_ids AS telegramMessageIds, e.telegram_status AS telegramStatus,
            e.telegram_erro AS telegramErro, e.telegram_enviado_em AS telegramEnviadoEm, m.nome AS modelo,
            c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal,
            g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo`;
const JUNCOES_EQUIPAMENTO = `FROM equipamentos_cadastrados e
     JOIN modelos_equipamentos m ON m.id = e.modelo_id
     LEFT JOIN clientes c ON c.id = e.cliente_id
     LEFT JOIN conjuntos_equipamentos g ON g.id = e.conjunto_id`;

function buscarEquipamento(id, callback) {
  db.get(
    `SELECT ${CAMPOS_EQUIPAMENTO} ${JUNCOES_EQUIPAMENTO} WHERE e.id = ?`,
    [id],
    (error, equipamento) => {
      if (error || !equipamento) return callback(error, equipamento);
      return carregarPartesDoEquipamento(equipamento.id)
        .then((partes) => callback(null, { ...equipamento, partes }))
        .catch((partesError) => callback(partesError));
    }
  );
}

router.get('/clientes', (_req, res) => {
  db.all('SELECT id, nome, codigo, local FROM clientes ORDER BY nome, local', (error, clientes) => {
    if (error) return enviarErro(res, 500, 'Não foi possível carregar os clientes.');
    return res.json(clientes);
  });
});

router.get('/clientes/:id/conjuntos', (req, res) => {
    db.all(
      `SELECT g.id, g.cliente_id AS clienteId, g.nome, g.codigo,
              (SELECT COUNT(*) FROM equipamentos_cadastrados e WHERE e.conjunto_id = g.id) AS equipamentos,
              (SELECT GROUP_CONCAT(m.nome, ', ') FROM equipamentos_cadastrados e
                 JOIN modelos_equipamentos m ON m.id = e.modelo_id WHERE e.conjunto_id = g.id) AS modelos
       FROM conjuntos_equipamentos g WHERE g.cliente_id = ? ORDER BY g.codigo`,
      [req.params.id],
      (error, conjuntos) => {
      if (error) return enviarErro(res, 500, 'Não foi possível carregar os conjuntos.');
      return res.json(conjuntos);
    });
  });

router.post('/clientes/:id/conjuntos', (req, res) => {
    const codigo = String(req.body.codigo || '').trim();
    const nome = String(req.body.nome || '').trim() || null;
    if (!codigo) return enviarErro(res, 400, 'Informe o código do conjunto.');
    db.get('SELECT id FROM clientes WHERE id = ?', [req.params.id], (clienteError, cliente) => {
      if (clienteError || !cliente) return enviarErro(res, 404, 'Cliente não encontrado.');
      db.run('INSERT INTO conjuntos_equipamentos (cliente_id, nome, codigo) VALUES (?, ?, ?)', [req.params.id, nome, codigo], function (insertError) {
          if (insertError && insertError.code === 'SQLITE_CONSTRAINT') {
            return enviarErro(res, 409, 'Este cliente já tem um conjunto com esse código.');
          }
          if (insertError) return enviarErro(res, 500, 'Não foi possível cadastrar o conjunto.');
          registrarMovimentacao('📦', 'CONJUNTO CADASTRADO', `${codigo} | cliente ${req.params.id}`);
          return res.status(201).json({ id: this.lastID, clienteId: Number(req.params.id), nome, codigo });
      });
    });
  });

router.put('/conjuntos/:id', (req, res) => {
    const codigo = String(req.body.codigo || '').trim();
    const nome = String(req.body.nome || '').trim() || null;
    if (!codigo) return enviarErro(res, 400, 'Informe o código do conjunto.');
    db.run('UPDATE conjuntos_equipamentos SET nome = ?, codigo = ? WHERE id = ?', [nome, codigo, req.params.id], function (error) {
      if (error && error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Este cliente já tem um conjunto com esse código.');
      if (error) return enviarErro(res, 500, 'Não foi possível atualizar o conjunto.');
      if (!this.changes) return enviarErro(res, 404, 'Conjunto não encontrado.');
      registrarMovimentacao('✏️', 'CONJUNTO ATUALIZADO', `${codigo} | id ${req.params.id}`);
      return res.json({ mensagem: 'Conjunto atualizado com sucesso.' });
    });
  });

// Remove o equipamento por completo: mensagens do Telegram, registro, partes personalizadas e arquivos.
function buscarEquipamentoComPromessa(id) {
  return new Promise((resolve, reject) => buscarEquipamento(id, (error, equipamento) => (error ? reject(error) : resolve(equipamento))));
}

async function excluirEquipamentoCompleto(id) {
  removerDaFilaTelegram(id);
  const equipamento = await buscarEquipamentoComPromessa(id);
  if (!equipamento) return;
  await apagarMensagensTelegram(idsTelegram(equipamento));
  await executar('DELETE FROM equipamentos_cadastrados WHERE id = ?', [id]);
  await executar('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [id]);
  for (const url of [equipamento.videoUrl, ...(equipamento.partes || []).map((parte) => parte.fotoUrl)]) {
    const arquivo = arquivoDoEquipamento(url);
    if (arquivo) fs.rmSync(arquivo, { force: true });
  }
}

// Um conjunto (ETEN) reúne os equipamentos de um cliente. Excluir um conjunto que já
// tem equipamentos apaga também esses equipamentos, por isso exige confirmação (?forcar=1).
router.delete('/conjuntos/:id', async (req, res) => {
  try {
    const conjunto = await consultarUm('SELECT id, codigo FROM conjuntos_equipamentos WHERE id = ?', [req.params.id]);
    if (!conjunto) return enviarErro(res, 404, 'Conjunto não encontrado.');
    const equipamentos = await consultar('SELECT id FROM equipamentos_cadastrados WHERE conjunto_id = ?', [conjunto.id]);
    if (equipamentos.length && req.query.forcar !== '1') {
      return enviarErro(res, 409, `O conjunto ${conjunto.codigo} tem ${equipamentos.length} equipamento(s) cadastrado(s). Confirme a exclusão para apagar o conjunto e todos os equipamentos dele.`);
    }
    let removidos = 0;
    for (const { id } of equipamentos) {
      try {
        await excluirEquipamentoCompleto(id);
        removidos += 1;
      } catch (error) {
        return enviarErro(res, 502, `Não foi possível remover o equipamento ${id} do Telegram (${error.message}). ${removidos} equipamento(s) já foram excluídos e o conjunto foi mantido.`);
      }
    }
    await executar('DELETE FROM conjuntos_equipamentos WHERE id = ?', [conjunto.id]);
    registrarMovimentacao('🗑️', 'CONJUNTO EXCLUÍDO', `${conjunto.codigo} | id ${conjunto.id} | ${removidos} equipamento(s) removido(s)`);
    return res.status(204).send();
  } catch {
    return enviarErro(res, 500, 'Não foi possível excluir o conjunto.');
  }
});

function mensagemClienteDuplicado(local) {
  return local
    ? 'Já existe um cliente com esse código nesse local.'
    : 'Já existe um cliente com esse código sem local. Informe um local para repetir o código.';
}

router.post('/clientes', (req, res) => {
  const codigo = String(req.body.codigo || '').trim();
  const nome = String(req.body.nome || '').trim();
  const local = String(req.body.local || '').trim();
  if (!nome) return enviarErro(res, 400, 'Informe o nome do cliente.');
  if (!codigo) return enviarErro(res, 400, 'Informe o código do cliente.');
  db.run('INSERT INTO clientes (nome, codigo, local) VALUES (?, ?, ?)', [nome, codigo, local], function (insertError) {
    if (insertError && insertError.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, mensagemClienteDuplicado(local));
    if (insertError) return enviarErro(res, 500, 'Não foi possível cadastrar o cliente.');
    registrarMovimentacao('👤', 'CLIENTE CADASTRADO', `${nome} (${codigo})${local ? ` | local ${local}` : ''}`);
    return res.status(201).json({ id: this.lastID, nome, codigo, local });
  });
});

router.put('/clientes/:id', (req, res) => {
  const codigo = String(req.body.codigo || '').trim();
  const nome = String(req.body.nome || '').trim();
  const local = String(req.body.local || '').trim();
  if (!nome) return enviarErro(res, 400, 'Informe o nome do cliente.');
  if (!codigo) return enviarErro(res, 400, 'Informe o código do cliente.');
  db.run('UPDATE clientes SET nome = ?, codigo = ?, local = ? WHERE id = ?', [nome, codigo, local, req.params.id], function (error) {
    if (error && error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, mensagemClienteDuplicado(local));
    if (error) return enviarErro(res, 500, 'Não foi possível atualizar o cliente.');
    if (!this.changes) return enviarErro(res, 404, 'Cliente não encontrado.');
    registrarMovimentacao('✏️', 'CLIENTE ATUALIZADO', `${nome} (${codigo})${local ? ` | local ${local}` : ''} | id ${req.params.id}`);
    return res.json({ mensagem: 'Cliente atualizado com sucesso.' });
  });
});

router.delete('/clientes/:id', async (req, res) => {
  try {
    const { quantidade } = await consultarUm('SELECT COUNT(*) AS quantidade FROM equipamentos_cadastrados WHERE cliente_id = ?', [req.params.id]);
    if (quantidade) return enviarErro(res, 409, 'Não é possível excluir um cliente com equipamentos cadastrados.');
    const cliente = await consultarUm('SELECT id FROM clientes WHERE id = ?', [req.params.id]);
    if (!cliente) return enviarErro(res, 404, 'Cliente não encontrado.');
    // Os conjuntos pertencem ao cliente (que não tem equipamentos, conferido acima): saem junto.
    await executar('DELETE FROM conjuntos_equipamentos WHERE cliente_id = ?', [req.params.id]);
    await executar('DELETE FROM clientes WHERE id = ?', [req.params.id]);
    registrarMovimentacao('🗑️', 'CLIENTE EXCLUÍDO', `id ${req.params.id}`);
    return res.status(204).send();
  } catch {
    return enviarErro(res, 500, 'Não foi possível excluir o cliente.');
  }
});

function enviarErro(res, status, mensagem) {
  return res.status(status).json({ erro: mensagem });
}

// O modelo define as partes possíveis; cada equipamento pode incluir só algumas
// (por exemplo, vender apenas o sensor ou apenas a caixa). O formulário envia
// `partesIncluidas` (lista JSON de "parte_<id>"). As partes do modelo que ficarem
// fora da lista são desligadas para este equipamento: sem código e sem foto.
// Sem o campo, todas as partes do modelo valem.
function aplicarPartesIncluidas(body, files, partesModelo = []) {
  const fotosExcluidas = new Set();
  if (body.partesIncluidas === undefined) return { fotosExcluidas, ativas: partesModelo };

  let lista;
  try {
    lista = JSON.parse(body.partesIncluidas);
  } catch {
    lista = null;
  }
  if (!Array.isArray(lista)) return { erro: 'Não foi possível ler as partes selecionadas.' };

  const ativas = partesModelo.filter((parte) => lista.includes(`parte_${parte.id}`));
  for (const parte of partesModelo) {
    if (!ativas.includes(parte)) fotosExcluidas.add(`fotoParte_${parte.id}`);
  }
  if (partesModelo.length && !ativas.length) return { erro: 'Selecione ao menos uma parte do equipamento.' };

  for (const foto of fotosExcluidas) {
    if (files?.[foto]) {
      removerUploads({ [foto]: files[foto] });
      delete files[foto];
    }
  }
  return { fotosExcluidas, ativas };
}

// Valida o código (6 dígitos) de cada parte ativa e a unicidade. Devolve [status, mensagem] ou null.
async function validarCodigosDasPartes(body, ativas, equipamentoId) {
  for (const parte of ativas) {
    if (!/^\d{6}$/.test(String(body[`parteCodigo_${parte.id}`] || '').trim())) {
      return [400, `Informe o código de ${parte.nome} com exatamente 6 dígitos.`];
    }
  }
  const erro = await verificarCodigosDisponiveis(ativas.map((parte) => body[`parteCodigo_${parte.id}`]), equipamentoId);
  return erro ? [409, erro] : null;
}

function removerUploads(files) {
  for (const arquivo of Object.values(files || {}).flat()) {
    fs.rmSync(path.join(uploadDirectory, arquivo.filename), { force: true });
  }
}

// ───────────── Partes personalizadas ─────────────
// Todas as partes (caixa de comando, sensor etc.) são cadastros do usuário: podem
// ser criadas, renomeadas e excluídas. Cada uma é ligada aos modelos que a possuem
// e, em cada equipamento, tem código (6 dígitos) e foto.

function semAcento(texto) {
  return String(texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function normalizarNomeParte(valor) {
  return String(valor || '').replace(/\s+/g, ' ').trim();
}

function consultar(sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (error, linhas) => (error ? reject(error) : resolve(linhas))));
}

function consultarUm(sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, linha) => (error ? reject(error) : resolve(linha))));
}

function executar(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (error) {
      if (error) return reject(error);
      return resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function listarPartesDoModelo(modeloId) {
  return consultar(
    `SELECT p.id, p.nome FROM modelo_partes mp
     JOIN partes_personalizadas p ON p.id = mp.parte_id
     WHERE mp.modelo_id = ? ORDER BY p.ordem, p.id`,
    [modeloId]
  );
}

function carregarPartesDoEquipamento(equipamentoId) {
  return consultar(
    `SELECT ep.parte_id AS parteId, p.nome, ep.codigo, ep.foto_url AS fotoUrl
     FROM equipamento_partes ep
     JOIN partes_personalizadas p ON p.id = ep.parte_id
     WHERE ep.equipamento_id = ? ORDER BY p.ordem, p.id`,
    [equipamentoId]
  );
}

async function anexarPartes(equipamentos) {
  const linhas = await consultar(
    `SELECT ep.equipamento_id AS equipamentoId, ep.parte_id AS parteId, p.nome, ep.codigo, ep.foto_url AS fotoUrl
     FROM equipamento_partes ep
     JOIN partes_personalizadas p ON p.id = ep.parte_id
     ORDER BY p.ordem, p.id`
  );
  for (const equipamento of equipamentos) {
    equipamento.partes = linhas
      .filter((linha) => linha.equipamentoId === equipamento.id)
      .map(({ parteId, nome, codigo, fotoUrl }) => ({ parteId, nome, codigo, fotoUrl }));
  }
}

// Middleware: carrega as partes personalizadas do modelo escolhido em req.partesModelo.
async function carregarPartesDoModelo(req, res, next) {
  try {
    req.partesModelo = req.body?.modeloId ? await listarPartesDoModelo(req.body.modeloId) : [];
    return next();
  } catch {
    removerUploads(req.files);
    return enviarErro(res, 500, 'Não foi possível carregar as partes do modelo.');
  }
}

function codigosDasPartes(ativas, body) {
  return Object.fromEntries(ativas.map((parte) => [`parte_${parte.id}`, body[`parteCodigo_${parte.id}`]]));
}

// Grava as partes personalizadas do equipamento (substitui as anteriores) e devolve a lista salva.
async function salvarPartesDoEquipamento(equipamentoId, ativas, body, files, fotosExistentes = new Map()) {
  await executar('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [equipamentoId]);
  const salvas = [];
  for (const parte of ativas) {
    const arquivo = files?.[`fotoParte_${parte.id}`]?.[0];
    const remover = body[`removerFotoParte_${parte.id}`] === '1';
    const fotoUrl = arquivo ? `/uploads/${arquivo.filename}` : (remover ? null : (fotosExistentes.get(parte.id) || null));
    const codigo = String(body[`parteCodigo_${parte.id}`] || '').trim();
    await executar(
      'INSERT INTO equipamento_partes (equipamento_id, parte_id, codigo, foto_url) VALUES (?, ?, ?, ?)',
      [equipamentoId, parte.id, codigo, fotoUrl]
    );
    salvas.push({ parteId: parte.id, nome: parte.nome, codigo, fotoUrl });
  }
  return salvas;
}

// Substitui as partes personalizadas de um modelo. Sem a lista (undefined), não altera nada.
async function definirPartesDoModelo(modeloId, ids) {
  if (ids === undefined) return;
  const pedidos = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger))];
  const existentes = pedidos.length
    ? await consultar(`SELECT id FROM partes_personalizadas WHERE id IN (${pedidos.map(() => '?').join(',')})`, pedidos)
    : [];
  await executar('DELETE FROM modelo_partes WHERE modelo_id = ?', [modeloId]);
  for (const { id } of existentes) {
    await executar('INSERT INTO modelo_partes (modelo_id, parte_id) VALUES (?, ?)', [modeloId, id]);
  }
}

async function validarNomeDaParte(valor, idAtual) {
  const nome = normalizarNomeParte(valor);
  if (!nome) return { erro: [400, 'Informe o nome da parte.'] };
  if (nome.length > 60) return { erro: [400, 'O nome da parte pode ter no máximo 60 caracteres.'] };
  const existentes = await consultar('SELECT id, nome FROM partes_personalizadas');
  if (existentes.some((parte) => String(parte.id) !== String(idAtual) && semAcento(parte.nome) === semAcento(nome))) {
    return { erro: [409, 'Já existe uma parte com esse nome.'] };
  }
  return { nome };
}

router.get('/partes', async (_req, res) => {
  try {
    return res.json(await consultar(
      `SELECT p.id, p.nome,
              (SELECT COUNT(*) FROM modelo_partes mp WHERE mp.parte_id = p.id) AS modelos,
              (SELECT COUNT(*) FROM equipamento_partes ep WHERE ep.parte_id = p.id) AS equipamentos
       FROM partes_personalizadas p ORDER BY p.ordem, p.id`
    ));
  } catch {
    return enviarErro(res, 500, 'Não foi possível carregar as partes.');
  }
});

router.post('/partes', async (req, res) => {
  try {
    const validacao = await validarNomeDaParte(req.body.nome, null);
    if (validacao.erro) return enviarErro(res, ...validacao.erro);
    const resultado = await executar('INSERT INTO partes_personalizadas (nome) VALUES (?)', [validacao.nome]);
    registrarMovimentacao('🧩', 'PARTE CADASTRADA', `${validacao.nome} | id ${resultado.lastID}`);
    return res.status(201).json({ id: resultado.lastID, nome: validacao.nome });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe uma parte com esse nome.');
    return enviarErro(res, 500, 'Não foi possível cadastrar a parte.');
  }
});

router.put('/partes/:id', async (req, res) => {
  try {
    const validacao = await validarNomeDaParte(req.body.nome, req.params.id);
    if (validacao.erro) return enviarErro(res, ...validacao.erro);
    const resultado = await executar('UPDATE partes_personalizadas SET nome = ? WHERE id = ?', [validacao.nome, req.params.id]);
    if (!resultado.changes) return enviarErro(res, 404, 'Parte não encontrada.');
    registrarMovimentacao('✏️', 'PARTE ATUALIZADA', `${validacao.nome} | id ${req.params.id}`);
    return res.json({ mensagem: 'Parte atualizada com sucesso.' });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe uma parte com esse nome.');
    return enviarErro(res, 500, 'Não foi possível atualizar a parte.');
  }
});

// Excluir a parte a retira dos modelos e apaga código e foto dela nos equipamentos.
// Se houver equipamentos usando, só exclui com confirmação (?forcar=1).
router.delete('/partes/:id', async (req, res) => {
  try {
    const parte = await consultarUm('SELECT id, nome FROM partes_personalizadas WHERE id = ?', [req.params.id]);
    if (!parte) return enviarErro(res, 404, 'Parte não encontrada.');
    const usos = await consultar('SELECT foto_url AS fotoUrl FROM equipamento_partes WHERE parte_id = ?', [parte.id]);
    if (usos.length && req.query.forcar !== '1') {
      return enviarErro(res, 409, `A parte "${parte.nome}" está cadastrada em ${usos.length} equipamento(s). Confirme a exclusão para remover o código e a foto dela desses equipamentos.`);
    }
    await executar('DELETE FROM equipamento_partes WHERE parte_id = ?', [parte.id]);
    await executar('DELETE FROM modelo_partes WHERE parte_id = ?', [parte.id]);
    await executar('DELETE FROM partes_personalizadas WHERE id = ?', [parte.id]);
    for (const { fotoUrl } of usos) {
      const arquivo = arquivoDoEquipamento(fotoUrl);
      if (arquivo) fs.rmSync(arquivo, { force: true });
    }
    registrarMovimentacao('🗑️', 'PARTE EXCLUÍDA', `${parte.nome} | id ${parte.id}`);
    return res.status(204).send();
  } catch {
    return enviarErro(res, 500, 'Não foi possível excluir a parte.');
  }
});

router.get('/modelos', async (_req, res) => {
  try {
    const modelos = await consultar('SELECT id, nome FROM modelos_equipamentos ORDER BY nome');
    const vinculos = await consultar(
      `SELECT mp.modelo_id AS modeloId, p.id, p.nome FROM modelo_partes mp
       JOIN partes_personalizadas p ON p.id = mp.parte_id ORDER BY p.ordem, p.id`
    );
    for (const modelo of modelos) {
      modelo.partes = vinculos
        .filter((vinculo) => vinculo.modeloId === modelo.id)
        .map(({ id, nome }) => ({ id, nome }));
    }
    return res.json(modelos);
  } catch {
    return enviarErro(res, 500, 'Não foi possível carregar os modelos.');
  }
});

router.post('/modelos', async (req, res) => {
  const nome = String(req.body.nome || '').trim();
  if (!nome) return enviarErro(res, 400, 'Informe o nome do equipamento.');
  try {
    const resultado = await executar('INSERT INTO modelos_equipamentos (nome) VALUES (?)', [nome]);
    registrarMovimentacao('🧩', 'MODELO CADASTRADO', `${nome} | id ${resultado.lastID}`);
    try {
      await definirPartesDoModelo(resultado.lastID, req.body.partes);
    } catch {
      return enviarErro(res, 500, 'O modelo foi criado, mas não foi possível salvar as partes.');
    }
    return res.status(201).json({ id: resultado.lastID, nome });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe um modelo com esse nome.');
    return enviarErro(res, 500, 'Não foi possível cadastrar o modelo.');
  }
});

router.put('/modelos/:id', async (req, res) => {
  const nome = String(req.body.nome || '').trim();
  if (!nome) return enviarErro(res, 400, 'Informe o nome do equipamento.');
  try {
    const resultado = await executar('UPDATE modelos_equipamentos SET nome = ? WHERE id = ?', [nome, req.params.id]);
    if (!resultado.changes) return enviarErro(res, 404, 'Modelo não encontrado.');
    registrarMovimentacao('✏️', 'MODELO ATUALIZADO', `${nome} | id ${req.params.id}`);
    try {
      await definirPartesDoModelo(req.params.id, req.body.partes);
    } catch {
      return enviarErro(res, 500, 'O modelo foi atualizado, mas não foi possível salvar as partes.');
    }
    return res.json({ mensagem: 'Modelo atualizado com sucesso.' });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe um modelo com esse nome.');
    return enviarErro(res, 500, 'Não foi possível atualizar o modelo.');
  }
});

router.delete('/modelos/:id', (req, res) => {
  db.get(
    'SELECT COUNT(*) AS quantidade FROM equipamentos_cadastrados WHERE modelo_id = ?',
    [req.params.id],
    (countError, resultado) => {
      if (countError) {
        return enviarErro(res, 500, 'Não foi possível verificar o modelo.');
      }
      if (resultado.quantidade > 0) {
        return enviarErro(
          res,
          409,
          'Não é possível excluir um modelo que possui equipamentos cadastrados.'
        );
      }

      db.run(
        'DELETE FROM modelos_equipamentos WHERE id = ?',
        [req.params.id],
        function (error) {
          if (error) {
            return enviarErro(res, 500, 'Não foi possível excluir o modelo.');
          }
          if (!this.changes) {
            return enviarErro(res, 404, 'Modelo não encontrado.');
          }
          db.run('DELETE FROM modelo_partes WHERE modelo_id = ?', [req.params.id]);

          registrarMovimentacao('🗑️', 'MODELO EXCLUÍDO', `id ${req.params.id}`);
          return res.status(204).send();
        }
      );
    }
  );
});

router.post('/', upload.any(), agruparArquivos, carregarPartesDoModelo, async (req, res) => {
  const { modeloId, clienteId, conjuntoId, observacoes } = req.body;
  const nome = String(req.body.nome || '').trim().slice(0, 80);
  const falhar = (status, mensagemErro) => {
    removerUploads(req.files);
    return enviarErro(res, status, mensagemErro);
  };
  if (!modeloId || !clienteId || !conjuntoId) return falhar(400, 'Selecione o cliente, o conjunto e o modelo do equipamento.');

  try {
    const modelo = await consultarUm('SELECT id FROM modelos_equipamentos WHERE id = ?', [modeloId]);
    if (!modelo) return falhar(404, 'Modelo de equipamento não encontrado.');
    const partes = aplicarPartesIncluidas(req.body, req.files, req.partesModelo);
    if (partes.erro) return falhar(400, partes.erro);
    const conjunto = await consultarUm('SELECT id FROM conjuntos_equipamentos WHERE id = ? AND cliente_id = ?', [conjuntoId, clienteId]);
    if (!conjunto) return falhar(400, 'Conjunto não encontrado para o cliente selecionado.');
    const erroCodigo = await validarCodigosDasPartes(req.body, partes.ativas, null);
    if (erroCodigo) return falhar(...erroCodigo);

    const video = req.files?.video?.[0];
    const resultado = await executar(
      `INSERT INTO equipamentos_cadastrados (modelo_id, cliente_id, conjunto_id, nome, observacoes, video_url)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [modeloId, clienteId, conjuntoId, nome || null, observacoes || null, video ? `/uploads/${video.filename}` : null]
    );
    try {
      await salvarPartesDoEquipamento(resultado.lastID, partes.ativas, req.body, req.files);
    } catch {
      await executar('DELETE FROM equipamentos_cadastrados WHERE id = ?', [resultado.lastID]).catch(() => {});
      await executar('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [resultado.lastID]).catch(() => {});
      return falhar(500, 'Não foi possível cadastrar as partes do equipamento.');
    }
    registrarMovimentacao('🛠️', 'EQUIPAMENTO CADASTRADO', `id ${resultado.lastID}`);
    return res.status(201).json({ id: resultado.lastID });
  } catch {
    return falhar(500, 'Não foi possível cadastrar o equipamento.');
  }
});

router.get('/', async (_req, res) => {
  try {
    const equipamentos = await consultar(`SELECT ${CAMPOS_EQUIPAMENTO} ${JUNCOES_EQUIPAMENTO} ORDER BY e.id DESC`);
    await anexarPartes(equipamentos);
    return res.json(equipamentos);
  } catch {
    return enviarErro(res, 500, 'Não foi possível carregar os equipamentos.');
  }
});

router.get('/:id', (req, res) => {
  buscarEquipamento(req.params.id, (error, equipamento) => {
    if (error) return enviarErro(res, 500, 'Não foi possível carregar o equipamento.');
    if (!equipamento) return enviarErro(res, 404, 'Equipamento não encontrado.');
    return res.json(equipamento);
  });
});

router.put('/:id', upload.any(), agruparArquivos, carregarPartesDoModelo, async (req, res) => {
  const { modeloId, clienteId, conjuntoId, observacoes } = req.body;
  const nome = String(req.body.nome || '').trim().slice(0, 80);
  const falhar = (status, mensagemErro) => {
    removerUploads(req.files);
    return enviarErro(res, status, mensagemErro);
  };
  if (!modeloId || !clienteId || !conjuntoId) return falhar(400, 'Selecione o cliente, o conjunto e o modelo do equipamento.');

  let equipamento;
  let modelo;
  let cliente;
  let partes;
  let partesNovas;
  let videoUrl;
  try {
    equipamento = await buscarEquipamentoComPromessa(req.params.id);
    if (!equipamento) return falhar(404, 'Equipamento não encontrado.');
    modelo = await consultarUm('SELECT id, nome FROM modelos_equipamentos WHERE id = ?', [modeloId]);
    if (!modelo) return falhar(404, 'Modelo de equipamento não encontrado.');
    partes = aplicarPartesIncluidas(req.body, req.files, req.partesModelo);
    if (partes.erro) return falhar(400, partes.erro);
    cliente = await consultarUm(
      `SELECT g.id, g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo,
              c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal
       FROM conjuntos_equipamentos g JOIN clientes c ON c.id = g.cliente_id
       WHERE g.id = ? AND g.cliente_id = ?`,
      [conjuntoId, clienteId]
    );
    if (!cliente) return falhar(400, 'Conjunto não encontrado para o cliente selecionado.');
    const erroCodigo = await validarCodigosDasPartes(req.body, partes.ativas, req.params.id);
    if (erroCodigo) return falhar(...erroCodigo);

    const video = req.files?.video?.[0];
    videoUrl = video ? `/uploads/${video.filename}` : (req.body.removerVideo === '1' ? null : equipamento.videoUrl);
    await executar(
      `UPDATE equipamentos_cadastrados
       SET modelo_id = ?, cliente_id = ?, conjunto_id = ?, nome = ?, observacoes = ?, video_url = ?,
           telegram_status = CASE WHEN telegram_status = 'enviado' THEN 'alterado' ELSE telegram_status END
       WHERE id = ?`,
      [modeloId, clienteId, conjuntoId, nome || null, observacoes || null, videoUrl || null, req.params.id]
    );
    partesNovas = await salvarPartesDoEquipamento(
      req.params.id, partes.ativas, req.body, req.files,
      new Map((equipamento.partes || []).map((parte) => [parte.parteId, parte.fotoUrl]))
    );
  } catch {
    return falhar(500, 'Não foi possível atualizar o equipamento.');
  }

  // Remove do disco as mídias que deixaram de ser usadas.
  const urlsAtuais = new Set([videoUrl, ...partesNovas.map((parte) => parte.fotoUrl)].filter(Boolean));
  for (const url of [equipamento.videoUrl, ...(equipamento.partes || []).map((parte) => parte.fotoUrl)]) {
    if (url && !urlsAtuais.has(url)) {
      const antigo = arquivoDoEquipamento(url);
      if (antigo) fs.rmSync(antigo, { force: true });
    }
  }

  // O Telegram só é atualizado quando o botão "Telegram" é apertado.
  registrarMovimentacao('✏️', 'EQUIPAMENTO ATUALIZADO', `id ${req.params.id}`);
  return res.json({ mensagem: 'Equipamento atualizado. Use o botão Telegram para enviar as alterações.' });
});

router.delete('/:id', (req, res) => {
  removerDaFilaTelegram(req.params.id);
  buscarEquipamento(req.params.id, async (error, equipamento) => {
    if (error) return enviarErro(res, 500, 'Não foi possível carregar o equipamento.');
    if (!equipamento) return enviarErro(res, 404, 'Equipamento não encontrado.');
    try {
      await apagarMensagensTelegram(idsTelegram(equipamento));
      db.run('DELETE FROM equipamentos_cadastrados WHERE id = ?', [req.params.id], function (deleteError) {
        if (deleteError) return enviarErro(res, 500, 'Não foi possível excluir o equipamento.');
        db.run('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [req.params.id]);
        for (const url of [equipamento.videoUrl, ...(equipamento.partes || []).map((parte) => parte.fotoUrl)]) {
          const arquivo = arquivoDoEquipamento(url);
          if (arquivo) fs.rmSync(arquivo, { force: true });
        }
        registrarMovimentacao('🗑️', 'EQUIPAMENTO EXCLUÍDO', `id ${req.params.id}`);
        return res.status(204).send();
      });
    } catch (syncError) {
      return enviarErro(res, 502, `Não foi possível remover o equipamento do Telegram: ${syncError.message}`);
    }
  });
});

router.get('/telegram/status', async (_req, res) => {
  try {
    const envios = await consultar(
      `SELECT id, telegram_status AS status, telegram_erro AS erro, telegram_enviado_em AS enviadoEm
       FROM equipamentos_cadastrados WHERE telegram_status IS NOT NULL`
    );
    return res.json({ pendentes: filaTelegram.length + (envioEmAndamento ? 1 : 0), envios });
  } catch {
    return enviarErro(res, 500, 'Não foi possível consultar a fila do Telegram.');
  }
});

// Página "Fila de envio": envios em andamento/na fila (estado ao vivo) e o histórico recente.
router.get('/telegram/fila', async (_req, res) => {
  try {
    const ativos = [...(envioEmAndamento ? [envioEmAndamento] : []), ...filaTelegram].map(serializarJob);
    const historico = (await consultar(
      "SELECT * FROM telegram_envios WHERE status IN ('concluido', 'erro', 'cancelado') ORDER BY id DESC LIMIT 100"
    )).map(jobDoBanco);
    const totais = await consultarUm(
      `SELECT SUM(status = 'concluido') AS concluidos, SUM(status = 'erro') AS erros
       FROM telegram_envios`
    );
    return res.json({
      agora: new Date().toISOString(),
      resumo: {
        naFila: filaTelegram.length,
        enviando: envioEmAndamento ? 1 : 0,
        concluidos: totais?.concluidos || 0,
        erros: totais?.erros || 0
      },
      envios: [...ativos, ...historico]
    });
  } catch {
    return enviarErro(res, 500, 'Não foi possível carregar a fila de envio.');
  }
});

router.delete('/telegram/fila/:jobId', async (req, res) => {
  try {
    if (!(await cancelarJobTelegram(req.params.jobId))) {
      return enviarErro(res, 409, 'Só dá para cancelar envios que ainda estão esperando na fila.');
    }
    return res.json({ mensagem: 'Envio cancelado.' });
  } catch {
    return enviarErro(res, 500, 'Não foi possível cancelar o envio.');
  }
});

// Limpa o histórico (concluídos, com erro e cancelados); o que está na fila ou enviando fica.
router.delete('/telegram/fila', async (_req, res) => {
  try {
    await executar("DELETE FROM telegram_envios WHERE status IN ('concluido', 'erro', 'cancelado')");
    return res.json({ mensagem: 'Histórico limpo.' });
  } catch {
    return enviarErro(res, 500, 'Não foi possível limpar o histórico.');
  }
});

router.post('/acoes/telegram', async (req, res) => {
  const ids = Array.isArray(req.body.ids)
    ? [...new Set(req.body.ids.map((id) => Number(id)).filter(Number.isInteger))]
    : [];
  if (!ids.length) return enviarErro(res, 400, 'Selecione pelo menos um equipamento.');
  if (!telegramConfigurado()) return enviarErro(res, 502, 'Configure TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no arquivo .env.');
  try {
    const novos = await enfileirarTelegram(ids);
    return res.status(202).json({
      mensagem: novos
        ? `${novos} equipamento(s) na fila de envio. Pode continuar usando o sistema.`
        : 'Esses equipamentos já estão na fila de envio.',
      enfileirados: novos
    });
  } catch {
    return enviarErro(res, 500, 'Não foi possível colocar os equipamentos na fila do Telegram.');
  }
});

router.post('/:id/telegram', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return enviarErro(res, 400, 'Equipamento inválido.');
  if (!telegramConfigurado()) return enviarErro(res, 502, 'Configure TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no arquivo .env.');
  try {
    const existe = await consultarUm('SELECT id FROM equipamentos_cadastrados WHERE id = ?', [id]);
    if (!existe) return enviarErro(res, 404, 'Equipamento não encontrado.');
    const novos = await enfileirarTelegram([id]);
    return res.status(202).json({
      mensagem: novos
        ? 'Equipamento na fila de envio. Pode continuar usando o sistema.'
        : 'Este equipamento já está na fila de envio.',
      enfileirados: novos
    });
  } catch {
    return enviarErro(res, 500, 'Não foi possível colocar o equipamento na fila do Telegram.');
  }
});

module.exports = router;
