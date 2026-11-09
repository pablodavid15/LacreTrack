// Lista administrativa: filtros, seleção em lote, edição, exclusão e Telegram.
const lista = document.querySelector('#equipamentos-list');
const status = document.querySelector('#status');
const mensagem = document.querySelector('#mensagem');
const buscaInput = document.querySelector('#busca-input');
const clienteFiltro = document.querySelector('#cliente-filtro');
const conjuntoFiltro = document.querySelector('#conjunto-filtro');
const selecionarTodos = document.querySelector('#selecionar-todos');
const selecionadosStatus = document.querySelector('#selecionados-status');
const enviarSelecionados = document.querySelector('#enviar-selecionados');
const acoesSelecionados = document.querySelector('#acoes-selecionados');
const acoesMenu = document.querySelector('#acoes-menu');
const excluirSelecionados = document.querySelector('#excluir-selecionados');
const clientesArvore = document.querySelector('#clientes-arvore');
const limparArvore = document.querySelector('#limpar-arvore');
let equipamentos = [];
const selecionados = new Set();

function mostrarMensagem(texto, tipo = 'success') {
  mensagem.textContent = texto;
  mensagem.className = `message ${tipo}`;
}

async function requisicao(url, opcoes) {
  const resposta = await fetch(url, opcoes);
  const dados = resposta.status === 204 ? {} : await resposta.json();
  if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível concluir a operação.');
  return dados;
}

function escaparHtml(texto) {
  return String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function equipamentosFiltrados() {
  const termo = buscaInput.value.trim().toLowerCase();
  return equipamentos.filter((equipamento) => {
    const texto = `${equipamento.modelo} ${equipamento.caixaComando || ''} ${equipamento.parteMecanica || ''} ${equipamento.clienteNome || ''} ${equipamento.clienteLocal || ''} ${equipamento.conjuntoCodigo || ''} ${(equipamento.partes || []).map((parte) => `${parte.nome} ${parte.codigo}`).join(' ')}`.toLowerCase();
    return texto.includes(termo)
      && (!clienteFiltro.value || String(equipamento.clienteId) === clienteFiltro.value)
      && (!conjuntoFiltro.value || String(equipamento.conjuntoId) === conjuntoFiltro.value);
  });
}

function atualizarSelecao() {
  const visiveis = equipamentosFiltrados();
  const quantidade = selecionados.size;
  selecionadosStatus.textContent = `${quantidade} selecionado(s)`;
  enviarSelecionados.disabled = !quantidade;
  acoesSelecionados.disabled = !quantidade;
  selecionarTodos.checked = Boolean(visiveis.length && visiveis.every((equipamento) => selecionados.has(equipamento.id)));
  selecionarTodos.indeterminate = Boolean(visiveis.some((equipamento) => selecionados.has(equipamento.id)) && !selecionarTodos.checked);
}

function carregarFiltros() {
  const clientes = new Map();
  equipamentos.forEach((equipamento) => {
    if (equipamento.clienteId && equipamento.clienteNome) clientes.set(equipamento.clienteId, equipamento);
  });
  clienteFiltro.innerHTML = '<option value="">Todos os clientes</option>';
  [...clientes.values()].sort((a, b) => a.clienteNome.localeCompare(b.clienteNome)).forEach((equipamento) => {
    clienteFiltro.add(new Option(`${equipamento.clienteNome} (${equipamento.clienteCodigo})${equipamento.clienteLocal ? ` · ${equipamento.clienteLocal}` : ''}`, equipamento.clienteId));
  });
  carregarFiltroConjuntos();
  renderizarArvore();
}

function renderizarArvore() {
  const grupos = new Map();
  equipamentos.forEach((equipamento) => {
    if (!equipamento.clienteId) return;
    if (!grupos.has(equipamento.clienteId)) {
      grupos.set(equipamento.clienteId, {
        nome: equipamento.clienteNome,
        codigo: equipamento.clienteCodigo,
        local: equipamento.clienteLocal,
        conjuntos: new Map()
      });
    }
    if (equipamento.conjuntoId) {
      grupos.get(equipamento.clienteId).conjuntos.set(equipamento.conjuntoId, {
        nome: equipamento.conjuntoNome,
        codigo: equipamento.conjuntoCodigo
      });
    }
  });
  clientesArvore.innerHTML = '';
  [...grupos.entries()].sort((a, b) => a[1].nome.localeCompare(b[1].nome)).forEach(([clienteId, cliente]) => {
    const grupo = document.createElement('div');
    grupo.className = 'client-tree-group';
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'client-tree-client';
    botao.innerHTML = `<span>▸ ${cliente.nome}</span><small>${cliente.codigo}${cliente.local ? ` · ${cliente.local}` : ''}</small>`;
    const conjuntos = document.createElement('div');
    conjuntos.className = 'client-tree-children hidden';
    botao.onclick = () => {
      conjuntos.classList.toggle('hidden');
      botao.querySelector('span').textContent = `${conjuntos.classList.contains('hidden') ? '▸' : '▾'} ${cliente.nome}`;
      clienteFiltro.value = String(clienteId);
      carregarFiltroConjuntos();
      renderizar();
    };
    [...cliente.conjuntos.entries()].sort((a, b) => a[1].codigo.localeCompare(b[1].codigo)).forEach(([conjuntoId, conjunto]) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'client-tree-conjunto';
      item.textContent = `${conjunto.codigo}${conjunto.nome ? ` · ${conjunto.nome}` : ''}`;
      item.onclick = () => {
        clienteFiltro.value = String(clienteId);
        carregarFiltroConjuntos();
        conjuntoFiltro.value = String(conjuntoId);
        renderizar();
      };
      conjuntos.appendChild(item);
    });
    grupo.append(botao, conjuntos);
    clientesArvore.appendChild(grupo);
  });
}

