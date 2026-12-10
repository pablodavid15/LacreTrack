// Carrega a visão geral e reutiliza as ações da API de equipamentos.
const lista = document.querySelector('#equipamentos-list');
const status = document.querySelector('#status');
const buscaInput = document.querySelector('#busca-input');
const total = document.querySelector('#total-equipamentos');
const totalClientes = document.querySelector('#total-clientes');
const totalPendentes = document.querySelector('#total-pendentes');
const dialog = document.querySelector('#dashboard-dialog');
const dialogTitle = document.querySelector('#dashboard-dialog-title');
const dialogContent = document.querySelector('#dashboard-dialog-content');
let equipamentos = [];
let clientes = [];
let envios = { pendentes: 0 };
let historicoEnvios = { trabalhos: [], resumo: { trabalhos: {} } };
const LIMITE_RECENTES = 5;
const normalizar = (texto) => String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const escaparHtml = (texto) => String(texto ?? '').replace(/[&<>"']/g, (caractere) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[caractere]));

function renderizar() {
  const termo = normalizar(buscaInput.value.trim());
  const filtrados = equipamentos.filter((equipamento) => {
    const campos = [
      equipamento.nome, equipamento.modelo, equipamento.id, equipamento.clienteNome,
      equipamento.clienteCodigo, equipamento.clienteLocal, equipamento.conjuntoNome,
      equipamento.conjuntoCodigo,
      ...(equipamento.partes || []).flatMap((parte) => [parte.nome, parte.codigo])
    ];
    return campos.some((campo) => normalizar(campo).includes(termo));
  });
  const exibidos = termo ? filtrados : filtrados.slice(0, LIMITE_RECENTES);
  status.textContent = termo
    ? `${filtrados.length} resultado(s) de ${equipamentos.length} equipamento(s)`
    : `Mostrando ${exibidos.length} dos ${equipamentos.length} equipamentos mais recentes`;
  lista.innerHTML = '';
  if (!exibidos.length) {
    lista.innerHTML = '<div class="empty-state">Nenhum equipamento encontrado.</div>';
    return;
  }
  exibidos.forEach((equipamento) => {
    const item = document.createElement('article');
    item.className = 'equipment-item';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    const codigos = (equipamento.partes || []).filter((parte) => parte.codigo).map((parte) => `${parte.nome}: ${parte.codigo}`).join(' · ');
    const info = document.createElement('div');
    info.className = 'equipment-info';
    const cliente = equipamento.clienteNome
      ? `Cliente: ${equipamento.clienteNome} (${equipamento.clienteCodigo})${equipamento.clienteLocal ? ` · ${equipamento.clienteLocal}` : ''}`
      : 'Sem cliente';
    const conjunto = equipamento.conjuntoCodigo
      ? `Conjunto: ${equipamento.conjuntoNome ? `${equipamento.conjuntoNome} ` : ''}(${equipamento.conjuntoCodigo})`
      : 'Sem conjunto';
    info.innerHTML = `<strong>${escaparHtml(equipamento.nome || equipamento.modelo)} <small class="equipment-id">#${equipamento.id}</small></strong>${equipamento.nome ? `<span>Modelo: ${escaparHtml(equipamento.modelo)}</span>` : ''}<span>${escaparHtml(cliente)}</span><span>${escaparHtml(conjunto)}</span><span>${escaparHtml(codigos || 'Sem códigos de partes')}</span>`;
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
    item.append(info);
    item.onclick = () => abrirInfoModal({
      titulo: equipamento.nome || equipamento.modelo,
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

function agrupamentos(chave, rotuloVazio) {
  const contagens = new Map();
  equipamentos.forEach((equipamento) => {
    const rotulo = chave === 'cliente'
      ? (equipamento.clienteNome ? `${equipamento.clienteNome}${equipamento.clienteCodigo ? ` (${equipamento.clienteCodigo})` : ''}` : rotuloVazio)
      : (equipamento.modelo || rotuloVazio);
    contagens.set(rotulo, (contagens.get(rotulo) || 0) + 1);
  });
  return [...contagens.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'));
}

function mostrarDetalhes(titulo, descricao, itens, aoSelecionar = null, mostrarVazio = true) {
  dialogTitle.textContent = titulo;
  dialogContent.replaceChildren();
  const texto = document.createElement('p');
  texto.className = 'subtitle';
  texto.textContent = descricao;
  dialogContent.appendChild(texto);
  if (!itens.length && mostrarVazio) {
    const vazio = document.createElement('p');
    vazio.className = 'dashboard-chart-empty';
    vazio.textContent = 'Ainda não há dados para mostrar.';
    dialogContent.appendChild(vazio);
  }
  itens.forEach(([rotulo, quantidade]) => {
    const linha = document.createElement(aoSelecionar ? 'button' : 'div');
    linha.className = `dashboard-detail-row${aoSelecionar ? ' dashboard-detail-button' : ''}`;
    const nome = document.createElement('span');
    nome.textContent = rotulo;
    const valor = document.createElement('strong');
    valor.textContent = quantidade;
    linha.append(nome, valor);
    if (aoSelecionar) linha.onclick = () => {
      buscaInput.value = aoSelecionar === 'modelos'
        ? rotulo
        : (rotulo === 'Sem cliente' ? '' : rotulo.replace(/\s+\([^)]*\)$/, ''));
      renderizar();
      fecharDetalhes();
      document.querySelector('#atividade-recente').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    dialogContent.appendChild(linha);
  });
  dialog.showModal();
}

function fecharDetalhes() {
  if (dialog.open) dialog.close();
}

function desenharGrafico(id, grupos, tipo) {
  const alvo = document.querySelector(`#chart-${id}`);
  alvo.replaceChildren();
  if (!grupos.length) {
    const vazio = document.createElement('p');
    vazio.className = 'dashboard-chart-empty';
    vazio.textContent = 'Cadastre equipamentos para ver este gráfico.';
    alvo.appendChild(vazio);
    return;
  }
  const maior = grupos[0][1];
  grupos.slice(0, 5).forEach(([rotulo, quantidade]) => {
    const linha = document.createElement('button');
    linha.type = 'button';
    linha.className = 'dashboard-chart-row';
    linha.title = `Pesquisar ${tipo === 'modelos' ? 'modelo' : 'cliente'}: ${rotulo}`;
    const nome = document.createElement('span');
    nome.className = 'dashboard-chart-label';
    nome.textContent = rotulo;
    const trilha = document.createElement('span');
    trilha.className = 'dashboard-chart-track';
    const barra = document.createElement('span');
    barra.className = 'dashboard-chart-fill';
    barra.style.width = `${Math.max(4, (quantidade / maior) * 100)}%`;
    trilha.appendChild(barra);
    const total = document.createElement('strong');
    total.className = 'dashboard-chart-value';
    total.textContent = quantidade;
    linha.append(nome, trilha, total);
    linha.onclick = () => {
      buscaInput.value = tipo === 'modelos' ? rotulo : rotulo.replace(/\s+\([^)]*\)$/, '');
      renderizar();
      document.querySelector('#atividade-recente').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    alvo.appendChild(linha);
  });
}

function atualizarGraficos() {
  desenharGrafico('modelos', agrupamentos('modelo', 'Sem modelo'), 'modelos');
  desenharGrafico('clientes', agrupamentos('cliente', 'Sem cliente'), 'clientes');
}

function detalhesPorCliente() {
  const porCliente = new Map(clientes.map((cliente) => [`${cliente.nome}${cliente.codigo ? ` (${cliente.codigo})` : ''}`, 0]));
  agrupamentos('cliente', 'Sem cliente').forEach(([nome, quantidade]) => porCliente.set(nome, quantidade));
  return [...porCliente.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'));
}

function abrirHistoricoEnvios() {
  const trabalhos = historicoEnvios.trabalhos || [];
  const totais = historicoEnvios.resumo?.trabalhos || {};
  const concluidos = totais.concluido || 0;
  const falhas = totais.falhou || 0;
  const ativos = (totais.fila || 0) + (totais.processando || 0) + (totais.enviando || 0) + (totais.pausado || 0);
  mostrarDetalhes(
    'Histórico de envios',
    `${ativos} em aberto · ${concluidos} concluído(s) com sucesso · ${falhas} com falha. A lista mostra os trabalhos mais recentes e o horário de cada resultado.`,
    [],
    null,
    false
  );

  const rotulos = {
    fila: 'Na fila', processando: 'Processando', enviando: 'Enviando', pausado: 'Pausado',
    concluido: 'Concluído com sucesso', falhou: 'Falhou', cancelado: 'Cancelado'
  };
  const recentes = trabalhos.slice(0, 8);
  if (!recentes.length) {
    const vazio = document.createElement('div');
    vazio.className = 'empty-state';
    vazio.textContent = 'Ainda não há trabalhos de envio registrados.';
    dialogContent.appendChild(vazio);
  }
  recentes.forEach((trabalho) => {
    const linha = document.createElement('article');
    linha.className = `dashboard-history-row is-${trabalho.status}`;
    const topo = document.createElement('div');
    topo.className = 'dashboard-history-head';
    const titulo = document.createElement('strong');
    titulo.textContent = trabalho.titulo || `Equipamento #${trabalho.equipamentoId}`;
    const statusEnvio = document.createElement('span');
    statusEnvio.className = 'dashboard-history-status';
    statusEnvio.textContent = rotulos[trabalho.status] || trabalho.status;
    topo.append(titulo, statusEnvio);

    const horario = trabalho.status === 'concluido'
      ? `Sucesso em ${trabalho.concluidoEm ? new Date(trabalho.concluidoEm).toLocaleString('pt-BR') : 'horário não informado'}`
      : trabalho.status === 'falhou'
        ? `Falha em ${trabalho.concluidoEm ? new Date(trabalho.concluidoEm).toLocaleString('pt-BR') : 'horário não informado'}`
        : trabalho.status === 'fila'
          ? `Na fila desde ${new Date(trabalho.criadoEm).toLocaleString('pt-BR')}`
          : `${trabalho.status === 'pausado' ? 'Pausado · iniciado' : 'Em andamento desde'} ${new Date(trabalho.iniciadoEm || trabalho.criadoEm).toLocaleString('pt-BR')}`;
    const meta = document.createElement('p');
    meta.className = 'dashboard-history-meta';
    const duracao = trabalho.totalMs > 0 ? ` · duração ${formatarDuracao(trabalho.totalMs)}` : '';
    meta.textContent = `${horario}${duracao} · ${trabalho.itens?.length || 0} arquivo(s)`;

    const arquivos = document.createElement('p');
    arquivos.className = 'dashboard-history-files';
    const nomes = (trabalho.itens || []).slice(0, 3).map((item) => {
      const nome = item.rotulo || item.nome || 'arquivo';
      const tipo = item.tipo === 'video' ? 'Vídeo' : item.tipo === 'foto' ? 'Foto' : 'Texto';
      return /^(foto|vídeo|video|texto):/i.test(nome) ? nome : `${tipo}: ${nome}`;
    });
    arquivos.textContent = nomes.join(' · ');
    if ((trabalho.itens || []).length > 3) arquivos.textContent += ` · +${trabalho.itens.length - 3} arquivo(s)`;
    linha.append(topo, meta);
    if (arquivos.textContent) linha.appendChild(arquivos);
    if (trabalho.erro) {
      const erro = document.createElement('p');
      erro.className = 'dashboard-history-error';
      erro.textContent = trabalho.erro;
      linha.appendChild(erro);
    }
    dialogContent.appendChild(linha);
  });

  const link = document.createElement('a');
  link.className = 'quick-action dashboard-history-link';
  link.href = '/central-envios.html';
  link.innerHTML = '<strong>Abrir Central de Envios</strong><span>Ver etapas, blocos, tentativas e logs detalhados</span>';
  dialogContent.appendChild(link);
}

function formatarDuracao(ms) {
  const segundos = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const minutos = Math.floor(segundos / 60);
  const resto = segundos % 60;
  return minutos ? `${minutos} min ${resto} s` : `${resto} s`;
}

document.querySelectorAll('[data-metric]').forEach((botao) => {
  botao.onclick = () => {
    if (botao.dataset.metric === 'equipamentos') {
      mostrarDetalhes('Equipamentos cadastrados', `${equipamentos.length} equipamentos distribuídos por ${agrupamentos('modelo', 'Sem modelo').length} modelos. Selecione um modelo para pesquisar.`, agrupamentos('modelo', 'Sem modelo'), 'modelos');
    } else if (botao.dataset.metric === 'clientes') {
      mostrarDetalhes('Clientes', `${clientes.length} clientes cadastrados. As quantidades mostram os equipamentos vinculados.`, detalhesPorCliente(), 'clientes');
    } else {
      abrirHistoricoEnvios();
    }
  };
});

document.querySelectorAll('[data-chart-details]').forEach((botao) => {
  botao.onclick = () => {
    const modelos = botao.dataset.chartDetails === 'modelos';
    const grupos = modelos ? agrupamentos('modelo', 'Sem modelo') : agrupamentos('cliente', 'Sem cliente');
    mostrarDetalhes(
      modelos ? 'Todos os modelos' : 'Todos os clientes',
      `Distribuição completa dos ${equipamentos.length} equipamentos cadastrados. Selecione uma linha para pesquisar.`,
      grupos,
      modelos ? 'modelos' : 'clientes'
    );
  };
});

dialog.querySelector('.dialog-close').onclick = fecharDetalhes;
dialog.addEventListener('click', (evento) => { if (evento.target === dialog) fecharDetalhes(); });

async function excluirEquipamento(equipamento) {
  if (!window.confirm(`Excluir ${equipamento.nome || equipamento.modelo}? O envio correspondente também será removido do Telegram.`)) return;
  try {
    const resultado = await window.Rede.requisicao(`/api/equipamentos/${equipamento.id}`, { method: 'DELETE' });
    equipamentos = equipamentos.filter((item) => item.id !== equipamento.id);
    total.textContent = equipamentos.length;
    renderizar();
    atualizarGraficos();
    status.textContent = resultado.mensagem;
  } catch (error) {
    status.textContent = error.message;
  }
}

async function enviarTelegram(id, botao) {
  botao.disabled = true;
  botao.textContent = 'Enviando...';
  try {
    const dados = await window.Rede.requisicao(`/api/equipamentos/${id}/telegram`, { method: 'POST' });
    status.textContent = dados.mensagem;
    envios = await window.Rede.requisicao('/api/equipamentos/telegram/status');
    totalPendentes.textContent = envios.pendentes;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    botao.disabled = false;
    botao.textContent = 'Telegram';
  }
}

Promise.all([
  window.Rede.requisicao('/api/equipamentos'),
  window.Rede.requisicao('/api/equipamentos/clientes'),
  window.Rede.requisicao('/api/equipamentos/telegram/status'),
  window.Rede.requisicao('/api/envios/central?limite=8').catch(() => ({ trabalhos: [], resumo: { trabalhos: {} } }))
]).then(([dados, listaClientes, resumoEnvios, centralEnvios]) => {
  equipamentos = dados;
  clientes = listaClientes;
  envios = resumoEnvios;
  historicoEnvios = centralEnvios;
  total.textContent = dados.length;
  totalClientes.textContent = clientes.length;
  totalPendentes.textContent = envios.pendentes;
  renderizar();
  atualizarGraficos();
}).catch(() => {
  totalClientes.textContent = '—';
  totalPendentes.textContent = '—';
  status.textContent = 'Não foi possível carregar o resumo.';
});

buscaInput.oninput = renderizar;
