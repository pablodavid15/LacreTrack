// Formulário de equipamentos: valida códigos, seleciona mídias (escolher, arrastar,
// colar ou câmera) e controla a câmera. As partes vêm do modelo escolhido: não existe
// nenhuma parte fixa no código.
const form = document.querySelector('#equipamento-form');
const modeloSelect = document.querySelector('#modelo-select');
const clienteSelect = document.querySelector('#cliente-select');
const conjuntoSelect = document.querySelector('#conjunto-select');
const mensagem = document.querySelector('#mensagem');
const partesSection = document.querySelector('#partes-section');
const partesIncluidas = document.querySelector('#partes-incluidas');
const checksContainer = document.querySelector('#partes-incluidas-lista');
const camposContainer = document.querySelector('#partes-campos');
const fotosContainer = document.querySelector('#partes-fotos');
const mediaSection = document.querySelector('#media-section');
const videoBox = document.querySelector('#video-box');
const videoInput = document.querySelector('#video-input');
const temVideo = document.querySelector('#tem-video');
const mediaPreview = document.querySelector('#media-preview');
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
// Limite de cada arquivo (vem do servidor: MAX_UPLOAD_MB no .env).
let limiteUploadMb = 200;
const midiasExistentes = {};

// Partes do modelo escolhido, com seus campos na tela: { parte, check, campo, entrada, caixa, input }.
let partesNaTela = [];
let modeloRenderizadoId = '';
// Destinos de arrastar/colar: { tipo: 'photo' | 'video', caixa, input }.
const destinos = [];
let destinoAtivo = null;

function atualizarLimites() {
  document.querySelectorAll('.upload-limit').forEach((texto) => {
    texto.textContent = `${texto.dataset.formatos} · até ${limiteUploadMb} MB`;
  });
}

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
    option.dataset.partes = JSON.stringify(modelo.partes || []);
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
  renderizarPartes();
  form.nome.value = equipamento.nome || '';
  form.observacoes.value = equipamento.observacoes || '';
  // Partes com código cadastrado ficam marcadas; as demais não fazem parte deste equipamento.
  const salvas = new Map((equipamento.partes || []).map((parte) => [parte.parteId, parte]));
  partesNaTela.forEach(({ parte, check, entrada }) => {
    const salva = salvas.get(parte.id);
    check.checked = salvas.size === 0 || Boolean(salva);
    entrada.value = salva?.codigo || '';
    if (salva?.fotoUrl) midiasExistentes[`fotoParte_${parte.id}`] = salva.fotoUrl;
  });
  midiasExistentes.video = equipamento.videoUrl;
  temVideo.checked = Boolean(equipamento.videoUrl);
  atualizarCampos();
  atualizarVideo();
  submitButton.textContent = 'Salvar alterações';
  cancelButton.classList.remove('hidden');
}

function aoAlterarParte(item) {
  // Parte desmarcada: descarta a foto escolhida para ela.
  if (!item.check.checked) item.input.value = '';
  atualizarCampos();
  mostrarPreview();
}

