// Processamento de fotos e vídeos para o Telegram. Trabalha SEMPRE com cópias (guardadas em
// data/cache-telegram): o arquivo original nunca é alterado.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ffmpegExecutavel, execFileAsync, sondarMidia, executarFfmpegComProgresso } = require('./ffmpeg');
const { MB, megabytes } = require('./util');
const { telegramCacheDirectory: pastaCache } = require('../../config/paths');

const limiteArquivoBytes = Math.max(1, Number.parseInt(process.env.TELEGRAM_MAX_FILE_MB || '50', 10) || 50) * MB;
const alvoArquivoBytes = Math.floor(limiteArquivoBytes * 0.8); // meta de um vídeo (margem de segurança)
const comprimirLigado = process.env.TELEGRAM_COMPRESS_VIDEO !== 'false';
const presetVideo = process.env.VIDEO_PRESET || 'fast';
const PERFIL = 'v3';
const LIMITE_FOTO_BYTES = 10 * MB; // limite do Telegram para fotos
const LADO_MAXIMO_FOTO = 1600;
const BPP_MINIMO = 0.05; // "bits por pixel" desejado (qualidade boa)
const BPP_PISO = 0.02; // abaixo disso o vídeo perde detalhe demais: não comprime mais
const escalaFoto = (lado) => `scale='if(gt(iw,ih),min(${lado},iw),-2)':'if(gt(iw,ih),-2,min(${lado},ih))'`;
const MARCADOR = `.tg-${PERFIL}`; // tudo que é gerado leva "<original>.tg-v3..." no nome

const prefixoCache = (arquivo) => path.join(pastaCache, `${path.basename(arquivo)}${MARCADOR}`);

// ───────────── Validação ─────────────
function lerInicio(arquivo, quantidade = 16) {
  const descritor = fs.openSync(arquivo, 'r');
  try {
    const buffer = Buffer.alloc(quantidade);
    const lidos = fs.readSync(descritor, buffer, 0, quantidade, 0);
    return buffer.subarray(0, lidos);
  } finally {
    fs.closeSync(descritor);
  }
}

