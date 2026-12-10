// Tela de modelos: define quais partes cada tipo de equipamento possui.
// Todas as partes (inclusive as que já existiam antes) são cadastros normais:
// podem ser criadas, renomeadas e excluídas pelo botão "Gerenciar partes".
const form = document.querySelector('#modelo-form');
const lista = document.querySelector('#modelos-list');
const status = document.querySelector('#status');
const mensagem = document.querySelector('#mensagem');
const submit = document.querySelector('#modelo-submit');
const cancel = document.querySelector('#modelo-cancel');
const formularioModal = transformarFormularioEmModal(form, 'Modelo genérico', 'Novo modelo');
document.querySelector('.model-context-intro').append(formularioModal.abrir);
const opcoesPartes = document.querySelector('#partes-opcoes');
const vazioPartes = document.querySelector('#partes-vazio');
const botaoGerenciar = document.querySelector('#gerenciar-partes');
const parteForm = document.querySelector('#parte-form');
const parteSubmit = document.querySelector('#parte-submit');
const parteCancel = document.querySelector('#parte-cancel');
const listaPartes = document.querySelector('#partes-list');
const partesStatus = document.querySelector('#partes-status');
const parteModal = transformarFormularioEmModal(parteForm, 'Parte', 'Nova parte');
document.querySelector('#parts-list-card .list-heading').append(parteModal.abrir);
let partes = [];
let editandoParteId = null;
let editandoId = null;

function mostrarMensagem(texto, tipo = 'success') {
  mensagem.textContent = texto;
  mensagem.className = `message ${tipo}`;
}

const requisicao = (url, opcoes) => window.Rede.requisicao(url, opcoes);

const enviarJson = (metodo, corpo) => ({
  method: metodo,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(corpo)
});

function usoDaParte(parte) {
  return `${parte.modelos} modelo(s) · ${parte.equipamentos} equipamento(s)`;
}