// Cria, para o modelo escolhido, o checkbox, o campo de código e a caixa de foto de cada
// parte. Só refaz quando o modelo muda (preserva o que foi digitado).
function renderizarPartes() {
  const option = modeloSelect.selectedOptions[0];
  const modeloId = option?.value || '';
  if (modeloId === modeloRenderizadoId) return;
  modeloRenderizadoId = modeloId;
  checksContainer.replaceChildren();
  camposContainer.replaceChildren();
  fotosContainer.replaceChildren();
  partesNaTela.forEach((item) => {
    const posicao = destinos.findIndex((destino) => destino.caixa === item.caixa);
    if (posicao >= 0) destinos.splice(posicao, 1);
  });
  if (destinoAtivo && !destinos.includes(destinoAtivo) && destinoAtivo.tipo === 'photo') definirDestinoAtivo(null);
  partesNaTela = [];

  let partes = [];
  try {
    partes = JSON.parse(option?.dataset.partes || '[]');
  } catch {
    partes = [];
  }
  partes.forEach((parte) => {
    const inputFotoId = `foto-parte-${parte.id}-input`;
    const item = { parte };

    const rotuloCheck = document.createElement('label');
    rotuloCheck.className = 'check';
    item.check = document.createElement('input');
    item.check.type = 'checkbox';
    item.check.checked = true;
    item.check.onchange = () => aoAlterarParte(item);
    rotuloCheck.append(item.check, ` ${parte.nome}`);
    checksContainer.appendChild(rotuloCheck);

    item.campo = document.createElement('label');
    item.campo.className = 'conditional';
    item.campo.append(`Código de ${parte.nome}`);
    item.entrada = document.createElement('input');
    item.entrada.name = `parteCodigo_${parte.id}`;
    item.entrada.setAttribute('inputmode', 'numeric');
    item.entrada.setAttribute('pattern', '[0-9]{6}');
    item.entrada.setAttribute('maxlength', '6');
    item.entrada.placeholder = 'Ex.: 123456';
    const dica = document.createElement('small');
    dica.textContent = 'Use exatamente 6 números.';
    item.campo.append(item.entrada, dica);
    camposContainer.appendChild(item.campo);

    item.caixa = document.createElement('div');
    item.caixa.className = 'upload-box';
    item.caixa.tabIndex = 0;
    const icone = document.createElement('span');
    icone.className = 'upload-icon';
    icone.textContent = '▣';
    const titulo = document.createElement('strong');
    titulo.textContent = `Foto de ${parte.nome}`;
    const limite = document.createElement('small');
    limite.className = 'upload-limit';
    limite.dataset.formatos = 'JPG, PNG ou WEBP';
    limite.textContent = `JPG, PNG ou WEBP · até ${limiteUploadMb} MB`;
    const dicaSolta = document.createElement('small');
    dicaSolta.className = 'drop-hint';
    dicaSolta.textContent = 'Arraste ou cole a foto aqui';
    const seletor = document.createElement('label');
    seletor.className = 'file-picker';
    seletor.htmlFor = inputFotoId;
    seletor.append('Escolher arquivo');
    item.input = document.createElement('input');
    item.input.type = 'file';
    item.input.id = inputFotoId;
    item.input.name = `fotoParte_${parte.id}`;
    item.input.accept = 'image/*';
    item.input.onchange = mostrarPreview;
    seletor.appendChild(item.input);
    const camera = document.createElement('button');
    camera.type = 'button';
    camera.className = 'secondary camera-button';
    camera.textContent = 'Usar câmera';
    camera.onclick = () => abrirCamera('photo', inputFotoId);
    item.caixa.append(icone, titulo, limite, dicaSolta, seletor, camera);
    fotosContainer.appendChild(item.caixa);
    registrarDestino('photo', item.caixa, item.input);

    partesNaTela.push(item);
  });
}

function atualizarCampos() {
  renderizarPartes();
  // A seção aparece com qualquer modelo escolhido (o nome/identificação vale mesmo sem partes).
  partesSection.classList.toggle('hidden', !modeloSelect.value);
  // A escolha só aparece quando o modelo tem mais de uma parte.
  partesIncluidas.classList.toggle('hidden', partesNaTela.length < 2);
  partesNaTela.forEach(({ check, campo, caixa }) => {
    campo.classList.toggle('hidden', !check.checked);
    caixa.classList.toggle('hidden', !check.checked);
  });
}

// "Tem vídeo de teste" desmarcado: esconde a caixa de vídeo e descarta o arquivo escolhido.
// Ao salvar, um vídeo que o equipamento já tinha é removido (ver o envio do formulário).
function atualizarVideo() {
  videoBox.classList.toggle('hidden', !temVideo.checked);
  if (!temVideo.checked) {
    videoInput.value = '';
    videoBox.classList.remove('has-file');
  }
  mostrarPreview();
}

function cancelarEdicao() {
  editandoId = null;
  form.reset();
  atualizarCampos();
  atualizarVideo();
  submitButton.textContent = 'Cadastrar equipamento';
  cancelButton.classList.add('hidden');
  Object.keys(midiasExistentes).forEach((chave) => delete midiasExistentes[chave]);
}

function visualizarEquipamento(equipamento) {
  const codigos = (equipamento.partes || []).map((parte) => `${parte.nome}: ${parte.codigo}`).join('<br>');
  detalhesContent.innerHTML = `<h2>${equipamento.nome || equipamento.modelo}</h2><p>${codigos || 'Sem códigos de partes'}</p><p>${equipamento.observacoes || 'Sem observações.'}</p>`;
  detalhesDialog.showModal();
}

