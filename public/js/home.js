// Carrega a visão geral e reutiliza as ações da API de equipamentos.
const lista = document.querySelector('#equipamentos-list');
const status = document.querySelector('#status');
const buscaInput = document.querySelector('#busca-input');
const total = document.querySelector('#total-equipamentos');
let equipamentos = [];

function renderizar() {
  const termo = buscaInput.value.trim().toLowerCase();
  const filtrados = equipamentos.filter((equipamento) =>
    `${equipamento.modelo} ${equipamento.caixaComando || ''} ${equipamento.parteMecanica || ''}`
      .toLowerCase().includes(termo)
  );
  status.textContent = `${filtrados.length} de ${equipamentos.length} equipamento(s)`;
  lista.innerHTML = '';
  if (!filtrados.length) {
    lista.innerHTML = '<div class="empty-state">Nenhum equipamento encontrado.</div>';
    return;
  }
  filtrados.forEach((equipamento) => {
    const item = document.createElement('article');
    item.className = 'equipment-item';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    const codigos = [
      equipamento.caixaComando ? `Caixa: ${equipamento.caixaComando}` : '',
      equipamento.parteMecanica ? `Mecânica: ${equipamento.parteMecanica}` : ''
    ].filter(Boolean).join(' · ');
    const info = document.createElement('div');
    info.className = 'equipment-info';
    const cliente = equipamento.clienteNome
      ? `Cliente: ${equipamento.clienteNome} (${equipamento.clienteCodigo})${equipamento.clienteLocal ? ` · ${equipamento.clienteLocal}` : ''}`
      : 'Sem cliente';
    const conjunto = equipamento.conjuntoCodigo
      ? `Conjunto: ${equipamento.conjuntoNome ? `${equipamento.conjuntoNome} ` : ''}(${equipamento.conjuntoCodigo})`
      : 'Sem conjunto';
    info.innerHTML = `<strong>${equipamento.modelo}</strong><span>${cliente}</span><span>${conjunto}</span><span>${codigos || 'Sem códigos de partes'}</span>`;
    const midia = document.createElement('div');
    midia.className = 'item-media equipment-media';
    const midias = [];
    [
      ['fotoCaixaUrl', 'Foto caixa'],
      ['fotoMecanicaUrl', 'Foto mecânica'],
      ['fotoPainelUrl', 'Foto painel'],
      ['fotoCaixaSensorUrl', 'Foto caixa MCC'],
      ['fotoSensorUrl', 'Foto sensor'],
      ['videoUrl', 'Vídeo']
    ].forEach(([campo, nome]) => {
      if (!equipamento[campo]) return;
      midias.push({ url: equipamento[campo], nome });
      const link = document.createElement('a');
      link.href = equipamento[campo];
      link.textContent = nome;
      link.className = 'media-button';
      link.onclick = (event) => {
        event.preventDefault();
        abrirMediaModal(equipamento[campo], nome);
      };
      midia.appendChild(link);
    });
    item.append(info);
    item.onclick = () => abrirInfoModal({
      titulo: equipamento.modelo,
      campos: [
        ['Cliente', cliente],
        ['Conjunto', conjunto],
        ['Códigos', codigos || 'Sem códigos de partes']
      ],
      midias,
      acoes: [
        { nome: 'Editar', classe: 'secondary', aoClicar: () => { window.location.href = `/equipamentos.html?editar=${equipamento.id}`; } },
        { nome: 'Excluir', classe: 'danger', aoClicar: () => { fecharInfoModal(); excluirEquipamento(equipamento); } },
        { nome: 'Telegram', classe: 'telegram-button', aoClicar: (event) => enviarTelegram(equipamento.id, event.currentTarget) }
      ]
    });
    lista.appendChild(item);
  });
}

async function excluirEquipamento(equipamento) {
  if (!window.confirm(`Excluir ${equipamento.modelo}? O envio correspondente também será removido do Telegram.`)) return;
  try {
    const resposta = await fetch(`/api/equipamentos/${equipamento.id}`, { method: 'DELETE' });
    const dados = resposta.status === 204 ? {} : await resposta.json();
    if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível excluir o equipamento.');
    equipamentos = equipamentos.filter((item) => item.id !== equipamento.id);
    total.textContent = equipamentos.length;
    renderizar();
  } catch (error) {
    status.textContent = error.message;
  }
}

async function enviarTelegram(id, botao) {
  botao.disabled = true;
  botao.textContent = 'Enviando...';
  try {
    const resposta = await fetch(`/api/equipamentos/${id}/telegram`, { method: 'POST' });
    const dados = await resposta.json();
    if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível enviar para o Telegram.');
    status.textContent = dados.mensagem;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    botao.disabled = false;
    botao.textContent = 'Telegram';
  }
}

fetch('/api/equipamentos')
  .then((resposta) => resposta.json())
  .then((dados) => {
    equipamentos = dados;
    total.textContent = dados.length;
    renderizar();
  })
  .catch(() => {
    status.textContent = 'Não foi possível carregar os equipamentos.';
  });

buscaInput.oninput = renderizar;
