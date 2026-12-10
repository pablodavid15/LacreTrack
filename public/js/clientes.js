// Controla clientes e seus conjuntos, incluindo os diálogos de cadastro/edição.
const form = document.querySelector('#cliente-form');
const lista = document.querySelector('#clientes-list');
const status = document.querySelector('#status');
const clientTotal = document.querySelector('#client-total');
const clientLocations = document.querySelector('#client-locations');
const mensagem = document.querySelector('#mensagem');
const submit = document.querySelector('#cliente-submit');
const cancel = document.querySelector('#cliente-cancel');
const conjuntoDialog = document.querySelector('#conjunto-dialog');
const conjuntoForm = document.querySelector('#conjunto-form');
const conjuntoDialogTitle = document.querySelector('#conjunto-dialog-title');
const conjuntoDialogCancel = document.querySelector('#conjunto-dialog-cancel');
const conjuntoDialogClose = document.querySelector('#conjunto-dialog-close');
const formularioModal = transformarFormularioEmModal(form, 'Cliente', 'Novo cliente');
document.querySelector('.client-context').append(formularioModal.abrir);
let editandoId = null;

function mostrarMensagem(texto, tipo = 'success') {
  mensagem.textContent = texto;
  mensagem.className = `message ${tipo}`;
}

const requisicao = (url, opcoes) => window.Rede.requisicao(url, opcoes);

async function carregar() {
  const clientes = await requisicao('/api/equipamentos/clientes');
  status.textContent = `${clientes.length} cliente(s) cadastrado(s).`;
  clientTotal.textContent = clientes.length;
  clientLocations.textContent = clientes.filter((cliente) => cliente.local?.trim()).length;
  lista.innerHTML = '';
  clientes.forEach((cliente) => {
    const item = document.createElement('article');
    item.className = 'equipment-item client-card';
    const info = document.createElement('span');
    info.className = 'client-info';
    info.innerHTML = `<strong>${cliente.nome}</strong><span>${cliente.codigo}</span>`;
    if (cliente.local) {
      const local = document.createElement('span');
      local.textContent = `Local: ${cliente.local}`;
      info.appendChild(local);
    }
    const abrir = document.createElement('button');
    abrir.type = 'button';
    abrir.className = 'client-info-toggle';
    abrir.setAttribute('aria-expanded', 'false');
    abrir.appendChild(info);
    const acoes = document.createElement('div');
    acoes.className = 'item-actions client-actions';
    const conjunto = document.createElement('button');
    conjunto.className = 'secondary';
    conjunto.textContent = 'Novo conjunto';
    conjunto.onclick = () => cadastrarConjunto(cliente);
    const editar = document.createElement('button');
    editar.className = 'secondary';
    editar.textContent = 'Editar';
    editar.onclick = () => iniciarEdicao(cliente);
    const excluir = document.createElement('button');
    excluir.className = 'danger';
    excluir.textContent = 'Excluir';
    excluir.onclick = () => excluirCliente(cliente);
    acoes.append(conjunto, editar, excluir);
    abrir.onclick = () => abrirDetalhesCliente(cliente);
    item.append(abrir);
    lista.appendChild(item);
  });
}

function avisarNoModal(aviso, texto, tipo = 'success') {
  aviso.textContent = texto;
  aviso.className = `message ${tipo}`;
}

