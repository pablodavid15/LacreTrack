// Tela de modelos: define quais partes cada tipo de equipamento possui.
const form = document.querySelector('#modelo-form');
const lista = document.querySelector('#modelos-list');
const status = document.querySelector('#status');
const mensagem = document.querySelector('#mensagem');
const submit = document.querySelector('#modelo-submit');
const cancel = document.querySelector('#modelo-cancel');
const formularioModal = transformarFormularioEmModal(form, 'Modelo genérico', 'Novo modelo');
const opcoesPartes = document.querySelector('#partes-personalizadas-opcoes');
const vazioPartes = document.querySelector('#partes-personalizadas-vazio');
const parteForm = document.querySelector('#parte-form');
const parteSubmit = document.querySelector('#parte-submit');
const parteCancel = document.querySelector('#parte-cancel');
const listaPartes = document.querySelector('#partes-list');
const partesStatus = document.querySelector('#partes-status');
const parteModal = transformarFormularioEmModal(parteForm, 'Parte personalizada', 'Nova parte');
let partes = [];
let editandoParteId = null;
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

async function carregarModelos() {
  const modelos = await requisicao('/api/equipamentos/modelos');
  status.textContent = `${modelos.length} modelo(s) cadastrado(s).`;
  lista.innerHTML = '';
  modelos.forEach((modelo) => {
    const item = document.createElement('article');
    item.className = 'equipment-item';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    const partes = [
      modelo.temCaixaComando ? 'caixa de comando' : '',
      modelo.temParteMecanica ? 'parte mecânica' : '',
      modelo.temPainelEletrico ? 'painel elétrico' : '',
      modelo.temCaixaSensor ? 'caixa do MCC' : '',
      modelo.temSensor ? 'sensor' : '',
      ...(modelo.partesPersonalizadas || []).map((parte) => parte.nome.toLowerCase())
    ].filter(Boolean).join(' e ') || 'sem partes definidas';
    const texto = document.createElement('span');
    texto.textContent = `${modelo.nome} (${partes})`;
    const acoes = document.createElement('div');
    acoes.className = 'item-actions';
    const editar = document.createElement('button');
    editar.className = 'secondary';
    editar.textContent = 'Editar';
    editar.onclick = () => iniciarEdicao(modelo);
    const excluir = document.createElement('button');
    excluir.className = 'danger';
    excluir.textContent = 'Excluir';
    excluir.onclick = () => excluirModelo(modelo);
    acoes.append(editar, excluir);
    item.append(texto);
    item.onclick = () => abrirInfoModal({
      titulo: modelo.nome,
      campos: [['Partes disponíveis', partes]],
      acoes: [
        { nome: 'Editar', classe: 'secondary', aoClicar: () => { fecharInfoModal(); iniciarEdicao(modelo); } },
        { nome: 'Excluir', classe: 'danger', aoClicar: () => { fecharInfoModal(); excluirModelo(modelo); } }
      ]
    });
    item.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        item.click();
      }
    };
    lista.appendChild(item);
  });
}

function iniciarEdicao(modelo) {
  editandoId = modelo.id;
  form.nome.value = modelo.nome;
  form.temCaixaComando.checked = Boolean(modelo.temCaixaComando);
  form.temParteMecanica.checked = Boolean(modelo.temParteMecanica);
  form.temPainelEletrico.checked = Boolean(modelo.temPainelEletrico);
  form.temCaixaSensor.checked = Boolean(modelo.temCaixaSensor);
  form.temSensor.checked = Boolean(modelo.temSensor);
  const idsDoModelo = new Set((modelo.partesPersonalizadas || []).map((parte) => parte.id));
  opcoesPartes.querySelectorAll('input').forEach((check) => { check.checked = idsDoModelo.has(Number(check.dataset.parteId)); });
  submit.textContent = 'Salvar alterações';
  cancel.classList.remove('hidden');
  formularioModal.dialog.showModal();
}

function cancelarEdicao() {
  editandoId = null;
  form.reset();
  submit.textContent = 'Cadastrar modelo';
  cancel.classList.add('hidden');
  formularioModal.fechar();
}

