// Utilitários compartilhados pelos módulos de envio.
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const agora = () => new Date().toISOString();
const MB = 1024 * 1024;
const megabytes = (bytes) => (Number(bytes || 0) / MB).toFixed(1).replace('.', ',');

function formatarTempo(segundos) {
  const total = Math.max(0, Math.round(segundos));
  const horas = Math.floor(total / 3600);
  const minutos = Math.floor((total % 3600) / 60);
  const resto = total % 60;
  const dois = (n) => String(n).padStart(2, '0');
  return horas ? `${horas}:${dois(minutos)}:${dois(resto)}` : `${dois(minutos)}:${dois(resto)}`;
}

module.exports = { esperar, agora, MB, megabytes, formatarTempo };
