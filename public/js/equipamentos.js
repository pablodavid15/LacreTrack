// Formulário de equipamentos: valida códigos, seleciona mídias e controla câmera.
const form = document.querySelector('#equipamento-form');
const modeloSelect = document.querySelector('#modelo-select');
const clienteSelect = document.querySelector('#cliente-select');
const conjuntoSelect = document.querySelector('#conjunto-select');
const caixaField = document.querySelector('#caixa-comando-field');
const mecanicaField = document.querySelector('#parte-mecanica-field');
const painelField = document.querySelector('#painel-eletrico-field');
const caixaSensorField = document.querySelector('#caixa-sensor-field');
const sensorField = document.querySelector('#sensor-field');
const mensagem = document.querySelector('#mensagem');
const partesSection = document.querySelector('#partes-section');
const mediaPreview = document.querySelector('#media-preview');
const fotoCaixaBox = document.querySelector('#foto-caixa-box');
const fotoMecanicaBox = document.querySelector('#foto-mecanica-box');
const fotoPainelBox = document.querySelector('#foto-painel-box');
const fotoCaixaSensorBox = document.querySelector('#foto-caixa-sensor-box');
const fotoSensorBox = document.querySelector('#foto-sensor-box');
const submitButton = document.querySelector('#submit-button');
const cancelButton = document.querySelector('#cancel-button');
const detalhesDialog = document.querySelector('#detalhes-dialog');
const detalhesContent = document.querySelector('#detalhes-content');
const cameraDialog = document.querySelector('#camera-dialog');
const cameraVideo = document.querySelector('#camera-video');
const cameraTitle = document.querySelector('#camera-title');
const cameraStatus = document.querySelector('#camera-status');
const cameraAction = document.querySelector('#camera-action');
let cameraStream = null;
let cameraRecorder = null;
let cameraChunks = [];
let cameraTarget = null;
let cameraMode = null;
let editandoId = null;
const midiasExistentes = {};

function mostrarMensagem(texto, tipo = 'success') {
  mensagem.textContent = texto;
  mensagem.className = `message ${tipo}`;
  document.querySelectorAll('.code-field-error').forEach((campo) => campo.classList.remove('code-field-error'));
  if (tipo === 'error' && texto.includes('Código')) {
    const codigo = texto.match(/\b\d{6}\b/)?.[0];
    if (codigo) {
      form.querySelectorAll('input[inputmode="numeric"]').forEach((campo) => {
        campo.classList.toggle('code-field-error', campo.value.trim() === codigo);
      });
    }
  }
}

async function requisicao(url, opcoes) {
  const resposta = await fetch(url, opcoes);
  const dados = await resposta.json();
  if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível concluir a operação.');
  return dados;
}

async function carregarModelos() {
  const modelos = await requisicao('/api/equipamentos/modelos');
  modelos.forEach((modelo) => {
    const option = document.createElement('option');
    option.value = modelo.id;
    option.textContent = modelo.nome;
    option.dataset.caixa = modelo.temCaixaComando ? '1' : '0';
    option.dataset.mecanica = modelo.temParteMecanica ? '1' : '0';
    option.dataset.painel = modelo.temPainelEletrico ? '1' : '0';
    option.dataset.caixaSensor = modelo.temCaixaSensor ? '1' : '0';
    option.dataset.sensor = modelo.temSensor ? '1' : '0';
    modeloSelect.appendChild(option);
  });
}

async function carregarClientes() {
  const clientes = await requisicao('/api/equipamentos/clientes');
  clientes.forEach((cliente) => {
    const option = document.createElement('option');
    option.value = cliente.id;
    option.textContent = `${cliente.nome} (${cliente.codigo})`;
    clienteSelect.appendChild(option);
  });
}

async function carregarConjuntos(clienteId, conjuntoSelecionado = '') {
  conjuntoSelect.innerHTML = '<option value="">Selecione o conjunto</option>';
  conjuntoSelect.disabled = !clienteId;
  if (!clienteId) return;
  const conjuntos = await requisicao(`/api/equipamentos/clientes/${clienteId}/conjuntos`);
  conjuntos.forEach((conjunto) => {
    const option = document.createElement('option');
    option.value = conjunto.id;
    option.textContent = `${conjunto.codigo}${conjunto.nome ? ` - ${conjunto.nome}` : ''}`;
    conjuntoSelect.appendChild(option);
  });
  conjuntoSelect.value = conjuntoSelecionado;
}