// ───────────── Modelos ─────────────
async function carregarModelos() {
  const modelos = await requisicao('/api/equipamentos/modelos');
  document.querySelector('#model-total').textContent = modelos.length;
  status.textContent = `${modelos.length} modelo(s) cadastrado(s).`;
  lista.innerHTML = '';
  modelos.forEach((modelo) => {
    const item = document.createElement('article');
    item.className = 'equipment-item';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    const nomesPartes = modelo.partes.map((parte) => parte.nome.toLowerCase()).join(', ') || 'sem partes definidas';
    const texto = document.createElement('span');
    texto.textContent = `${modelo.nome} (${nomesPartes})`;
    item.append(texto);
    item.onclick = () => abrirInfoModal({
      titulo: modelo.nome,
      campos: [['Partes disponíveis', nomesPartes]],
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
  const ids = new Set(modelo.partes.map((parte) => parte.id));
  opcoesPartes.querySelectorAll('input').forEach((check) => { check.checked = ids.has(Number(check.dataset.parteId)); });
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
    await carregarPartes();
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
    partes: [...opcoesPartes.querySelectorAll('input:checked')].map((check) => Number(check.dataset.parteId))
  };
  try {
    await requisicao(editandoId ? `/api/equipamentos/modelos/${editandoId}` : '/api/equipamentos/modelos', enviarJson(editandoId ? 'PUT' : 'POST', dados));
    cancelarEdicao();
    await carregarPartes();
    await carregarModelos();
    mostrarMensagem(estavaEditando ? 'Modelo atualizado com sucesso.' : 'Modelo cadastrado com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
};

// ───────────── Partes ─────────────
// Redesenha os checkboxes do modelo mantendo o que já estava marcado.
function renderizarOpcoesDePartes(marcarIds = []) {
  const marcadas = new Set([
    ...[...opcoesPartes.querySelectorAll('input:checked')].map((check) => Number(check.dataset.parteId)),
    ...marcarIds
  ]);
  opcoesPartes.replaceChildren();
  vazioPartes.classList.toggle('hidden', partes.length > 0);
  partes.forEach((parte) => {
    const rotulo = document.createElement('label');
    rotulo.className = 'check';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.dataset.parteId = parte.id;
    check.checked = marcadas.has(parte.id);
    rotulo.append(check, ` ${parte.nome}`);
    opcoesPartes.appendChild(rotulo);
  });
}

async function carregarPartes(marcarIds = []) {
  partes = await requisicao('/api/equipamentos/partes');
  document.querySelector('#part-total').textContent = partes.length;
  partesStatus.textContent = `${partes.length} parte(s) cadastrada(s).`;
  listaPartes.innerHTML = '';
  if (!partes.length) listaPartes.innerHTML = '<div class="empty-state">Nenhuma parte cadastrada. Use “Nova parte” para criar a primeira.</div>';
  partes.forEach((parte) => {
    const item = document.createElement('article');
    item.className = 'equipment-item';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    const texto = document.createElement('span');
    texto.textContent = `${parte.nome} (${usoDaParte(parte)})`;
    item.append(texto);
    item.onclick = () => abrirInfoModal({
      titulo: parte.nome,
      campos: [['Usada em', usoDaParte(parte)]],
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
  renderizarOpcoesDePartes(marcarIds);
  renderizarGerenciador();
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
  if (!window.confirm(aviso)) return false;
  try {
    await requisicao(`/api/equipamentos/partes/${parte.id}${parte.equipamentos ? '?forcar=1' : ''}`, { method: 'DELETE' });
    await carregarPartes();
    await carregarModelos();
    mostrarMensagem('Parte excluída com sucesso.');
    return true;
  } catch (error) {
    mostrarMensagem(error.message, 'error');
    return false;
  }
}

parteForm.onsubmit = async (event) => {
  event.preventDefault();
  const estavaEditando = Boolean(editandoParteId);
  try {
    await requisicao(editandoParteId ? `/api/equipamentos/partes/${editandoParteId}` : '/api/equipamentos/partes', enviarJson(editandoParteId ? 'PUT' : 'POST', { nome: parteForm.nome.value }));
    cancelarEdicaoParte();
    await carregarPartes();
    await carregarModelos();
    mostrarMensagem(estavaEditando ? 'Parte atualizada com sucesso.' : 'Parte cadastrada com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
};

// ───────────── Janela "Gerenciar partes" ─────────────
// Aparece dentro do cadastro de modelo: lista todas as partes com Editar e Excluir
// e permite criar uma nova sem sair do formulário.
const gerenciador = document.createElement('dialog');
gerenciador.className = 'form-dialog parts-manager';
gerenciador.innerHTML = `
  <div class="form-dialog-header"><h2>Partes cadastradas</h2><button type="button" class="dialog-close" aria-label="Fechar">×</button></div>
  <form class="parts-manager-add">
    <input name="nome" required maxlength="60" placeholder="Nome da nova parte (ex.: Sensor de umidade)" aria-label="Nome da nova parte">
    <button type="submit">Adicionar</button>
  </form>
  <p class="parts-manager-message" role="status"></p>
  <div class="parts-manager-list"></div>
`;
document.body.appendChild(gerenciador);
const gerenciadorLista = gerenciador.querySelector('.parts-manager-list');
const gerenciadorMensagem = gerenciador.querySelector('.parts-manager-message');
const gerenciadorForm = gerenciador.querySelector('.parts-manager-add');
let editandoNoGerenciador = null;

function avisoGerenciador(texto, tipo = 'success') {
  gerenciadorMensagem.textContent = texto;
  gerenciadorMensagem.className = `parts-manager-message ${tipo}`;
}

function renderizarGerenciador() {
  gerenciadorLista.replaceChildren();
  if (!partes.length) {
    gerenciadorLista.innerHTML = '<div class="empty-state">Nenhuma parte cadastrada ainda.</div>';
    return;
  }
  partes.forEach((parte) => {
    const linha = document.createElement('div');
    linha.className = 'parts-row';
    if (editandoNoGerenciador === parte.id) {
      const campo = document.createElement('input');
      campo.value = parte.nome;
      campo.maxLength = 60;
      campo.setAttribute('aria-label', `Novo nome para ${parte.nome}`);
      const salvar = criarBotaoLinha('Salvar', 'primary', async () => {
        try {
          await requisicao(`/api/equipamentos/partes/${parte.id}`, enviarJson('PUT', { nome: campo.value }));
          editandoNoGerenciador = null;
          await carregarPartes();
          await carregarModelos();
          avisoGerenciador('Parte atualizada.');
        } catch (error) {
          avisoGerenciador(error.message, 'error');
        }
      });
      const voltar = criarBotaoLinha('Cancelar', 'secondary', () => { editandoNoGerenciador = null; renderizarGerenciador(); });
      campo.onkeydown = (event) => {
        if (event.key === 'Enter') { event.preventDefault(); salvar.click(); }
        if (event.key === 'Escape') { event.stopPropagation(); voltar.click(); }
      };
      linha.append(campo, salvar, voltar);
      gerenciadorLista.appendChild(linha);
      campo.focus();
      campo.select();
      return;
    }
    const info = document.createElement('div');
    info.className = 'parts-row-info';
    const nome = document.createElement('strong');
    nome.textContent = parte.nome;
    const uso = document.createElement('small');
    uso.textContent = usoDaParte(parte);
    info.append(nome, uso);
    const editar = criarBotaoLinha('Editar', 'secondary', () => { editandoNoGerenciador = parte.id; renderizarGerenciador(); });
    const excluir = criarBotaoLinha('Excluir', 'danger', async () => {
      if (await excluirParte(parte)) avisoGerenciador('Parte excluída.');
    });
    linha.append(info, editar, excluir);
    gerenciadorLista.appendChild(linha);
  });
}

function criarBotaoLinha(texto, classe, acao) {
  const botao = document.createElement('button');
  botao.type = 'button';
  botao.className = classe;
  botao.textContent = texto;
  botao.onclick = acao;
  return botao;
}

gerenciadorForm.onsubmit = async (event) => {
  event.preventDefault();
  try {
    const nova = await requisicao('/api/equipamentos/partes', enviarJson('POST', { nome: gerenciadorForm.nome.value }));
    gerenciadorForm.reset();
    // A parte nova já vem marcada no modelo que está sendo criado/editado.
    await carregarPartes([nova.id]);
    avisoGerenciador(`Parte “${nova.nome}” criada e marcada neste modelo.`);
    gerenciadorForm.nome.focus();
  } catch (error) {
    avisoGerenciador(error.message, 'error');
  }
};

function fecharGerenciador() {
  if (gerenciador.open) gerenciador.close();
  editandoNoGerenciador = null;
  avisoGerenciador('');
  carregarModelos().catch(() => {});
}

botaoGerenciar.onclick = () => {
  renderizarGerenciador();
  gerenciador.showModal();
  gerenciadorForm.nome.focus();
};
gerenciador.querySelector('.dialog-close').onclick = fecharGerenciador;
gerenciador.addEventListener('click', (event) => { if (event.target === gerenciador) fecharGerenciador(); });
gerenciador.addEventListener('cancel', (event) => { event.preventDefault(); fecharGerenciador(); });

parteCancel.onclick = cancelarEdicaoParte;
cancel.onclick = cancelarEdicao;
carregarPartes().then(carregarModelos).catch((error) => mostrarMensagem(error.message, 'error'));
