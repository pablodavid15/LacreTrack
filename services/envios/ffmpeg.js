// Execução do FFmpeg e leitura das características de um arquivo de mídia.
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { formatarTempo } = require('./util');

const execFileAsync = promisify(execFile);
const ffmpegExecutavel = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

function converterDuracao(texto) {
  const partes = texto.match(/(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return partes ? Number(partes[1]) * 3600 + Number(partes[2]) * 60 + Number(partes[3]) : 0;
}

// Lê duração, resolução, fps e codecs a partir da saída do `ffmpeg -i` (não exige ffprobe).
async function sondarMidia(arquivo) {
  let saida = '';
  try {
    const { stdout, stderr } = await execFileAsync(ffmpegExecutavel, ['-hide_banner', '-i', arquivo], { windowsHide: true, maxBuffer: 1024 * 1024 * 4 });
    saida = `${stderr || ''}\n${stdout || ''}`;
  } catch (erro) {
    if (erro.code === 'ENOENT') throw erro;
    saida = `${erro.stderr || ''}\n${erro.stdout || ''}`; // o ffmpeg -i sempre "falha" por não ter saída
  }
  const duracao = saida.match(/Duration:\s*([\d:.]+)/);
  const linhaVideo = saida.split('\n').find((linha) => /Stream #\d+:\d+.*Video:/.test(linha)) || '';
  const linhaAudio = saida.split('\n').find((linha) => /Stream #\d+:\d+.*Audio:/.test(linha)) || '';
  const dimensoes = linhaVideo.match(/,\s*(\d{2,5})x(\d{2,5})/);
  const fps = linhaVideo.match(/(\d+(?:\.\d+)?)\s*fps/);
  const rotacao = Math.abs(Number((saida.match(/rotation of (-?\d+(?:\.\d+)?) degrees/) || saida.match(/rotate\s*:\s*(-?\d+)/) || [])[1] || 0));
  let largura = dimensoes ? Number(dimensoes[1]) : 0;
  let altura = dimensoes ? Number(dimensoes[2]) : 0;
  if (rotacao === 90 || rotacao === 270) [largura, altura] = [altura, largura];
  return {
    duracaoSegundos: duracao ? converterDuracao(duracao[1]) : 0,
    largura,
    altura,
    fps: fps ? Number(fps[1]) : 30,
    codecVideo: (linhaVideo.match(/Video:\s*([\w]+)/) || [])[1] || null,
    codecAudio: (linhaAudio.match(/Audio:\s*([\w]+)/) || [])[1] || null,
    formato: (saida.match(/Input #0,\s*([^,]+),/) || [])[1] || null,
    temVideo: Boolean(linhaVideo),
    temAudio: Boolean(linhaAudio)
  };
}

// Roda o FFmpeg lendo o progresso (-progress pipe:1) para informar porcentagem e tempo restante.
function executarFfmpegComProgresso(argumentos, duracaoSegundos, aoProgresso, sinal) {
  return new Promise((resolve, reject) => {
    const inicio = Date.now();
    const processo = spawn(ffmpegExecutavel, argumentos, { windowsHide: true, signal: sinal });
    let progresso = '';
    let erros = '';
    let ultimo = -1;
    processo.stdout.on('data', (dados) => {
      progresso += dados.toString();
      if (progresso.length > 8000) progresso = progresso.slice(-4000);
      const tempos = progresso.match(/out_time_ms=(\d+)/g);
      const tempo = tempos ? Number(tempos[tempos.length - 1].split('=')[1]) / 1000000 : 0;
      if (!duracaoSegundos || tempo <= 0) return;
      const percentual = Math.min(100, Math.floor((tempo / duracaoSegundos) * 100));
      if (percentual === ultimo) return;
      ultimo = percentual;
      const decorrido = (Date.now() - inicio) / 1000;
      const restanteS = percentual ? (decorrido * (100 - percentual)) / percentual : null;
      process.stdout.write(`\r[Envios] Compressão: ${percentual}% | restante ~${formatarTempo(restanteS || 0)}   `);
      aoProgresso?.({ percentual, restanteS });
    });
    processo.stderr.on('data', (dados) => {
      erros += dados.toString();
      if (erros.length > 4000) erros = erros.slice(-2000);
    });
    processo.on('error', reject);
    processo.on('close', (codigo) => {
      process.stdout.write('\n');
      if (codigo) return reject(new Error(`FFmpeg encerrou com código ${codigo}: ${erros.slice(-600)}`));
      return resolve();
    });
  });
}

module.exports = { ffmpegExecutavel, execFileAsync, sondarMidia, executarFfmpegComProgresso };
