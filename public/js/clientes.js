// Controla clientes e seus conjuntos, incluindo os diálogos de cadastro/edição.
const form = document.querySelector('#cliente-form');
const lista = document.querySelector('#clientes-list');
const status = document.querySelector('#status');
const mensagem = document.querySelector('#mensagem');
const submit = document.querySelector('#cliente-submit');
const cancel = document.querySelector('#cliente-cancel');
const conjuntoDialog = document.querySelector('#conjunto-dialog');
const conjuntoForm = document.querySelector('#conjunto-form');
const conjuntoDialogTitle = document.querySelector('#conjunto-dialog-title');
const conjuntoDialogCancel = document.querySelector('#conjunto-dialog-cancel');
const conjuntoDialogClose = document.querySelector('#conjunto-dialog-close');
let editandoId = null;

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

async function carregar() {
  const clientes = await requisicao('/api/equipamentos/clientes');
  status.textContent = `${clientes.length} cliente(s) cadastrado(s).`;
  lista.innerHTML = '';
  clientes.forEach((cliente) => {
    const item = document.createElement('article');
    item.className = 'equipment-item client-card';
    const info = document.createElement('span');
    info.className = 'client-info';
    info.innerHTML = `<strong>${cliente.nome}</strong><span>${cliente.codigo}</span>`;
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
    const conjuntos = document.createElement('div');
    conjuntos.className = 'sub-list client-details hidden';
    conjuntos.textContent = 'Carregando conjuntos...';
    abrir.onclick = () => {
      const aberto = !conjuntos.classList.contains('hidden');
      conjuntos.classList.toggle('hidden', aberto);
      acoes.classList.toggle('hidden', aberto);
      abrir.setAttribute('aria-expanded', String(!aberto));
      item.classList.toggle('client-card-open', !aberto);
    };
    item.append(abrir, acoes, conjuntos);
    carregarConjuntos(cliente.id, conjuntos);
    lista.appendChild(item);
  });
}

async function carregarConjuntos(clienteId, elemento) {
  try {
    const conjuntos = await requisicao(`/api/equipamentos/clientes/${clienteId}/conjuntos`);
    elemento.innerHTML = '';
    if (!conjuntos.length) {
      elemento.textContent = 'Nenhum conjunto cadastrado.';
      return;
    }
    conjuntos.forEach((conjunto) => {
      const linha = document.createElement('div');
      linha.className = 'sub-list-item';
      linha.innerHTML = `<span><strong>${conjunto.codigo}</strong>${conjunto.nome ? ` · ${conjunto.nome}` : ''}</span>`;
      const editar = document.createElement('button');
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
          await carregarConjuntos(clienteId, elemento);
          mostrarMensagem('Conjunto atualizado.');
        } catch (error) { mostrarMensagem(error.message, 'error'); }
      };
      const excluir = document.createElement('button');
      excluir.className = 'danger';
      excluir.textContent = 'Excluir';
      excluir.onclick = async () => {
        if (!window.confirm(`Excluir o conjunto ${conjunto.codigo}?`)) return;
        try {
          await requisicao(`/api/equipamentos/conjuntos/${conjunto.id}`, { method: 'DELETE' });
          await carregarConjuntos(clienteId, elemento);
          mostrarMensagem('Conjunto excluído.');
        } catch (error) { mostrarMensagem(error.message, 'error'); }
      };
      linha.append(editar, excluir);
      elemento.appendChild(linha);
    });
  } catch (error) { elemento.textContent = error.message; }
}

async function cadastrarConjunto(cliente) {
  const dados = await abrirFormularioConjunto();
  if (!dados) return;
  try {
    await requisicao(`/api/equipamentos/clientes/${cliente.id}/conjuntos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dados)
    });
    await carregar();
    mostrarMensagem('Conjunto cadastrado.');
  } catch (error) { mostrarMensagem(error.message, 'error'); }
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
  submit.textContent = 'Salvar alterações';
  cancel.classList.remove('hidden');
  form.scrollIntoView({ behavior: 'smooth' });
}

function cancelar() {
  editandoId = null;
  form.reset();
  submit.textContent = 'Cadastrar cliente';
  cancel.classList.add('hidden');
}

async function excluirCliente(cliente) {
  if (!window.confirm(`Excluir ${cliente.nome}?`)) return;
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
      body: JSON.stringify({ nome: form.nome.value, codigo: form.codigo.value })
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
