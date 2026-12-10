// Divisão de arquivos em blocos independentes, com verificação e reconstrução.
// Cada bloco tem índice e tamanho exato: uma transferência interrompida repete só os blocos que
// faltam ou chegaram incompletos, e o arquivo final só é liberado depois de montado e validado.
// Os bytes originais são preservados (a montagem só concatena os blocos na ordem).
const fs = require('node:fs');
const path = require('node:path');
const { MB } = require('./util');

const TAMANHO_BLOCO_PADRAO = Math.max(1, Number.parseInt(process.env.BLOCO_MB || '4', 10) || 4) * MB;
const TAMANHO_BLOCO_MINIMO = 256 * 1024;
const TAMANHO_BLOCO_MAXIMO = 16 * MB;

const limitarTamanhoBloco = (valor) => Math.min(TAMANHO_BLOCO_MAXIMO, Math.max(TAMANHO_BLOCO_MINIMO, Number(valor) || TAMANHO_BLOCO_PADRAO));
const quantidadeDeBlocos = (tamanho, tamanhoBloco) => Math.max(1, Math.ceil(tamanho / tamanhoBloco));
const tamanhoEsperadoDoBloco = (indice, tamanho, tamanhoBloco) => Math.min(tamanhoBloco, tamanho - indice * tamanhoBloco);
const nomeDoBloco = (indice) => `bloco-${String(indice).padStart(6, '0')}.part`;

// Divide `origem` em blocos dentro de `pasta`.
async function dividirArquivo(origem, pasta, tamanhoBloco = TAMANHO_BLOCO_PADRAO) {
  fs.mkdirSync(pasta, { recursive: true });
  const tamanho = fs.statSync(origem).size;
  const blocos = [];
  const arquivo = await fs.promises.open(origem, 'r');
  try {
    const buffer = Buffer.alloc(tamanhoBloco);
    for (let indice = 0; indice * tamanhoBloco < tamanho || (indice === 0 && tamanho === 0); indice += 1) {
      const { bytesRead } = await arquivo.read(buffer, 0, tamanhoBloco, indice * tamanhoBloco);
      const caminho = path.join(pasta, nomeDoBloco(indice));
      await fs.promises.writeFile(caminho, buffer.subarray(0, bytesRead));
      blocos.push({ indice, caminho, tamanho: bytesRead });
      if (bytesRead < tamanhoBloco) break;
    }
  } finally {
    await arquivo.close();
  }
  return { tamanho, blocos };
}

// Um bloco só vale se existe e tem exatamente o tamanho esperado.
function verificarBloco(caminho, { tamanho }) {
  if (!fs.existsSync(caminho)) return { ok: false, motivo: 'bloco ausente' };
  const atual = fs.statSync(caminho).size;
  return atual === tamanho ? { ok: true } : { ok: false, motivo: `tamanho ${atual} em vez de ${tamanho}` };
}

// Junta os blocos na ordem. Se algum estiver ausente ou incompleto, nada é liberado e o erro
// informa quais blocos precisam ser refeitos.
async function reconstruirArquivo(blocos, destino) {
  const ordenados = [...blocos].sort((a, b) => a.indice - b.indice);
  const invalidos = ordenados
    .map((bloco) => ({ indice: bloco.indice, ...verificarBloco(bloco.caminho, bloco) }))
    .filter((resultado) => !resultado.ok);
  if (invalidos.length) {
    const erro = new Error(`Blocos inválidos: ${invalidos.map((item) => `${item.indice} (${item.motivo})`).join(', ')}`);
    erro.invalidos = invalidos;
    throw erro;
  }
  const temporario = `${destino}.montando`;
  const saida = fs.createWriteStream(temporario);
  let total = 0;
  try {
    for (const bloco of ordenados) {
      const conteudo = await fs.promises.readFile(bloco.caminho);
      total += conteudo.length;
      if (!saida.write(conteudo)) await new Promise((liberado) => saida.once('drain', liberado));
    }
    await new Promise((resolve, reject) => {
      saida.on('error', reject);
      saida.end(resolve);
    });
    fs.renameSync(temporario, destino);
    return { tamanho: total };
  } catch (erro) {
    saida.destroy();
    fs.rmSync(temporario, { force: true });
    throw erro;
  }
}

module.exports = {
  TAMANHO_BLOCO_PADRAO, limitarTamanhoBloco, quantidadeDeBlocos, tamanhoEsperadoDoBloco, nomeDoBloco,
  dividirArquivo, verificarBloco, reconstruirArquivo
};