async function carregarEdicao() {
  const id = new URLSearchParams(window.location.search).get('editar');
  if (!id) return;
  const equipamento = await requisicao(`/api/equipamentos/${id}`);
  editandoId = equipamento.id;
  clienteSelect.value = equipamento.clienteId || '';
  await carregarConjuntos(equipamento.clienteId, equipamento.conjuntoId);
  modeloSelect.value = equipamento.modeloId;
  form.caixaComando.value = equipamento.caixaComando || '';
  form.parteMecanica.value = equipamento.parteMecanica || '';
  form.painelEletrico.value = equipamento.painelEletrico || '';
  form.caixaSensor.value = equipamento.caixaSensor || '';
  form.sensor.value = equipamento.sensor || '';
  form.observacoes.value = equipamento.observacoes || '';
  Object.assign(midiasExistentes, {
    fotoCaixa: equipamento.fotoCaixaUrl,
    fotoMecanica: equipamento.fotoMecanicaUrl,
    fotoPainel: equipamento.fotoPainelUrl,
    fotoCaixaSensor: equipamento.fotoCaixaSensorUrl,
    fotoSensor: equipamento.fotoSensorUrl,
    video: equipamento.videoUrl
  });
  atualizarCampos();
  mostrarPreview();
  submitButton.textContent = 'Salvar alterações';
  cancelButton.classList.remove('hidden');
}

function atualizarCampos() {
  const option = modeloSelect.selectedOptions[0];
  caixaField.classList.toggle('hidden', option?.dataset.caixa !== '1');
  mecanicaField.classList.toggle('hidden', option?.dataset.mecanica !== '1');
  painelField.classList.toggle('hidden', option?.dataset.painel !== '1');
  caixaSensorField.classList.toggle('hidden', option?.dataset.caixaSensor !== '1');
  sensorField.classList.toggle('hidden', option?.dataset.sensor !== '1');
  const temPartes = ['caixa', 'mecanica', 'painel', 'caixaSensor', 'sensor']
    .some((parte) => option?.dataset[parte] === '1');
  partesSection.classList.toggle('hidden', !temPartes);
  fotoCaixaBox.classList.toggle('hidden', option?.dataset.caixa !== '1');
  fotoMecanicaBox.classList.toggle('hidden', option?.dataset.mecanica !== '1');
  fotoPainelBox.classList.toggle('hidden', option?.dataset.painel !== '1');
  fotoCaixaSensorBox.classList.toggle('hidden', option?.dataset.caixaSensor !== '1');
  fotoSensorBox.classList.toggle('hidden', option?.dataset.sensor !== '1');
}

function cancelarEdicao() {
  editandoId = null;
  form.reset();
  atualizarCampos();
  submitButton.textContent = 'Cadastrar equipamento';
  cancelButton.classList.add('hidden');
  Object.keys(midiasExistentes).forEach((chave) => delete midiasExistentes[chave]);
}

function visualizarEquipamento(equipamento) {
  const codigos = [
    equipamento.caixaComando ? `Caixa de comando: ${equipamento.caixaComando}` : '',
    equipamento.parteMecanica ? `Parte mecânica: ${equipamento.parteMecanica}` : ''
  ].filter(Boolean).join('<br>');
  detalhesContent.innerHTML = `<h2>${equipamento.modelo}</h2><p>${codigos || 'Sem códigos de partes'}</p><p>${equipamento.observacoes || 'Sem observações.'}</p>`;
  detalhesDialog.showModal();
}