async function excluirModelo(modelo) {
  if (!window.confirm(`Excluir o modelo ${modelo.nome}?`)) return;
  try {
    await requisicao(`/api/equipamentos/modelos/${modelo.id}`, { method: 'DELETE' });
    await carregarModelos();
    mostrarMensagem('Modelo excluído com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

form.onsubmit = async (event) => {
  event.preventDefault();
  const estavaEditando = Boolean(editandoId);
  const dados = {
    nome: form.nome.value,
    temCaixaComando: form.temCaixaComando.checked,
    temParteMecanica: form.temParteMecanica.checked
    ,temPainelEletrico: form.temPainelEletrico.checked
    ,temCaixaSensor: form.temCaixaSensor.checked
    ,temSensor: form.temSensor.checked
    ,partesPersonalizadas: [...opcoesPartes.querySelectorAll('input')]
      .filter((check) => check.checked)
      .map((check) => Number(check.dataset.parteId))
  };
  try {
    await requisicao(editandoId ? `/api/equipamentos/modelos/${editandoId}` : '/api/equipamentos/modelos', {
      method: editandoId ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dados)
    });
    cancelarEdicao();
    await carregarModelos();
    mostrarMensagem(estavaEditando ? 'Modelo atualizado com sucesso.' : 'Modelo cadastrado com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
};

// ───────────── Partes personalizadas ─────────────
function renderizarOpcoesDePartes() {
  opcoesPartes.replaceChildren();
  vazioPartes.classList.toggle('hidden', partes.length > 0);
  partes.forEach((parte) => {
    const rotulo = document.createElement('label');
    rotulo.className = 'check';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.dataset.parteId = parte.id;
    rotulo.append(check, ` ${parte.nome}`);
    opcoesPartes.appendChild(rotulo);
  });
}

async function carregarPartes() {
  partes = await requisicao('/api/equipamentos/partes');
  partesStatus.textContent = `${partes.length} parte(s) personalizada(s).`;
  listaPartes.innerHTML = '';
  partes.forEach((parte) => {
    const uso = `${parte.modelos} modelo(s) · ${parte.equipamentos} equipamento(s)`;
    const item = document.createElement('article');
    item.className = 'equipment-item';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    const texto = document.createElement('span');
    texto.textContent = `${parte.nome} (${uso})`;
    item.append(texto);
    item.onclick = () => abrirInfoModal({
      titulo: parte.nome,
      campos: [['Usada em', uso]],
      acoes: [
        { nome: 'Editar', classe: 'secondary', aoClicar: () => { fecharInfoModal(); iniciarEdicaoParte(parte); } },
        { nome: 'Excluir', classe: 'danger', aoClicar: () => { fecharInfoModal(); excluirParte(parte); } }
      ]
    });
    item.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        item.click();
      }
    };
    listaPartes.appendChild(item);
  });
  renderizarOpcoesDePartes();
}

function iniciarEdicaoParte(parte) {
  editandoParteId = parte.id;
  parteForm.nome.value = parte.nome;
  parteSubmit.textContent = 'Salvar alterações';
  parteCancel.classList.remove('hidden');
  parteModal.dialog.showModal();
}

function cancelarEdicaoParte() {
  editandoParteId = null;
  parteForm.reset();
  parteSubmit.textContent = 'Cadastrar parte';
  parteCancel.classList.add('hidden');
  parteModal.fechar();
}

async function excluirParte(parte) {
  const aviso = parte.equipamentos
    ? `A parte "${parte.nome}" está cadastrada em ${parte.equipamentos} equipamento(s). Excluir remove o código e a foto dela desses equipamentos e a retira dos modelos. Continuar?`
    : `Excluir a parte "${parte.nome}"? Ela também será retirada dos modelos que a usam.`;
  if (!window.confirm(aviso)) return;
  try {
    await requisicao(`/api/equipamentos/partes/${parte.id}${parte.equipamentos ? '?forcar=1' : ''}`, { method: 'DELETE' });
    await carregarPartes();
    await carregarModelos();
    mostrarMensagem('Parte excluída com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

parteForm.onsubmit = async (event) => {
  event.preventDefault();
  const estavaEditando = Boolean(editandoParteId);
  try {
    await requisicao(editandoParteId ? `/api/equipamentos/partes/${editandoParteId}` : '/api/equipamentos/partes', {
      method: editandoParteId ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: parteForm.nome.value })
    });
    cancelarEdicaoParte();
    await carregarPartes();
    await carregarModelos();
    mostrarMensagem(estavaEditando ? 'Parte atualizada com sucesso.' : 'Parte cadastrada com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
};

parteCancel.onclick = cancelarEdicaoParte;
cancel.onclick = cancelarEdicao;
carregarPartes().then(carregarModelos).catch((error) => mostrarMensagem(error.message, 'error'));
