// Registro local de eventos e erros do processamento/envio (data/logs/envios.log).
// Segredos (token do bot) nunca são gravados, e nada disso vai para o Telegram.
const fs = require('node:fs');
const path = require('node:path');
const { logsDirectory: pastaLogs } = require('../../config/paths');

const arquivoLog = path.join(pastaLogs, 'envios.log');
const TAMANHO_MAXIMO = 5 * 1024 * 1024;

function limpar(texto) {
  let resultado = String(texto ?? '');
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (token) resultado = resultado.split(token).join('***');
  return resultado.replace(/bot\d{6,}:[\w-]{20,}/g, 'bot***');
}

function registrar(nivel, mensagem, detalhes) {
  try {
    fs.mkdirSync(pastaLogs, { recursive: true });
    if (fs.existsSync(arquivoLog) && fs.statSync(arquivoLog).size > TAMANHO_MAXIMO) {
      fs.renameSync(arquivoLog, path.join(pastaLogs, 'envios.1.log'));
    }
    const linha = JSON.stringify({ t: new Date().toISOString(), nivel, mensagem: limpar(mensagem), detalhes: detalhes ? limpar(JSON.stringify(detalhes)) : undefined });
    fs.appendFileSync(arquivoLog, `${linha}\n`);
  } catch {
    // O registro nunca pode derrubar o envio.
  }
}

module.exports = {
  limpar,
  info: (mensagem, detalhes) => registrar('info', mensagem, detalhes),
  aviso: (mensagem, detalhes) => registrar('aviso', mensagem, detalhes),
  erro: (mensagem, detalhes) => {
    registrar('erro', mensagem, detalhes);
    console.error(`[Envios] ${limpar(mensagem)}`);
  }
};