function mostrarPreview() {
  mediaPreview.innerHTML = '';
  const midias = [
    ['foto da caixa', 'fotoCaixa', 'foto-caixa-input', false],
    ['foto mecânica', 'fotoMecanica', 'foto-mecanica-input', false],
    ['foto do painel', 'fotoPainel', 'foto-painel-input', false],
    ['foto da caixa do MCC', 'fotoCaixaSensor', 'foto-caixa-sensor-input', false],
    ['foto do sensor', 'fotoSensor', 'foto-sensor-input', false],
    ['vídeo do conjunto completo', 'video', 'video-input', true]
  ];
  midias.forEach(([tipo, chave, id, eVideo]) => {
    const arquivo = document.querySelector(`#${id}`).files[0];
    const url = arquivo ? URL.createObjectURL(arquivo) : midiasExistentes[chave];
    if (!url) return;
    const cartao = document.createElement('div');
    cartao.className = 'media-preview-item';
    const elemento = document.createElement(eVideo ? 'video' : 'img');
    elemento.src = url;
    if (eVideo) elemento.controls = true;
    elemento.alt = `Pré-visualização do ${tipo}`;
    const legenda = document.createElement('span');
    legenda.textContent = arquivo ? `${tipo} selecionado` : tipo;
    const remover = document.createElement('button');
    remover.type = 'button';
    remover.className = 'secondary media-remove';
    remover.textContent = 'Remover';
    remover.onclick = () => {
      document.querySelector(`#${id}`).value = '';
      delete midiasExistentes[chave];
      let campo = form.querySelector(`[name="remover${chave[0].toUpperCase()}${chave.slice(1)}"]`);
      if (!campo) {
        campo = document.createElement('input');
        campo.type = 'hidden';
        campo.name = `remover${chave[0].toUpperCase()}${chave.slice(1)}`;
        form.appendChild(campo);
      }
      campo.value = '1';
      cartao.remove();
    };
    const acoes = document.createElement('div');
    acoes.className = 'media-preview-actions';
    const abrir = document.createElement('a');
    abrir.href = url;
    abrir.target = '_blank';
    abrir.rel = 'noreferrer';
    abrir.className = 'secondary media-action';
    abrir.textContent = 'Abrir';
    const baixar = document.createElement('a');
    baixar.href = url;
    baixar.download = arquivo?.name || `${chave}.${eVideo ? 'mp4' : 'jpg'}`;
    baixar.className = 'secondary media-action';
    baixar.textContent = 'Baixar';
    acoes.append(abrir, baixar, remover);
    cartao.append(elemento, legenda, acoes);
    mediaPreview.appendChild(cartao);
  });
}

function definirArquivo(inputId, blob, nome) {
  const input = document.querySelector(`#${inputId}`);
  const arquivo = new File([blob], nome, { type: blob.type });
  const transferencia = new DataTransfer();
  transferencia.items.add(arquivo);
  input.files = transferencia.files;
  mostrarPreview();
}

function pararCamera() {
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  cameraVideo.srcObject = null;
  cameraRecorder = null;
  cameraChunks = [];
}

async function abrirCamera(modo, alvo) {
  const abrirSeletorCamera = () => {
    const input = document.querySelector(`#${alvo}`);
    input.setAttribute('capture', 'environment');
    mostrarMensagem('A câmera ao vivo exige HTTPS. Abrindo a câmera do celular pelo seletor de arquivos.', 'success');
    input.click();
    input.addEventListener('change', () => input.removeAttribute('capture'), { once: true });
  };
  if (!navigator.mediaDevices?.getUserMedia) {
    abrirSeletorCamera();
    return;
  }
  cameraMode = modo;
  cameraTarget = alvo;
  cameraAction.disabled = false;
  cameraTitle.textContent = modo === 'photo' ? 'Capturar foto' : 'Gravar vídeo';
  cameraAction.textContent = modo === 'photo' ? 'Capturar foto' : 'Iniciar gravação';
  cameraStatus.textContent = 'Permita o acesso à câmera quando solicitado.';
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia(
      modo === 'photo' ? { video: { facingMode: { ideal: 'environment' } }, audio: false } : { video: { facingMode: { ideal: 'environment' } }, audio: true }
    );
    cameraVideo.srcObject = cameraStream;
    cameraDialog.showModal();
  } catch (error) {
    pararCamera();
    if (error.name === 'SecurityError') {
      abrirSeletorCamera();
      return;
    }
    mostrarMensagem(`Não foi possível acessar a câmera: ${error.message}`, 'error');
  }
}

