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
const partesIncluidas = document.querySelector('#partes-incluidas');
const checksFixos = [...document.querySelectorAll('[data-parte]')];
const checksPersonalizados = document.querySelector('#partes-incluidas-personalizadas');
const camposPersonalizados = document.querySelector('#partes-personalizadas-campos');
const fotosPersonalizadas = document.querySelector('#partes-personalizadas-fotos');
// Partes criadas pelo usuário que pertencem ao modelo escolhido (campos criados na tela).
let personalizadasNaTela = [];
let modeloPersonalizadoId = '';
// Checkboxes de todas as partes: as padrão (fixas) e as personalizadas do modelo atual.
const todosChecks = () => [...checksFixos, ...personalizadasNaTela.map((item) => item.check)];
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
    option.dataset.personalizadas = JSON.stringify(modelo.partesPersonalizadas || []);
    modeloSelect.appendChild(option);
  });
}

async function carregarClientes() {
  const clientes = await requisicao('/api/equipamentos/clientes');
  clientes.forEach((cliente) => {
    const option = document.createElement('option');
    option.value = cliente.id;
    option.textContent = `${cliente.nome} (${cliente.codigo})${cliente.local ? ` · ${cliente.local}` : ''}`;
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
  renderizarPartesPersonalizadas();
  form.caixaComando.value = equipamento.caixaComando || '';
  form.parteMecanica.value = equipamento.parteMecanica || '';
  form.painelEletrico.value = equipamento.painelEletrico || '';
  form.caixaSensor.value = equipamento.caixaSensor || '';
  form.sensor.value = equipamento.sensor || '';
  form.observacoes.value = equipamento.observacoes || '';
  // Partes com código cadastrado ficam marcadas; as demais não fazem parte deste equipamento.
  const codigosSalvos = {
    caixa: equipamento.caixaComando,
    mecanica: equipamento.parteMecanica,
    painel: equipamento.painelEletrico,
    caixaSensor: equipamento.caixaSensor,
    sensor: equipamento.sensor
  };
  const partesSalvas = new Map((equipamento.partes || []).map((parte) => [`p${parte.parteId}`, parte]));
  const algumCodigo = Object.values(codigosSalvos).some(Boolean) || partesSalvas.size > 0;
  checksFixos.forEach((check) => { check.checked = !algumCodigo || Boolean(codigosSalvos[check.dataset.parte]); });
  personalizadasNaTela.forEach(({ parte, check, entrada }) => {
    const salva = partesSalvas.get(`p${parte.id}`);
    check.checked = !algumCodigo || Boolean(salva);
    entrada.value = salva?.codigo || '';
    if (salva?.fotoUrl) midiasExistentes[`fotoParte_${parte.id}`] = salva.fotoUrl;
  });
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

// Uma parte vale para este equipamento quando o modelo a possui e ela está marcada.
// As partes personalizadas só existem na tela quando pertencem ao modelo escolhido.
function parteAtiva(parte) {
  const check = todosChecks().find((item) => item.dataset.parte === parte);
  if (!check) return false;
  if (check.dataset.personalizada === '1') return check.checked;
  return modeloSelect.selectedOptions[0]?.dataset[parte] === '1' && check.checked;
}

function parteDisponivel(check) {
  return check.dataset.personalizada === '1' || modeloSelect.selectedOptions[0]?.dataset[check.dataset.parte] === '1';
}

function aoAlterarParte(check) {
  // Parte desmarcada: descarta a foto escolhida para ela.
  if (!check.checked) document.querySelector(`#${check.dataset.foto}`).value = '';
  atualizarCampos();
  mostrarPreview();
}

// Cria, para o modelo escolhido, os checkboxes, o campo de código e a caixa de foto
// de cada parte personalizada. Só refaz quando o modelo muda (preserva o que foi digitado).
function renderizarPartesPersonalizadas() {
  const option = modeloSelect.selectedOptions[0];
  const modeloId = option?.value || '';
  if (modeloId === modeloPersonalizadoId) return;
  modeloPersonalizadoId = modeloId;
  checksPersonalizados.replaceChildren();
  camposPersonalizados.replaceChildren();
  fotosPersonalizadas.replaceChildren();
  personalizadasNaTela = [];
  let partes = [];
  try {
    partes = JSON.parse(option?.dataset.personalizadas || '[]');
  } catch {
    partes = [];
  }
  partes.forEach((parte) => {
    const inputFotoId = `foto-parte-${parte.id}-input`;

    const rotuloCheck = document.createElement('label');
    rotuloCheck.className = 'check';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = true;
    check.dataset.parte = `p${parte.id}`;
    check.dataset.chave = `parte_${parte.id}`;
    check.dataset.foto = inputFotoId;
    check.dataset.personalizada = '1';
    check.onchange = () => aoAlterarParte(check);
    rotuloCheck.append(check, ` ${parte.nome}`);
    checksPersonalizados.appendChild(rotuloCheck);

    const campo = document.createElement('label');
    campo.className = 'conditional';
    campo.append(`Código de ${parte.nome}`);
    const entrada = document.createElement('input');
    entrada.name = `parteCodigo_${parte.id}`;
    entrada.setAttribute('inputmode', 'numeric');
    entrada.setAttribute('pattern', '[0-9]{6}');
    entrada.setAttribute('maxlength', '6');
    entrada.placeholder = 'Ex.: 123456';
    const dica = document.createElement('small');
    dica.textContent = 'Use exatamente 6 números.';
    campo.append(entrada, dica);
    camposPersonalizados.appendChild(campo);

    const caixa = document.createElement('div');
    caixa.className = 'upload-box';
    const icone = document.createElement('span');
    icone.className = 'upload-icon';
    icone.textContent = '▣';
    const titulo = document.createElement('strong');
    titulo.textContent = `Foto de ${parte.nome}`;
    const limite = document.createElement('small');
    limite.textContent = 'JPG, PNG ou WEBP · até 50 MB';
    const seletor = document.createElement('label');
    seletor.className = 'file-picker';
    seletor.htmlFor = inputFotoId;
    seletor.append('Escolher arquivo');
    const arquivo = document.createElement('input');
    arquivo.type = 'file';
    arquivo.id = inputFotoId;
    arquivo.name = `fotoParte_${parte.id}`;
    arquivo.accept = 'image/*';
    arquivo.onchange = mostrarPreview;
    seletor.appendChild(arquivo);
    const camera = document.createElement('button');
    camera.type = 'button';
    camera.className = 'secondary camera-button';
    camera.textContent = 'Usar câmera';
    camera.onclick = () => abrirCamera('photo', inputFotoId);
    caixa.append(icone, titulo, limite, seletor, camera);
    fotosPersonalizadas.appendChild(caixa);

    personalizadasNaTela.push({ parte, check, campo, entrada, caixa });
  });
}

function atualizarCampos() {
  renderizarPartesPersonalizadas();
  caixaField.classList.toggle('hidden', !parteAtiva('caixa'));
  mecanicaField.classList.toggle('hidden', !parteAtiva('mecanica'));
  painelField.classList.toggle('hidden', !parteAtiva('painel'));
  caixaSensorField.classList.toggle('hidden', !parteAtiva('caixaSensor'));
  sensorField.classList.toggle('hidden', !parteAtiva('sensor'));
  const disponiveis = todosChecks().filter(parteDisponivel);
  partesSection.classList.toggle('hidden', disponiveis.length === 0);
  // A escolha só aparece quando o modelo tem mais de uma parte.
  partesIncluidas.classList.toggle('hidden', disponiveis.length < 2);
  todosChecks().forEach((check) => {
    check.closest('label').classList.toggle('hidden', !parteDisponivel(check));
  });
  personalizadasNaTela.forEach(({ parte, campo, caixa }) => {
    campo.classList.toggle('hidden', !parteAtiva(`p${parte.id}`));
    caixa.classList.toggle('hidden', !parteAtiva(`p${parte.id}`));
  });
  fotoCaixaBox.classList.toggle('hidden', !parteAtiva('caixa'));
  fotoMecanicaBox.classList.toggle('hidden', !parteAtiva('mecanica'));
  fotoPainelBox.classList.toggle('hidden', !parteAtiva('painel'));
  fotoCaixaSensorBox.classList.toggle('hidden', !parteAtiva('caixaSensor'));
  fotoSensorBox.classList.toggle('hidden', !parteAtiva('sensor'));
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
    ['vídeo do teste do equipamento', 'video', 'video-input', true]
  ];
  const parteDaFoto = { fotoCaixa: 'caixa', fotoMecanica: 'mecanica', fotoPainel: 'painel', fotoCaixaSensor: 'caixaSensor', fotoSensor: 'sensor' };
  personalizadasNaTela.forEach(({ parte }) => {
    midias.splice(midias.length - 1, 0, [`foto de ${parte.nome}`, `fotoParte_${parte.id}`, `foto-parte-${parte.id}-input`, false]);
    parteDaFoto[`fotoParte_${parte.id}`] = `p${parte.id}`;
  });
  midias.forEach(([tipo, chave, id, eVideo]) => {
    if (parteDaFoto[chave] && !parteAtiva(parteDaFoto[chave])) return;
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
    abrir.className = 'secondary media-action';
    abrir.textContent = 'Abrir';
    abrir.onclick = (event) => {
      event.preventDefault();
      abrirMediaModal(url, chave);
    };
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
  const modeloAtual = modeloSelect.selectedOptions[0];
  const disponiveis = todosChecks().filter(parteDisponivel);
  if (disponiveis.length && !disponiveis.some((check) => check.checked)) {
    mostrarMensagem('Selecione ao menos uma parte do equipamento.', 'error');
    return;
  }
  submitButton.disabled = true;
  submitButton.textContent = 'Salvando...';
  const estavaEditando = Boolean(editandoId);
  try {
    const dados = new FormData(form);
    dados.append('partesIncluidas', JSON.stringify(disponiveis.filter((check) => check.checked).map((check) => check.dataset.chave)));
    await requisicao(editandoId ? `/api/equipamentos/${editandoId}` : '/api/equipamentos', {
      method: editandoId ? 'PUT' : 'POST',
      body: dados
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
modeloSelect.onchange = () => {
  // Ao trocar de modelo, todas as partes dele voltam marcadas.
  checksFixos.forEach((check) => { check.checked = true; });
  atualizarCampos();
  mostrarPreview();
};
checksFixos.forEach((check) => {
  check.onchange = () => aoAlterarParte(check);
});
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