// Confere o conteúdo real do arquivo (não só a extensão). Devolve o motivo ou null se estiver ok.
function motivoDeArquivoInvalido(arquivo, tipo) {
  if (!fs.existsSync(arquivo)) return 'arquivo não encontrado';
  if (fs.statSync(arquivo).size < 12) return 'arquivo vazio ou incompleto';
  const inicio = lerInicio(arquivo);
  const ascii = (de, ate) => inicio.toString('latin1', de, ate);
  if (tipo === 'foto') {
    const ok = (inicio[0] === 0xff && inicio[1] === 0xd8 && inicio[2] === 0xff)
      || (inicio[0] === 0x89 && ascii(1, 4) === 'PNG')
      || ascii(0, 3) === 'GIF'
      || (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP');
    if (ok) return null;
    if (ascii(4, 8) === 'ftyp' && ['heic', 'heix', 'mif1', 'heif', 'hevc'].includes(ascii(8, 12))) {
      return 'é uma foto HEIC do iPhone, que não é aceita (no iPhone: Ajustes > Câmera > Formatos > "Mais compatível")';
    }
    return 'o arquivo não é uma imagem JPEG, PNG, WEBP ou GIF';
  }
  const ok = ['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip'].includes(ascii(4, 8))
    || (inicio[0] === 0x1a && inicio[1] === 0x45 && inicio[2] === 0xdf && inicio[3] === 0xa3)
    || (ascii(0, 4) === 'RIFF' && ascii(8, 11) === 'AVI');
  return ok ? null : 'o arquivo não é um vídeo MP4, MOV, WEBM, MKV ou AVI';
}

async function validarMidia(arquivo, tipo) {
  const motivo = motivoDeArquivoInvalido(arquivo, tipo);
  if (motivo) throw new Error(`Arquivo inválido: ${motivo}.`);
  if (tipo === 'video') {
    const sonda = await sondarMidia(arquivo);
    if (!sonda.temVideo || !sonda.duracaoSegundos) throw new Error('Arquivo inválido: vídeo corrompido ou incompleto.');
    return sonda;
  }
  return null;
}

// ───────────── Fotos ─────────────
// Celulares guardam a foto "deitada" e marcam no EXIF como girar. A cópia leve não leva o EXIF,
// então a rotação é aplicada nela.
function lerOrientacaoExif(arquivo) {
  try {
    const descritor = fs.openSync(arquivo, 'r');
    const buffer = Buffer.alloc(65536);
    const lidos = fs.readSync(descritor, buffer, 0, buffer.length, 0);
    fs.closeSync(descritor);
    if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return 1;
    let posicao = 2;
    while (posicao + 4 < lidos && buffer[posicao] === 0xff) {
      const marcador = buffer[posicao + 1];
      const tamanho = buffer.readUInt16BE(posicao + 2);
      if (marcador === 0xe1 && buffer.toString('ascii', posicao + 4, posicao + 8) === 'Exif') {
        const tiff = posicao + 10;
        const pequeno = buffer.toString('ascii', tiff, tiff + 2) === 'II';
        const u16 = (o) => (pequeno ? buffer.readUInt16LE(o) : buffer.readUInt16BE(o));
        const u32 = (o) => (pequeno ? buffer.readUInt32LE(o) : buffer.readUInt32BE(o));
        const ifd = tiff + u32(tiff + 4);
        const entradas = u16(ifd);
        for (let i = 0; i < entradas; i += 1) {
          const entrada = ifd + 2 + i * 12;
          if (u16(entrada) === 0x0112) return u16(entrada + 8);
        }
        return 1;
      }
      if (marcador === 0xda) break;
      posicao += 2 + tamanho;
    }
  } catch {
    // Sem EXIF legível: segue sem girar.
  }
  return 1;
}

const FILTRO_ORIENTACAO = { 2: 'hflip', 3: 'hflip,vflip', 4: 'vflip', 5: 'transpose=0', 6: 'transpose=1', 7: 'transpose=3', 8: 'transpose=2' };

// Gera a cópia leve da foto (JPEG, lado maior 1600 px, rotação corrigida) ou usa a própria
// foto se já for leve. Devolve { arquivo, tamanho, otimizada }.
async function processarFoto(original, { ladoMaximo = LADO_MAXIMO_FOTO, qualidade = 4, forcar = false } = {}) {
  const tamanhoOriginal = fs.statSync(original).size;
  const orientacao = /\.jpe?g$/i.test(original) ? lerOrientacaoExif(original) : 1;
  let escolhido = original;
  const perfilPadrao = ladoMaximo === LADO_MAXIMO_FOTO && qualidade === 4;
  if (tamanhoOriginal > 400 * 1024 || orientacao !== 1 || forcar) {
    fs.mkdirSync(pastaCache, { recursive: true });
    const emCache = `${prefixoCache(original)}${perfilPadrao ? '' : `.${ladoMaximo}-q${qualidade}`}.jpg`;
    const valido = fs.existsSync(emCache) && fs.statSync(emCache).size > 0 && fs.statSync(emCache).mtimeMs >= fs.statSync(original).mtimeMs;
    if (valido) {
      escolhido = emCache;
    } else {
      const temporario = path.join(os.tmpdir(), `lacretrack-foto-${crypto.randomUUID()}.jpg`);
      try {
        const filtro = [FILTRO_ORIENTACAO[orientacao], escalaFoto(ladoMaximo)].filter(Boolean).join(',');
        await execFileAsync(ffmpegExecutavel, ['-y', '-noautorotate', '-i', original, '-vf', filtro, '-frames:v', '1', '-q:v', String(qualidade), temporario],
          { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 * 4 });
        if (fs.statSync(temporario).size < tamanhoOriginal || orientacao !== 1 || forcar) {
          fs.copyFileSync(temporario, emCache);
          escolhido = emCache;
        }
      } catch (erro) {
        if (erro.code !== 'ENOENT') throw new Error(`Não foi possível processar a foto: ${String(erro.message).slice(0, 160)}`);
        // Sem FFmpeg instalado: envia a foto como está.
      } finally {
        fs.rmSync(temporario, { force: true });
      }
    }
  }
  const tamanho = fs.statSync(escolhido).size;
  if (tamanho > LIMITE_FOTO_BYTES) throw new Error(`A foto tem ${megabytes(tamanho)} MB e o Telegram aceita até ${megabytes(LIMITE_FOTO_BYTES)} MB (instale o FFmpeg para otimizá-la).`);
  return { arquivo: escolhido, tamanho, otimizada: escolhido !== original };
}

// ───────────── Vídeos ─────────────
function lerCacheVideo(arquivo) {
  try {
    const manifesto = `${prefixoCache(arquivo)}.json`;
    if (!fs.existsSync(manifesto)) return null;
    const dados = JSON.parse(fs.readFileSync(manifesto, 'utf8'));
    const estado = fs.statSync(arquivo);
    if (dados.perfil !== PERFIL || dados.original?.tamanho !== estado.size || dados.original?.mtimeMs !== estado.mtimeMs) return null;
    const video = { ...dados.video, arquivo: path.join(pastaCache, dados.video.nome) };
    const valido = fs.existsSync(video.arquivo) && fs.statSync(video.arquivo).size === video.tamanho;
    return valido ? { video, plano: dados.plano, tentativas: dados.tentativas } : null;
  } catch {
    return null;
  }
}

// Monta a "escada" de compressão: o 1º degrau usa a maior resolução que cabe no tamanho-alvo com
// qualidade aceitável (bits por pixel); se o resultado ainda ficar grande, os degraus seguintes
// comprimem de novo (sempre a partir do ORIGINAL, que perde menos detalhe que recomprimir uma
// cópia), um pouco mais forte a cada vez, reduzindo a resolução só quando necessário.
// Se nem o último degrau mantém a qualidade mínima, o vídeo é longo demais para um arquivo só.
function planejarCompressao(sonda, alvoBytes = alvoArquivoBytes) {
  const duracao = sonda.duracaoSegundos || 0;
  const audioBps = sonda.temAudio ? 48000 : 0;
  const fps = Math.min(sonda.fps || 30, 30);
  const largo = sonda.largura || 1280;
  const alto = sonda.altura || 720;
  const longo = Math.max(largo, alto);
  const lados = [...new Set([Math.min(longo, 1920), 1280, 960, 720, 640])].filter((lado) => lado <= longo).sort((a, b) => b - a);
  if (!lados.length) lados.push(longo);
  const niveis = lados.map((lado) => {
    const escala = Math.min(1, lado / longo);
    return { lado, largura: Math.round((largo * escala) / 2) * 2, altura: Math.round((alto * escala) / 2) * 2 };
  });
  const orcamento = Math.max(100000, (alvoBytes * 8 * 0.95) / duracao - audioBps);
  const bppDe = (nivel, bitrate) => bitrate / (nivel.largura * nivel.altura * fps);
  let inicio = niveis.findIndex((nivel) => bppDe(nivel, orcamento) >= BPP_MINIMO);
  if (inicio < 0) inicio = niveis.length - 1;
  const proximo = niveis[Math.min(inicio + 1, niveis.length - 1)];
  const ultimo = niveis[niveis.length - 1];
  const degraus = [
    { ...niveis[inicio], bitrate: orcamento },
    { ...niveis[inicio], bitrate: orcamento * 0.85 },
    { ...proximo, bitrate: orcamento * 0.7 },
    { ...ultimo, bitrate: orcamento * 0.55 }
  ].map((degrau) => ({ ...degrau, bitrate: Math.round(degrau.bitrate), bpp: bppDe(degrau, degrau.bitrate) }))
    .filter((degrau) => degrau.bpp >= BPP_PISO);
  const maximoMinutos = Math.floor(((alvoBytes * 8 * 0.95) / (BPP_PISO * ultimo.largura * ultimo.altura * fps + audioBps)) / 60);
  return { degraus, audioBps, longo, maximoMinutos, viavel: degraus.length > 0 };
}

// Prepara o vídeo para o Telegram, SEMPRE em um único arquivo. Devolve
// { video: {arquivo, tamanho, duracaoSegundos}, processado, reaproveitado, sonda, plano, tentativas }.
// O original nunca é alterado: se já é leve e compatível, é usado como está.
async function processarVideo(original, { aoProgresso, aoLog, aoTentativa, sinal, alvoBytes, forcar = false } = {}) {
  // `alvoBytes` menor que o padrão = o Telegram recusou por tamanho: comprime de novo, menor.
  const alvo = alvoBytes ? Math.min(alvoBytes, alvoArquivoBytes) : alvoArquivoBytes;
  const sonda = await validarMidia(original, 'video');
  const tamanhoOriginal = fs.statSync(original).size;
  const compativel = path.extname(original).toLowerCase() === '.mp4' && sonda.codecVideo === 'h264';
  const comoEsta = async (motivo) => {
    if (motivo) aoLog?.(motivo);
    return {
      video: { arquivo: original, tamanho: tamanhoOriginal, duracaoSegundos: sonda.duracaoSegundos },
      processado: false, reaproveitado: false, sonda, tentativas: 0
    };
  };

  if (!comprimirLigado) {
    if (tamanhoOriginal > limiteArquivoBytes) {
      throw new Error(`O vídeo tem ${megabytes(tamanhoOriginal)} MB e a compressão está desligada (TELEGRAM_COMPRESS_VIDEO=false). Ative a compressão ou use um vídeo menor.`);
    }
    return comoEsta();
  }
  if (!forcar && tamanhoOriginal <= alvo && compativel) return comoEsta(`Vídeo de ${megabytes(tamanhoOriginal)} MB já é leve e compatível: enviado sem recompressão.`);

  const guardado = forcar ? null : lerCacheVideo(original);
  if (guardado && guardado.video.tamanho <= alvo) {
    aoLog?.('Usando o vídeo já processado de um envio anterior.');
    return { video: guardado.video, processado: true, reaproveitado: true, sonda, plano: guardado.plano, tentativas: guardado.tentativas || 0 };
  }

  const plano = planejarCompressao(sonda, alvo);
  if (!plano.viavel) {
    throw new Error(`O vídeo tem ${Math.round(sonda.duracaoSegundos / 60)} min e não cabe em um arquivo do Telegram (${megabytes(limiteArquivoBytes)} MB) sem perder detalhe demais. O máximo é cerca de ${plano.maximoMinutos} min. Alternativa: grave o teste em vídeos mais curtos.`);
  }
  fs.mkdirSync(pastaCache, { recursive: true });
  const primeiro = plano.degraus[0];
  aoLog?.(`Vídeo de ${megabytes(tamanhoOriginal)} MB (${sonda.largura}x${sonda.altura}, ${Math.round(sonda.duracaoSegundos)} s): meta de ${megabytes(alvo)} MB, começando em ${primeiro.largura}x${primeiro.altura} a ~${Math.round(primeiro.bitrate / 1000)} kbps.`);
  const temporario = path.join(os.tmpdir(), `lacretrack-video-${crypto.randomUUID()}.mp4`);
  try {
    let tamanhoFinal = 0;
    for (const [indice, degrau] of plano.degraus.entries()) {
      aoTentativa?.({ tentativa: indice + 1, total: plano.degraus.length, bitrate: degrau.bitrate, largura: degrau.largura, altura: degrau.altura });
      const filtros = degrau.lado < plano.longo
        ? ['-vf', `scale='if(gt(iw,ih),${degrau.lado},-2)':'if(gt(iw,ih),-2,${degrau.lado})'`]
        : [];
      await executarFfmpegComProgresso([
        '-y', '-i', original, ...filtros,
        '-c:v', 'libx264', '-preset', presetVideo, '-crf', '23',
        '-maxrate', String(degrau.bitrate), '-bufsize', String(degrau.bitrate * 2),
        '-g', '150', '-pix_fmt', 'yuv420p',
        ...(sonda.temAudio ? ['-c:a', 'aac', '-b:a', String(plano.audioBps), '-ac', '1'] : ['-an']),
        '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', temporario
      ], sonda.duracaoSegundos, (progresso) => aoProgresso?.({ ...progresso, tentativa: indice + 1, total: plano.degraus.length }), sinal);
      tamanhoFinal = fs.statSync(temporario).size;
      const coube = tamanhoFinal <= alvo;
      const maisUma = indice < plano.degraus.length - 1;
      aoLog?.(coube
        ? `Tentativa ${indice + 1}: ${megabytes(tamanhoFinal)} MB (${degrau.largura}x${degrau.altura}). Cabe em um arquivo só.`
        : `Tentativa ${indice + 1}: ${megabytes(tamanhoFinal)} MB (${degrau.largura}x${degrau.altura}), acima da meta de ${megabytes(alvo)} MB${maisUma ? '; comprimindo de novo, mais forte.' : '.'}`,
      coube ? 'info' : 'aviso');
      if (coube) {
        const nome = `${path.basename(original)}${MARCADOR}.mp4`;
        const destino = path.join(pastaCache, nome);
        fs.copyFileSync(temporario, destino);
        const video = { nome, arquivo: destino, tamanho: tamanhoFinal, duracaoSegundos: sonda.duracaoSegundos };
        const estado = fs.statSync(original);
        const resumoPlano = { largura: degrau.largura, altura: degrau.altura, bitrate: degrau.bitrate };
        const { arquivo: _caminho, ...gravar } = video;
        fs.writeFileSync(`${prefixoCache(original)}.json`, JSON.stringify({
          perfil: PERFIL, original: { tamanho: estado.size, mtimeMs: estado.mtimeMs }, plano: resumoPlano, tentativas: indice + 1, video: gravar
        }));
        return { video, processado: true, reaproveitado: false, sonda, plano: resumoPlano, tentativas: indice + 1 };
      }
    }
    throw new Error(`Mesmo com a compressão máxima o vídeo ficou com ${megabytes(tamanhoFinal)} MB, acima do limite do Telegram. Alternativa: grave o teste em um vídeo mais curto.`);
  } catch (erro) {
    if (erro.code === 'ENOENT') throw new Error('FFmpeg não está instalado. Instale o FFmpeg para enviar vídeos grandes automaticamente.');
    throw erro;
  } finally {
    fs.rmSync(temporario, { force: true });
  }
}

// Apaga as cópias geradas para um original (força um novo processamento).
function esquecerCache(arquivo) {
  try {
    const inicio = `${path.basename(arquivo)}${MARCADOR}`;
    for (const nome of fs.readdirSync(pastaCache)) {
      if (nome.startsWith(inicio)) fs.rmSync(path.join(pastaCache, nome), { force: true });
    }
  } catch {
    // Sem cache: nada a apagar.
  }
}

// Remove cópias geradas para originais que não existem mais, ou mais antigas que a retenção
// configurada (RETENCAO_DIAS) e que não estão em uso por nenhum trabalho em andamento.
function limparCache({ pastaUploads, retencaoDias, emUso = new Set() }) {
  let removidos = 0;
  try {
    const limite = Date.now() - retencaoDias * 24 * 3600 * 1000;
    for (const nome of fs.readdirSync(pastaCache)) {
      const original = nome.split('.tg')[0];
      const caminho = path.join(pastaCache, nome);
      const semOriginal = !fs.existsSync(path.join(pastaUploads, original));
      const velho = retencaoDias > 0 && fs.statSync(caminho).mtimeMs < limite;
      if ((semOriginal || velho) && !emUso.has(original)) {
        fs.rmSync(caminho, { force: true });
        removidos += 1;
      }
    }
  } catch {
    // Sem cache ainda.
  }
  return removidos;
}

module.exports = {
  limiteArquivoBytes, alvoArquivoBytes, pastaCache,
  motivoDeArquivoInvalido, validarMidia, processarFoto, processarVideo, planejarCompressao, limparCache, esquecerCache
};