// Lista os conjuntos (ETEN) do cliente, cada um com Editar e Excluir.
async function carregarConjuntos(cliente, lista, aviso) {
  try {
    const conjuntos = await requisicao(`/api/equipamentos/clientes/${cliente.id}/conjuntos`);
    lista.replaceChildren();
    if (!conjuntos.length) {
      lista.textContent = 'Nenhum conjunto cadastrado. Use “Novo conjunto” para criar um.';
      return;
    }
    conjuntos.forEach((conjunto) => {
      const linha = document.createElement('div');
      linha.className = 'sub-list-item';

      const texto = document.createElement('span');
      const codigo = document.createElement('strong');
      codigo.textContent = conjunto.codigo;
      texto.append(codigo, conjunto.nome ? ` · ${conjunto.nome}` : '');
      const detalhe = document.createElement('small');
      detalhe.style.display = 'block';
      detalhe.textContent = conjunto.equipamentos
        ? `${conjunto.equipamentos} equipamento(s): ${conjunto.modelos}`
        : 'Nenhum equipamento cadastrado';
      texto.appendChild(detalhe);

      const acoes = document.createElement('div');
      acoes.className = 'item-actions';
      const editar = document.createElement('button');
      editar.type = 'button';
      editar.className = 'secondary';
      editar.textContent = 'Editar';
      editar.onclick = async () => {
        const dados = await abrirFormularioConjunto(conjunto);
        if (!dados) return;
        try {
          await requisicao(`/api/equipamentos/conjuntos/${conjunto.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(dados)
          });
          await carregarConjuntos(cliente, lista, aviso);
          avisarNoModal(aviso, 'Conjunto atualizado.');
        } catch (error) { avisarNoModal(aviso, error.message, 'error'); }
      };
      const excluir = document.createElement('button');
      excluir.type = 'button';
      excluir.className = 'danger';
      excluir.textContent = 'Excluir';
      excluir.onclick = async () => {
        const pergunta = conjunto.equipamentos
          ? `O conjunto ${conjunto.codigo} tem ${conjunto.equipamentos} equipamento(s) (${conjunto.modelos}). Excluir apaga o conjunto e TODOS esses equipamentos, com fotos, vídeo e mensagens do Telegram. Esta ação não pode ser desfeita. Continuar?`
          : `Excluir o conjunto ${conjunto.codigo}?`;
        if (!window.confirm(pergunta)) return;
        try {
          await requisicao(`/api/equipamentos/conjuntos/${conjunto.id}${conjunto.equipamentos ? '?forcar=1' : ''}`, { method: 'DELETE' });
          await carregarConjuntos(cliente, lista, aviso);
          avisarNoModal(aviso, 'Conjunto excluído.');
        } catch (error) { avisarNoModal(aviso, error.message, 'error'); }
      };
      acoes.append(editar, excluir);
      linha.append(texto, acoes);
      lista.appendChild(linha);
    });
  } catch (error) { lista.textContent = error.message; }
}

// Detalhes do cliente: dados, lista de conjuntos (ETEN) e ações.
function abrirDetalhesCliente(cliente) {
  const caixa = document.createElement('div');
  caixa.className = 'info-dialog-field';
  const titulo = document.createElement('strong');
  titulo.textContent = 'Conjuntos (ETEN)';
  const aviso = document.createElement('div');
  const lista = document.createElement('div');
  lista.textContent = 'Carregando conjuntos...';
  caixa.append(titulo, aviso, lista);
  abrirInfoModal({
    titulo: cliente.nome,
    campos: [
      ['Código', cliente.codigo],
      ['Local', cliente.local]
    ],
    conteudo: caixa,
    acoes: [
      { nome: 'Novo conjunto', classe: 'secondary', aoClicar: () => { fecharInfoModal(); cadastrarConjunto(cliente); } },
      { nome: 'Editar', classe: 'secondary', aoClicar: () => { fecharInfoModal(); iniciarEdicao(cliente); } },
      { nome: 'Excluir', classe: 'danger', aoClicar: () => { fecharInfoModal(); excluirCliente(cliente); } }
    ]
  });
  carregarConjuntos(cliente, lista, aviso);
}

async function cadastrarConjunto(cliente) {
  const dados = await abrirFormularioConjunto();
  // Depois de salvar (ou cancelar), volta para os detalhes do cliente com a lista atualizada.
  if (!dados) return abrirDetalhesCliente(cliente);
  try {
    await requisicao(`/api/equipamentos/clientes/${cliente.id}/conjuntos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dados)
    });
    mostrarMensagem('Conjunto cadastrado.');
  } catch (error) { mostrarMensagem(error.message, 'error'); }
  return abrirDetalhesCliente(cliente);
}

function abrirFormularioConjunto(conjunto = null) {
  conjuntoDialogTitle.textContent = conjunto ? 'Editar conjunto' : 'Novo conjunto';
  conjuntoForm.codigo.value = conjunto?.codigo || '';
  conjuntoForm.nome.value = conjunto?.nome || '';
  conjuntoDialog.showModal();
  conjuntoForm.codigo.focus();

  return new Promise((resolve) => {
    const finalizar = (dados) => {
      conjuntoDialog.close();
      conjuntoForm.onsubmit = null;
      conjuntoDialogCancel.onclick = null;
      conjuntoDialogClose.onclick = null;
      resolve(dados);
    };
    conjuntoForm.onsubmit = (event) => {
      event.preventDefault();
      if (!conjuntoForm.checkValidity()) {
        conjuntoForm.reportValidity();
        return;
      }
      finalizar({
        codigo: conjuntoForm.codigo.value.trim(),
        nome: conjuntoForm.nome.value.trim()
      });
    };
    conjuntoDialogCancel.onclick = () => finalizar(null);
    conjuntoDialogClose.onclick = () => finalizar(null);
    conjuntoDialog.oncancel = (event) => {
      event.preventDefault();
      finalizar(null);
    };
  });
}

function iniciarEdicao(cliente) {
  editandoId = cliente.id;
  form.nome.value = cliente.nome;
  form.codigo.value = cliente.codigo;
  form.local.value = cliente.local || '';
  submit.textContent = 'Salvar alterações';
  cancel.classList.remove('hidden');
  formularioModal.dialog.showModal();
}

function cancelar() {
  editandoId = null;
  form.reset();
  submit.textContent = 'Cadastrar cliente';
  cancel.classList.add('hidden');
  formularioModal.fechar();
}

async function excluirCliente(cliente) {
  if (!window.confirm(`Excluir ${cliente.nome}${cliente.local ? ` (${cliente.local})` : ''}?`)) return;
  try {
    await requisicao(`/api/equipamentos/clientes/${cliente.id}`, { method: 'DELETE' });
    await carregar();
    mostrarMensagem('Cliente excluído.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

form.onsubmit = async (event) => {
  event.preventDefault();
  const editando = Boolean(editandoId);
  try {
    await requisicao(editando ? `/api/equipamentos/clientes/${editandoId}` : '/api/equipamentos/clientes', {
      method: editando ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: form.nome.value, codigo: form.codigo.value, local: form.local.value })
    });
    cancelar();
    await carregar();
    mostrarMensagem(editando ? 'Cliente atualizado.' : 'Cliente cadastrado.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
};

cancel.onclick = cancelar;
carregar().catch((error) => mostrarMensagem(error.message, 'error'));