function mostrarPreview() {
  mediaPreview.innerHTML = '';
  const midias = [
    ...partesNaTela.filter(({ check }) => check.checked).map(({ parte, input }) => [`foto de ${parte.nome}`, `fotoParte_${parte.id}`, input, false]),
    ...(temVideo.checked ? [['vídeo do teste do equipamento', 'video', videoInput, true]] : [])
  ];
  midias.forEach(([tipo, chave, input, eVideo]) => {
    const arquivo = input.files[0];
    const url = arquivo ? URL.createObjectURL(arquivo) : midiasExistentes[chave];
    const destino = destinos.find((item) => item.input === input);
    destino?.caixa.classList.toggle('has-file', Boolean(url));
    if (!url) return;
    const cartao = document.createElement('div');
    cartao.className = 'media-preview-item';
    const elemento = document.createElement(eVideo ? 'video' : 'img');
    elemento.src = url;
    if (eVideo) elemento.controls = true;
    elemento.alt = `Pré-visualização da ${tipo}`;
    const legenda = document.createElement('span');
    legenda.textContent = arquivo ? `${tipo} selecionado` : tipo;
    const remover = document.createElement('button');
    remover.type = 'button';
    remover.className = 'secondary media-remove';
    remover.textContent = 'Remover';
    remover.onclick = () => {
      input.value = '';
      delete midiasExistentes[chave];
      const nomeCampo = `remover${chave[0].toUpperCase()}${chave.slice(1)}`;
      let campo = form.querySelector(`[name="${nomeCampo}"]`);
      if (!campo) {
        campo = document.createElement('input');
        campo.type = 'hidden';
        campo.name = nomeCampo;
        form.appendChild(campo);
      }
      campo.value = '1';
      destino?.caixa.classList.remove('has-file');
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
      abrirMediaModal(url, tipo);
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

// ───────────── Arrastar e colar ─────────────
// Cada caixa de foto e a de vídeo aceita arquivos arrastados. Ctrl+V cola uma imagem
// (ou vídeo) na caixa destacada, que é a última em que o mouse passou, foi clicada ou
// recebeu o foco. Vários arquivos soltos de uma vez preenchem as próximas caixas vazias.
function definirDestinoAtivo(destino) {
  destinos.forEach((item) => item.caixa.classList.remove('paste-target'));
  destinoAtivo = destino;
  if (destino) destino.caixa.classList.add('paste-target');
}

function destinoVisivel(destino) {
  return !destino.caixa.classList.contains('hidden');
}

function temArquivoNoDestino(destino) {
  const chave = destino.tipo === 'video' ? 'video' : destino.input.name;
  return Boolean(destino.input.files.length || midiasExistentes[chave]);
}

function temArquivosNoEvento(evento) {
  return [...(evento.dataTransfer?.types || [])].includes('Files');
}

function registrarDestino(tipo, caixa, input) {
  const destino = { tipo, caixa, input };
  destinos.push(destino);
  const ativar = () => definirDestinoAtivo(destino);
  caixa.addEventListener('mouseenter', ativar);
  caixa.addEventListener('focusin', ativar);
  caixa.addEventListener('click', ativar);
  caixa.addEventListener('dragenter', (evento) => {
    if (!temArquivosNoEvento(evento)) return;
    evento.preventDefault();
    caixa.classList.add('drag-over');
  });
  caixa.addEventListener('dragover', (evento) => {
    if (!temArquivosNoEvento(evento)) return;
    evento.preventDefault();
    evento.dataTransfer.dropEffect = 'copy';
    caixa.classList.add('drag-over');
  });
  caixa.addEventListener('dragleave', (evento) => {
    if (!caixa.contains(evento.relatedTarget)) caixa.classList.remove('drag-over');
  });
  caixa.addEventListener('drop', (evento) => {
    if (!temArquivosNoEvento(evento)) return;
    evento.preventDefault();
    evento.stopPropagation();
    caixa.classList.remove('drag-over');
    distribuirArquivos([...evento.dataTransfer.files], destino);
  });
  return destino;
}

function nomeParaArquivoColado(arquivo) {
  if (arquivo.name && !/^image\.\w+$/i.test(arquivo.name)) return arquivo.name;
  const extensao = (arquivo.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '');
  return `colado-${Date.now()}.${extensao}`;
}

function colocarArquivo(destino, arquivo) {
  const transferencia = new DataTransfer();
  transferencia.items.add(new File([arquivo], nomeParaArquivoColado(arquivo), { type: arquivo.type }));
  destino.input.files = transferencia.files;
}

function distribuirArquivos(arquivos, inicial) {
  const fotos = arquivos.filter((arquivo) => arquivo.type.startsWith('image/'));
  const videos = arquivos.filter((arquivo) => arquivo.type.startsWith('video/'));
  const ignorados = arquivos.length - fotos.length - videos.length;
  let aplicados = 0;
  let semLugar = 0;
  let avisoVideoDesligado = false;

  const destinoVideo = destinos.find((destino) => destino.tipo === 'video');
  if (videos.length) {
    if (destinoVisivel(destinoVideo)) {
      colocarArquivo(destinoVideo, videos[0]);
      aplicados += 1;
      semLugar += videos.length - 1;
    } else {
      avisoVideoDesligado = true;
    }
  }

  const caixasFoto = destinos.filter((destino) => destino.tipo === 'photo' && destinoVisivel(destino));
  // Começa pela caixa escolhida (mesmo se já tiver foto: substitui) e segue pelas vazias.
  const fila = [];
  if (inicial?.tipo === 'photo' && destinoVisivel(inicial)) fila.push(inicial);
  caixasFoto.forEach((destino) => {
    if (!fila.includes(destino) && !temArquivoNoDestino(destino)) fila.push(destino);
  });
  fotos.forEach((foto, indice) => {
    if (fila[indice]) {
      colocarArquivo(fila[indice], foto);
      aplicados += 1;
    } else {
      semLugar += 1;
    }
  });

  mostrarPreview();
  const avisos = [];
  if (semLugar) avisos.push(`${semLugar} arquivo(s) sem caixa livre`);
  if (avisoVideoDesligado) avisos.push('vídeo ignorado: marque “Este equipamento tem vídeo de teste” para usar vídeo');
  if (ignorados) avisos.push(`${ignorados} arquivo(s) ignorado(s) (use imagens ou vídeos)`);
  if (!aplicados) {
    mostrarMensagem(
      !caixasFoto.length && fotos.length
        ? 'Escolha o modelo (e as partes) antes de adicionar fotos.'
        : `Nenhum arquivo adicionado. ${avisos.join('; ')}.`,
      'error'
    );
  } else if (avisos.length) {
    mostrarMensagem(`${aplicados} arquivo(s) adicionado(s); ${avisos.join('; ')}.`, 'error');
  } else {
    mostrarMensagem(`${aplicados} arquivo(s) adicionado(s).`);
  }
}

registrarDestino('video', videoBox, videoInput);

// Soltar na área de registro visual (fora de uma caixa) distribui pelas caixas vazias.
mediaSection.addEventListener('dragover', (evento) => {
  if (temArquivosNoEvento(evento)) evento.preventDefault();
});
mediaSection.addEventListener('drop', (evento) => {
  if (!temArquivosNoEvento(evento)) return;
  evento.preventDefault();
  distribuirArquivos([...evento.dataTransfer.files], null);
});
// Arquivo solto fora da área não pode abrir o navegador por cima do formulário.
['dragover', 'drop'].forEach((tipo) => {
  window.addEventListener(tipo, (evento) => {
    if (temArquivosNoEvento(evento)) evento.preventDefault();
  });
});
document.addEventListener('dragleave', (evento) => {
  if (!evento.relatedTarget) destinos.forEach((destino) => destino.caixa.classList.remove('drag-over'));
});

document.addEventListener('paste', (evento) => {
  const arquivos = [...(evento.clipboardData?.files || [])].filter((arquivo) => /^(image|video)\//.test(arquivo.type));
  if (!arquivos.length || document.querySelector('dialog[open]')) return;
  evento.preventDefault();
  const inicial = destinoAtivo && destinoVisivel(destinoAtivo) ? destinoAtivo : null;
  distribuirArquivos(arquivos, inicial);
});

// ───────────── Câmera ─────────────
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
  if (partesNaTela.length && !partesNaTela.some(({ check }) => check.checked)) {
    mostrarMensagem('Selecione ao menos uma parte do equipamento.', 'error');
    return;
  }
  submitButton.disabled = true;
  submitButton.textContent = 'Salvando...';
  const estavaEditando = Boolean(editandoId);
  try {
    const dados = new FormData(form);
    // Sem vídeo de teste: nada de arquivo novo e o vídeo que existia é removido.
    if (!temVideo.checked) dados.set('removerVideo', '1');
    dados.append('partesIncluidas', JSON.stringify(partesNaTela.filter(({ check }) => check.checked).map(({ parte }) => `parte_${parte.id}`)));
    await requisicao(editandoId ? `/api/equipamentos/${editandoId}` : '/api/equipamentos', {
      method: editandoId ? 'PUT' : 'POST',
      body: dados
    });
    cancelarEdicao();
    mostrarPreview();
    mostrarMensagem(estavaEditando ? 'Equipamento atualizado. Use o botão Telegram em Gerenciar equipamentos para enviar as alterações.' : 'Equipamento cadastrado com sucesso.');
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = editandoId ? 'Salvar alterações' : 'Cadastrar equipamento';
  }
};

cancelButton.onclick = cancelarEdicao;
detalhesDialog.querySelector('.dialog-close').onclick = () => detalhesDialog.close();
modeloSelect.onchange = () => {
  atualizarCampos();
  mostrarPreview();
};
clienteSelect.onchange = () => carregarConjuntos(clienteSelect.value).catch((error) => mostrarMensagem(error.message, 'error'));
videoInput.onchange = mostrarPreview;
temVideo.onchange = atualizarVideo;
document.querySelectorAll('.camera-button[data-camera-target]').forEach((button) => {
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
fetch('/api/status')
  .then((resposta) => resposta.json())
  .then((dados) => {
    if (dados.limiteUploadMb) limiteUploadMb = dados.limiteUploadMb;
    atualizarLimites();
  })
  .catch(() => atualizarLimites());
Promise.all([carregarModelos(), carregarClientes()])
  .then(carregarEdicao)
  .catch((error) => mostrarMensagem(error.message, 'error'));