function capturarFoto() {
  const canvas = document.createElement('canvas');
  canvas.width = cameraVideo.videoWidth;
  canvas.height = cameraVideo.videoHeight;
  canvas.getContext('2d').drawImage(cameraVideo, 0, 0);
  canvas.toBlob((blob) => {
    if (!blob) {
      mostrarMensagem('Não foi possível capturar a foto.', 'error');
      return;
    }
    definirArquivo(cameraTarget, blob, `${cameraTarget}-${Date.now()}.jpg`);
    cameraDialog.close();
    pararCamera();
  }, 'image/jpeg', 0.9);
}

function iniciarGravacao() {
  if (!cameraRecorder) {
    if (!window.MediaRecorder) {
      mostrarMensagem('Este navegador não suporta gravação de vídeo.', 'error');
      return;
    }
    const tipo = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(MediaRecorder.isTypeSupported);
    if (!tipo) {
      mostrarMensagem('Este navegador não suporta gravação de vídeo.', 'error');
      return;
    }
    cameraChunks = [];
    cameraRecorder = new MediaRecorder(cameraStream, { mimeType: tipo });
    cameraRecorder.ondataavailable = (event) => {
      if (event.data.size) cameraChunks.push(event.data);
    };
    cameraRecorder.onstop = () => {
      definirArquivo(cameraTarget, new Blob(cameraChunks, { type: tipo }), `video-${Date.now()}.webm`);
      cameraDialog.close();
      pararCamera();
    };
    cameraRecorder.start();
    cameraAction.textContent = 'Parar gravação';
    cameraStatus.textContent = 'Gravando... clique em "Parar gravação" para finalizar.';
    return;
  }
  cameraRecorder.stop();
  cameraStatus.textContent = 'Processando vídeo...';
  cameraAction.disabled = true;
}

form.onsubmit = async (event) => {
  event.preventDefault();
  if (!form.checkValidity()) {
    form.reportValidity();
    return;
  }
  submitButton.disabled = true;
  submitButton.textContent = 'Salvando...';
  const estavaEditando = Boolean(editandoId);
  try {
    await requisicao(editandoId ? `/api/equipamentos/${editandoId}` : '/api/equipamentos', {
      method: editandoId ? 'PUT' : 'POST',
      body: new FormData(form)
    });
    cancelarEdicao();
    atualizarCampos();
    mostrarPreview();
    mostrarMensagem(estavaEditando ? 'Equipamento atualizado com sucesso.' : 'Equipamento cadastrado com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = 'Cadastrar equipamento';
  }
};

cancelButton.onclick = cancelarEdicao;
detalhesDialog.querySelector('.dialog-close').onclick = () => detalhesDialog.close();
modeloSelect.onchange = atualizarCampos;
clienteSelect.onchange = () => carregarConjuntos(clienteSelect.value).catch((error) => mostrarMensagem(error.message, 'error'));
document.querySelector('#foto-caixa-input').onchange = mostrarPreview;
document.querySelector('#foto-mecanica-input').onchange = mostrarPreview;
document.querySelector('#foto-painel-input').onchange = mostrarPreview;
document.querySelector('#foto-caixa-sensor-input').onchange = mostrarPreview;
document.querySelector('#foto-sensor-input').onchange = mostrarPreview;
document.querySelector('#video-input').onchange = mostrarPreview;
document.querySelectorAll('.camera-button').forEach((button) => {
  button.onclick = () => abrirCamera(button.dataset.cameraMode, button.dataset.cameraTarget);
});
cameraAction.onclick = () => (cameraMode === 'photo' ? capturarFoto() : iniciarGravacao());
document.querySelector('#camera-cancel').onclick = () => {
  cameraDialog.close();
  pararCamera();
};
document.querySelector('#camera-close').onclick = () => {
  cameraDialog.close();
  pararCamera();
};
cameraDialog.addEventListener('cancel', pararCamera);
Promise.all([carregarModelos(), carregarClientes()])
  .then(carregarEdicao)
  .catch((error) => mostrarMensagem(error.message, 'error'));