function carregarFiltroConjuntos() {
  const clienteId = clienteFiltro.value;
  const conjuntos = new Map();
  equipamentos
    .filter((equipamento) => !clienteId || String(equipamento.clienteId) === clienteId)
    .forEach((equipamento) => {
      if (equipamento.conjuntoId && equipamento.conjuntoCodigo) conjuntos.set(equipamento.conjuntoId, equipamento);
    });
  conjuntoFiltro.innerHTML = '<option value="">Todos os conjuntos</option>';
  [...conjuntos.values()].sort((a, b) => a.conjuntoCodigo.localeCompare(b.conjuntoCodigo)).forEach((equipamento) => {
    conjuntoFiltro.add(new Option(`${equipamento.conjuntoCodigo}${equipamento.conjuntoNome ? ` - ${equipamento.conjuntoNome}` : ''}`, equipamento.conjuntoId));
  });
  conjuntoFiltro.disabled = !clienteId || !conjuntos.size;
}

function renderizar() {
  const filtrados = equipamentosFiltrados();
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
    const selecao = document.createElement('input');
    selecao.type = 'checkbox';
    selecao.className = 'equipment-selection';
    selecao.checked = selecionados.has(equipamento.id);
    selecao.setAttribute('aria-label', `Selecionar ${equipamento.modelo}`);
    selecao.onchange = () => {
      if (selecao.checked) selecionados.add(equipamento.id);
      else selecionados.delete(equipamento.id);
      atualizarSelecao();
    };
    const info = document.createElement('div');
    info.className = 'equipment-info';
    const codigos = [
      equipamento.caixaComando ? `Caixa: ${equipamento.caixaComando}` : '',
      equipamento.parteMecanica ? `Mecânica: ${equipamento.parteMecanica}` : ''
      ,equipamento.painelEletrico ? `Painel: ${equipamento.painelEletrico}` : ''
      ,equipamento.caixaSensor ? `Caixa MCC: ${equipamento.caixaSensor}` : ''
      ,equipamento.sensor ? `Sensor: ${equipamento.sensor}` : ''
      ,...(equipamento.partes || []).map((parte) => `${parte.nome}: ${parte.codigo}`)
    ].filter(Boolean).join(' · ');
    const cliente = equipamento.clienteNome
      ? `Cliente: ${equipamento.clienteNome} (${equipamento.clienteCodigo})${equipamento.clienteLocal ? ` · ${equipamento.clienteLocal}` : ''}`
      : 'Sem cliente';
    const conjunto = equipamento.conjuntoCodigo
      ? `Conjunto: ${equipamento.conjuntoNome ? `${equipamento.conjuntoNome} ` : ''}(${equipamento.conjuntoCodigo})`
      : 'Sem conjunto';
    info.innerHTML = `<strong>${equipamento.modelo}</strong><span>${cliente}</span><span>${conjunto}</span><span>${escaparHtml(codigos) || 'Sem códigos de partes'}</span>`;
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
    (equipamento.partes || []).forEach((parte) => {
      if (parte.fotoUrl) midias.push({ url: parte.fotoUrl, nome: `Foto ${parte.nome}` });
    });
    const acoes = document.createElement('div');
    acoes.className = 'item-actions equipment-actions';
    acoes.append(
      criarBotao('Editar', 'secondary', () => { window.location.href = `/equipamentos.html?editar=${equipamento.id}`; }),
      criarBotao('Excluir', 'danger', () => excluir(equipamento)),
      criarBotao('Telegram', 'telegram-button', (event) => enviarTelegram(equipamento.id, event.currentTarget))
    );
    item.append(selecao, info);
    item.onclick = (event) => {
      if (event.target === selecao) return;
      abrirInfoModal({
        titulo: equipamento.modelo,
        campos: [
          ['Cliente', cliente],
          ['Conjunto', conjunto],
          ['Códigos', codigos || 'Sem códigos de partes']
        ],
        midias,
        acoes: [
          { nome: 'Editar', classe: 'secondary', aoClicar: () => { window.location.href = `/equipamentos.html?editar=${equipamento.id}`; } },
          { nome: 'Excluir', classe: 'danger', aoClicar: () => { fecharInfoModal(); excluir(equipamento); } },
          { nome: 'Telegram', classe: 'telegram-button', aoClicar: (event) => enviarTelegram(equipamento.id, event.currentTarget) }
        ]
      });
    };
    item.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        item.click();
      }
    };
    lista.appendChild(item);
  });
  atualizarSelecao();
}

