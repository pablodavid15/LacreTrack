// Texto das mensagens enviadas ao grupo do Telegram (só informação útil: nunca erros técnicos).
function legendaDoEquipamento(equipamento, { avisos = [] } = {}) {
  const comCodigo = (equipamento.partes || []).filter((parte) => parte.codigo);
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
    comCodigo.length ? ['🔢 Códigos', ...comCodigo.map((parte) => `• ${parte.nome}: ${parte.codigo}`)] : [],
    avisos.length ? ['⚠️ Observação', ...avisos] : []
  ];
  return blocos.map((linhas) => linhas.filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
}

const limitar = (texto, maximo) => (texto.length > maximo ? `${texto.slice(0, maximo - 3)}...` : texto);

function legendaDoVideo(equipamento) {
  return limitar(`🎬 #${equipamento.id} ${equipamento.nome || equipamento.modelo} · vídeo do teste`, 1024);
}

module.exports = { legendaDoEquipamento, legendaDoVideo, limitar };
