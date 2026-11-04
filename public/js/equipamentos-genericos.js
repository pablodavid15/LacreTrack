// Tela de modelos: define quais partes cada tipo de equipamento possui.
const form = document.querySelector('#modelo-form');
const lista = document.querySelector('#modelos-list');
const status = document.querySelector('#status');
const mensagem = document.querySelector('#mensagem');
const submit = document.querySelector('#modelo-submit');
const cancel = document.querySelector('#modelo-cancel');
const painelEletrico = form.temPainelEletrico;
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
    const partes = [
      modelo.temCaixaComando ? 'caixa de comando' : '',
      modelo.temParteMecanica ? 'parte mecânica' : '',
      modelo.temPainelEletrico ? 'painel elétrico' : '',
      modelo.temCaixaSensor ? 'caixa do MCC' : '',
      modelo.temSensor ? 'sensor' : ''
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
    item.append(texto, acoes);
    lista.appendChild(item);
  });
}

function iniciarEdicao(modelo) {
  editandoId = modelo.id;
  form.nome.value = modelo.nome;
  form.temCaixaComando.checked = Boolean(modelo.temCaixaComando);
  form.temParteMecanica.checked = Boolean(modelo.temParteMecanica);
  form.temPainelEletrico.checked = Boolean(modelo.temPainelEletrico);
  submit.textContent = 'Salvar alterações';
  cancel.classList.remove('hidden');
  form.scrollIntoView({ behavior: 'smooth' });
}

function cancelarEdicao() {
  editandoId = null;
  form.reset();
  submit.textContent = 'Cadastrar modelo';
  cancel.classList.add('hidden');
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
    ,temPainelEletrico: painelEletrico.checked
    ,temCaixaSensor: painelEletrico.checked
    ,temSensor: painelEletrico.checked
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

cancel.onclick = cancelarEdicao;
carregarModelos().catch((error) => mostrarMensagem(error.message, 'error'));