function criarBotao(texto, classe, acao) {
  const botao = document.createElement('button');
  botao.type = 'button';
  botao.className = classe;
  botao.textContent = texto;
  botao.onclick = acao;
  return botao;
}

async function carregar() {
  equipamentos = await requisicao('/api/equipamentos');
  carregarFiltros();
  renderizar();
}

async function enviarEmLote() {
  enviarSelecionados.disabled = true;
  enviarSelecionados.textContent = 'Enviando...';
  try {
    const dados = await requisicao('/api/equipamentos/acoes/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...selecionados] })
    });
    mostrarMensagem(dados.mensagem, dados.resultados?.some((resultado) => !resultado.sucesso) ? 'error' : 'success');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  } finally {
    enviarSelecionados.textContent = '📨 Enviar selecionados';
    atualizarSelecao();
  }
}

async function excluirEmLote() {
  const itens = equipamentos.filter((equipamento) => selecionados.has(equipamento.id));
  if (!itens.length || !window.confirm(`Excluir ${itens.length} equipamento(s)?`)) return;
  try {
    for (const equipamento of itens) await requisicao(`/api/equipamentos/${equipamento.id}`, { method: 'DELETE' });
    selecionados.clear();
    acoesMenu.classList.add('hidden');
    await carregar();
    mostrarMensagem(`${itens.length} equipamento(s) excluído(s).`);
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

async function enviarTelegram(id, botao) {
  botao.disabled = true;
  botao.textContent = 'Enviando...';
  try {
    const dados = await requisicao(`/api/equipamentos/${id}/telegram`, { method: 'POST' });
    mostrarMensagem(dados.mensagem);
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  } finally {
    botao.disabled = false;
    botao.textContent = 'Telegram';
  }
}

async function excluir(equipamento) {
  if (!window.confirm(`Excluir ${equipamento.modelo}? O envio correspondente também será removido do Telegram.`)) return;
  try {
    await requisicao(`/api/equipamentos/${equipamento.id}`, { method: 'DELETE' });
    await carregar();
    mostrarMensagem('Equipamento excluído com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

buscaInput.oninput = renderizar;
clienteFiltro.onchange = () => {
  conjuntoFiltro.value = '';
  carregarFiltroConjuntos();
  renderizar();
};
conjuntoFiltro.onchange = renderizar;
limparArvore.onclick = () => {
  clienteFiltro.value = '';
  conjuntoFiltro.value = '';
  carregarFiltroConjuntos();
  renderizar();
};
selecionarTodos.onchange = () => {
  equipamentosFiltrados().forEach((equipamento) => selecionarTodos.checked ? selecionados.add(equipamento.id) : selecionados.delete(equipamento.id));
  renderizar();
};
enviarSelecionados.onclick = enviarEmLote;
acoesSelecionados.onclick = () => acoesMenu.classList.toggle('hidden');
excluirSelecionados.onclick = excluirEmLote;
carregar().catch((error) => mostrarMensagem(error.message, 'error'));
