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
// Estado do envio ao Telegram de cada equipamento: id -> { status, erro, enviadoEm }.
// O envio roda em segundo plano no servidor; aqui só acompanhamos a fila.
const estadoTelegram = new Map();
const idsDaRodada = new Set();
let acompanhamento = null;

function mostrarMensagem(texto, tipo = 'success') {
  mensagem.textContent = texto;
  mensagem.className = `message ${tipo}`;
}

const requisicao = (url, opcoes) => window.Rede.requisicao(url, opcoes);

function escaparHtml(texto) {
  return String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function equipamentosFiltrados() {
  const termo = buscaInput.value.trim().toLowerCase();
  return equipamentos.filter((equipamento) => {
    const texto = `${equipamento.nome || ''} ${equipamento.modelo} ${equipamento.clienteNome || ''} ${equipamento.clienteLocal || ''} ${equipamento.conjuntoCodigo || ''} ${(equipamento.partes || []).map((parte) => `${parte.nome} ${parte.codigo}`).join(' ')}`.toLowerCase();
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

// Árvore de clientes: cliente → conjuntos (ETEN). Clicar filtra a lista; o item
// selecionado fica destacado e o contador mostra quantos equipamentos há em cada nível.
const clientesAbertos = new Set();
let itensArvore = [];

function renderizarArvore() {
  const grupos = new Map();
  equipamentos.forEach((equipamento) => {
    if (!equipamento.clienteId) return;
    if (!grupos.has(equipamento.clienteId)) {
      grupos.set(equipamento.clienteId, {
        nome: equipamento.clienteNome,
        codigo: equipamento.clienteCodigo,
        local: equipamento.clienteLocal,
        total: 0,
        conjuntos: new Map()
      });
    }
    const cliente = grupos.get(equipamento.clienteId);
    cliente.total += 1;
    if (equipamento.conjuntoId) {
      if (!cliente.conjuntos.has(equipamento.conjuntoId)) {
        cliente.conjuntos.set(equipamento.conjuntoId, { nome: equipamento.conjuntoNome, codigo: equipamento.conjuntoCodigo, total: 0 });
      }
      cliente.conjuntos.get(equipamento.conjuntoId).total += 1;
    }
  });
  clientesArvore.innerHTML = '';
  itensArvore = [];
  if (!grupos.size) {
    clientesArvore.innerHTML = '<p class="tree-empty">Nenhum cliente com equipamentos.</p>';
    return;
  }
  const criarContador = (total) => {
    const contador = document.createElement('span');
    contador.className = 'tree-count';
    contador.textContent = total;
    return contador;
  };
  [...grupos.entries()].sort((a, b) => a[1].nome.localeCompare(b[1].nome)).forEach(([clienteId, cliente]) => {
    const grupo = document.createElement('div');
    grupo.className = 'client-tree-group';
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'client-tree-client';
    const seta = document.createElement('span');
    seta.className = 'tree-chevron';
    seta.setAttribute('aria-hidden', 'true');
    const rotulo = document.createElement('span');
    rotulo.className = 'tree-label';
    const nome = document.createElement('strong');
    nome.textContent = cliente.nome;
    const detalhe = document.createElement('small');
    detalhe.textContent = `${cliente.codigo}${cliente.local ? ` · ${cliente.local}` : ''}`;
    rotulo.append(nome, detalhe);
    botao.append(seta, rotulo, criarContador(cliente.total));
    const filhos = document.createElement('div');
    filhos.className = 'client-tree-children';
    const item = { clienteId: String(clienteId), botao, filhos, seta, conjuntos: [] };
    botao.onclick = () => {
      if (clientesAbertos.has(item.clienteId)) clientesAbertos.delete(item.clienteId);
      else clientesAbertos.add(item.clienteId);
      clienteFiltro.value = item.clienteId;
      carregarFiltroConjuntos();
      renderizar();
    };
    [...cliente.conjuntos.entries()].sort((a, b) => a[1].codigo.localeCompare(b[1].codigo)).forEach(([conjuntoId, conjunto]) => {
      const botaoConjunto = document.createElement('button');
      botaoConjunto.type = 'button';
      botaoConjunto.className = 'client-tree-conjunto';
      const texto = document.createElement('span');
      texto.className = 'tree-label';
      texto.textContent = `${conjunto.codigo}${conjunto.nome ? ` · ${conjunto.nome}` : ''}`;
      botaoConjunto.append(texto, criarContador(conjunto.total));
      botaoConjunto.onclick = () => {
        clientesAbertos.add(item.clienteId);
        clienteFiltro.value = item.clienteId;
        carregarFiltroConjuntos();
        conjuntoFiltro.value = String(conjuntoId);
        renderizar();
      };
      filhos.appendChild(botaoConjunto);
      item.conjuntos.push({ conjuntoId: String(conjuntoId), botao: botaoConjunto });
    });
    // Sem conjuntos com equipamento, não há o que expandir.
    if (!item.conjuntos.length) seta.classList.add('is-empty');
    grupo.append(botao, filhos);
    clientesArvore.appendChild(grupo);
    itensArvore.push(item);
  });
  atualizarArvoreAtiva();
}

function atualizarArvoreAtiva() {
  const clienteAtivo = clienteFiltro.value;
  const conjuntoAtivo = conjuntoFiltro.value;
  limparArvore.classList.toggle('is-active', !clienteAtivo && !conjuntoAtivo);
  itensArvore.forEach((item) => {
    const aberto = clientesAbertos.has(item.clienteId) && item.conjuntos.length > 0;
    item.filhos.classList.toggle('hidden', !aberto);
    item.seta.textContent = item.conjuntos.length ? (aberto ? '▾' : '▸') : '•';
    item.botao.setAttribute('aria-expanded', String(aberto));
    item.botao.classList.toggle('is-active', item.clienteId === clienteAtivo && !conjuntoAtivo);
    item.botao.classList.toggle('is-parent', item.clienteId === clienteAtivo && Boolean(conjuntoAtivo));
    item.conjuntos.forEach(({ conjuntoId, botao }) => {
      botao.classList.toggle('is-active', item.clienteId === clienteAtivo && conjuntoId === conjuntoAtivo);
    });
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
  atualizarArvoreAtiva();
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
    selecao.setAttribute('aria-label', `Selecionar ${equipamento.nome || equipamento.modelo}`);
    selecao.onchange = () => {
      if (selecao.checked) selecionados.add(equipamento.id);
      else selecionados.delete(equipamento.id);
      atualizarSelecao();
    };
    const info = document.createElement('div');
    info.className = 'equipment-info';
    const codigos = (equipamento.partes || []).filter((parte) => parte.codigo).map((parte) => `${parte.nome}: ${parte.codigo}`).join(' · ');
    const cliente = equipamento.clienteNome
      ? `Cliente: ${equipamento.clienteNome} (${equipamento.clienteCodigo})${equipamento.clienteLocal ? ` · ${equipamento.clienteLocal}` : ''}`
      : 'Sem cliente';
    const conjunto = equipamento.conjuntoCodigo
      ? `Conjunto: ${equipamento.conjuntoNome ? `${equipamento.conjuntoNome} ` : ''}(${equipamento.conjuntoCodigo})`
      : 'Sem conjunto';
    info.innerHTML = `<strong>${escaparHtml(equipamento.nome || equipamento.modelo)} <small class="equipment-id">#${equipamento.id}</small></strong>${equipamento.nome ? `<span>Modelo: ${escaparHtml(equipamento.modelo)}</span>` : ''}<span>${escaparHtml(cliente)}</span><span>${escaparHtml(conjunto)}</span><span>${escaparHtml(codigos) || 'Sem códigos de partes'}</span>`;
    info.append(criarSelo(equipamento.id));
    if (equipamento.ausentes?.length) {
      const aviso = document.createElement('span');
      aviso.className = 'aviso-ausente';
      aviso.textContent = `⚠ Arquivo ausente no servidor: ${equipamento.ausentes.map((item) => item.rotulo).join(', ')}. Abra Editar e envie de novo.`;
      info.append(aviso);
    }
    if (equipamento.videoSubindo) {
      const aviso = document.createElement('span');
      aviso.className = 'aviso-subindo';
      aviso.textContent = '⏳ O vídeo ainda está sendo enviado. Quando terminar, ele aparece aqui sozinho.';
      info.append(aviso);
    }
    const midia = document.createElement('div');
    midia.className = 'item-media equipment-media';
    const midias = [
      ...(equipamento.partes || []).filter((parte) => parte.fotoUrl).map((parte) => ({ url: parte.fotoUrl, nome: `Foto ${parte.nome}` })),
      ...(equipamento.videoUrl ? [{ url: equipamento.videoUrl, nome: 'Vídeo' }] : [])
    ];
    midias.forEach(({ url, nome }) => {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = nome;
      link.className = 'media-button';
      link.onclick = (event) => {
        event.preventDefault();
        abrirMediaModal(url, nome);
      };
      midia.appendChild(link);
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
        titulo: equipamento.nome || equipamento.modelo,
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

function textoSelo(estado) {
  const dataEnvio = estado.enviadoEm
    ? new Date(estado.enviadoEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';
  return {
    fila: ['⏳ Na fila do Telegram', 'queued'],
    enviando: ['📤 Enviando ao Telegram…', 'sending'],
    pausado: ['⏸ Envio pausado', 'queued'],
    enviado: [`✅ Enviado${dataEnvio ? ` em ${dataEnvio}` : ''}`, 'sent'],
    alterado: ['✏️ Alterado depois do envio: reenviar', 'changed'],
    erro: [`⚠️ Falha no envio${estado.erro ? `: ${estado.erro}` : ''}`, 'failed']
  }[estado.status] || ['', ''];
}

function pintarSelo(selo) {
  const estado = estadoTelegram.get(Number(selo.dataset.telegramSelo));
  const [texto, classe] = estado ? textoSelo(estado) : ['', ''];
  selo.textContent = texto;
  selo.title = estado?.erro || '';
  selo.className = `telegram-badge ${classe}`.trim();
  selo.classList.toggle('hidden', !texto);
}

function pintarSelos() {
  document.querySelectorAll('[data-telegram-selo]').forEach(pintarSelo);
}

function criarSelo(id) {
  const selo = document.createElement('span');
  selo.dataset.telegramSelo = id;
  pintarSelo(selo);
  return selo;
}

const emAndamento = (estado) => estado && (estado.status === 'fila' || estado.status === 'enviando');

async function consultarFila() {
  try {
    const dados = await requisicao('/api/equipamentos/telegram/status');
    estadoTelegram.clear();
    dados.envios.forEach((envio) => estadoTelegram.set(envio.id, envio));
    dados.envios.filter(emAndamento).forEach((envio) => idsDaRodada.add(envio.id));
    pintarSelos();
    if (!dados.pendentes) {
      pararAcompanhamento();
      const resultado = [...idsDaRodada].map((id) => estadoTelegram.get(id)?.status);
      const erros = resultado.filter((estado) => estado === 'erro').length;
      const enviados = resultado.filter((estado) => estado === 'enviado').length;
      idsDaRodada.clear();
      if (enviados || erros) {
        mostrarMensagem(
          `Envio ao Telegram concluído: ${enviados} enviado(s)${erros ? `, ${erros} com erro (veja o aviso no equipamento)` : ''}.`,
          erros ? 'error' : 'success'
        );
      }
    }
  } catch {
    // Falha momentânea de rede: tenta de novo no próximo ciclo.
  }
}

function pararAcompanhamento() {
  if (acompanhamento) clearInterval(acompanhamento);
  acompanhamento = null;
}

function acompanharFila() {
  if (acompanhamento) return;
  consultarFila();
  acompanhamento = setInterval(consultarFila, 2000);
}

function marcarNaFila(ids) {
  ids.forEach((id) => {
    estadoTelegram.set(id, { status: 'fila' });
    idsDaRodada.add(id);
  });
  pintarSelos();
  acompanharFila();
}

async function carregar() {
  equipamentos = await requisicao('/api/equipamentos');
  estadoTelegram.clear();
  equipamentos.forEach((equipamento) => {
    if (equipamento.telegramStatus) {
      estadoTelegram.set(equipamento.id, {
        status: equipamento.telegramStatus,
        erro: equipamento.telegramErro,
        enviadoEm: equipamento.telegramEnviadoEm
      });
    }
  });
  if ([...estadoTelegram.values()].some(emAndamento)) acompanharFila();
  carregarFiltros();
  renderizar();
}

async function enviarEmLote() {
  enviarSelecionados.disabled = true;
  enviarSelecionados.textContent = 'Enviando para a fila...';
  try {
    const ids = [...selecionados];
    const dados = await requisicao('/api/equipamentos/acoes/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    mostrarMensagem(dados.mensagem, dados.ausentes?.length || dados.subindo?.length ? 'error' : 'success');
    if (dados.enfileirados?.length) {
      marcarNaFila(dados.enfileirados);
      // Quem entrou na fila sai da seleção (evita enviar duas vezes sem querer).
      dados.enfileirados.forEach((id) => selecionados.delete(id));
      renderizar();
    }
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
    let avisosTelegram = 0;
    for (const equipamento of itens) {
      const resultado = await requisicao(`/api/equipamentos/${equipamento.id}`, { method: 'DELETE' });
      if (resultado.telegramAviso) avisosTelegram += 1;
    }
    selecionados.clear();
    acoesMenu.classList.add('hidden');
    await carregar();
    mostrarMensagem(`${itens.length} equipamento(s) excluído(s).${avisosTelegram ? ` ${avisosTelegram} registro(s) ainda podem ter mensagens visíveis no Telegram.` : ''}`, avisosTelegram ? 'error' : 'success');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

async function enviarTelegram(id, botao) {
  botao.disabled = true;
  botao.textContent = 'Enviando para a fila...';
  try {
    const dados = await requisicao(`/api/equipamentos/${id}/telegram`, { method: 'POST' });
    mostrarMensagem(dados.mensagem);
    if (dados.enfileirados?.length) marcarNaFila([id]);
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  } finally {
    botao.disabled = false;
    botao.textContent = 'Telegram';
  }
}

async function excluir(equipamento) {
  if (!window.confirm(`Excluir ${equipamento.nome || equipamento.modelo}? O envio correspondente também será removido do Telegram.`)) return;
  try {
    const resultado = await requisicao(`/api/equipamentos/${equipamento.id}`, { method: 'DELETE' });
    await carregar();
    mostrarMensagem(resultado.mensagem, resultado.telegramAviso ? 'error' : 'success');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

buscaInput.oninput = renderizar;
clienteFiltro.onchange = () => {
  if (clienteFiltro.value) clientesAbertos.add(clienteFiltro.value);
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
// Várias pessoas usando ao mesmo tempo: a lista se atualiza sozinha (sem atrapalhar quando há uma janela aberta).
setInterval(() => {
  if (document.hidden || document.querySelector('dialog[open]')) return;
  carregar().catch(() => {});
}, 15000);
