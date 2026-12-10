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
const resumoCadastro = {
  status: document.querySelector('#resumo-status'),
  cliente: document.querySelector('#resumo-cliente'),
  conjunto: document.querySelector('#resumo-conjunto'),
  modelo: document.querySelector('#resumo-modelo'),
  identificacao: document.querySelector('#resumo-identificacao'),
  fotos: document.querySelector('#resumo-fotos'),
  video: document.querySelector('#resumo-video')
};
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

function atualizarResumoCadastro() {
  if (!resumoCadastro.status) return;
  const textoSelecionado = (seletor, vazio) => seletor.value
    ? (seletor.selectedOptions[0]?.textContent.trim() || vazio)
    : vazio;
  const cliente = textoSelecionado(clienteSelect, 'Não selecionado');
  const conjunto = textoSelecionado(conjuntoSelect, 'Não selecionado');
  const modelo = textoSelecionado(modeloSelect, 'Não selecionado');
  const nomeProprio = document.querySelector('#nome-input')?.value.trim();
  const fotos = partesNaTela.filter(({ parte, check, input }) => check.checked
    && (input.files[0] || midiasExistentes[`fotoParte_${parte.id}`])).length;
  const temArquivoVideo = temVideo.checked && Boolean(videoInput.files[0] || midiasExistentes.video);
  const etapasIdentificadas = [clienteSelect.value, conjuntoSelect.value, modeloSelect.value].filter(Boolean).length;

  resumoCadastro.cliente.textContent = cliente;
  resumoCadastro.conjunto.textContent = conjunto;
  resumoCadastro.modelo.textContent = modelo;
  resumoCadastro.identificacao.textContent = nomeProprio || (modeloSelect.value ? 'Igual ao modelo' : 'Nome do modelo');
  resumoCadastro.fotos.textContent = fotos;
  resumoCadastro.video.textContent = !temVideo.checked ? 'Não necessário' : (temArquivoVideo ? 'Selecionado' : 'Aguardando');
  resumoCadastro.status.textContent = etapasIdentificadas === 3
    ? (editandoId ? `Editando equipamento #${editandoId}` : 'Identificação pronta para continuar')
    : `${etapasIdentificadas} de 3 campos principais preenchidos`;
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
  versaoEdicao = equipamento.versao;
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
  // Arquivos que sumiram do servidor (apagados/movidos): avisa qual e não mostra imagem quebrada.
  if (equipamento.ausentes?.length) {
    equipamento.ausentes.forEach((item) => delete midiasExistentes[item.campo]);
    mostrarMensagem(`Atenção: estes arquivos não existem mais no servidor: ${equipamento.ausentes.map((item) => item.rotulo).join(', ')}. Escolha-os de novo e salve para repor.`, 'error');
  }
  if (equipamento.videoPendente) {
    mostrarMensagem(`O vídeo deste equipamento ainda está sendo enviado (${equipamento.videoPendente.concluidos} de ${equipamento.videoPendente.blocosTotal} blocos). Ele se anexa sozinho ao terminar.`, 'success');
  }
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
  atualizarResumoCadastro();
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
  versaoEdicao = null;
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
  agendarTarefasDoFormulario();
  mediaPreview.innerHTML = '';
  const midias = [
    ...partesNaTela.filter(({ check }) => check.checked).map(({ parte, input }) => [`foto de ${parte.nome}`, `fotoParte_${parte.id}`, input, false]),
    ...(temVideo.checked ? [['vídeo do teste do equipamento', 'video', videoInput, true]] : [])
  ];
  const midiasDisponiveis = midias.filter(([, chave, input]) => input.files[0] || midiasExistentes[chave]);
  if (midiasDisponiveis.length) {
    const cabecalho = document.createElement('div');
    cabecalho.className = 'media-preview-heading';
    const titulo = document.createElement('strong');
    titulo.textContent = 'Arquivos selecionados';
    const quantidade = document.createElement('span');
    quantidade.textContent = `${midiasDisponiveis.length} ${midiasDisponiveis.length === 1 ? 'arquivo' : 'arquivos'}`;
    cabecalho.append(titulo, quantidade);
    mediaPreview.appendChild(cabecalho);
  }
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
    legenda.className = 'media-preview-caption';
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
  atualizarResumoCadastro();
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

// ───────────── Cadastro rápido e resistente ─────────────
// • O vídeo grande começa a subir (em blocos retomáveis) assim que é escolhido, em segundo plano:
//   o cadastro salva na hora e o vídeo se anexa sozinho quando terminar.
// • Os arquivos são conferidos antes de salvar (e dizemos QUAL deu problema).
// • Se uma foto falhar ou a conexão cair, o cadastro não se perde: rascunho, novas tentativas
//   automáticas e o servidor descarta só o arquivo ruim.
const Rede = window.Rede;
const requisicao = (url, opcoes) => Rede.requisicao(url, opcoes);
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const textoMb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
const tempoCurto = (segundos) => {
  const total = Math.max(0, Math.round(segundos));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};
const escapar = (valor) => String(valor ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Identifica este navegador (várias pessoas cadastrando ao mesmo tempo não se misturam).
const idDoNavegador = (() => {
  try {
    let valor = localStorage.getItem('lacretrack:navegador');
    if (!valor) {
      valor = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem('lacretrack:navegador', valor);
    }
    return valor;
  } catch {
    return 'sem-armazenamento';
  }
})();
const novoToken = () => `${idDoNavegador}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let tokenCadastro = novoToken(); // o servidor ignora um cadastro repetido com o mesmo token
let versaoEdicao = null; // versão do equipamento ao abrir a edição (detecta edição de outra pessoa)
let restaurando = false;

const painelSalvar = document.querySelector('#progresso-cadastro');
const painelUploads = document.querySelector('#uploads-segundo-plano');
const barraChecklist = document.querySelector('#falta-salvar');
const avisoRascunho = document.querySelector('#rascunho-aviso');

// ───────────── Conferência dos arquivos escolhidos ─────────────
function itensComArquivo() {
  const lista = partesNaTela
    .filter(({ check, input }) => check.checked && input.files[0])
    .map(({ parte, input, caixa }) => ({ tipo: 'foto', rotulo: `Foto de ${parte.nome}`, input, caixa, arquivo: input.files[0] }));
  if (temVideo.checked && videoInput.files[0]) lista.push({ tipo: 'video', rotulo: 'Vídeo do teste', input: videoInput, caixa: videoBox, arquivo: videoInput.files[0] });
  return lista;
}

function mostrarErroNaCaixa(caixa, texto) {
  let aviso = caixa.querySelector('.upload-erro');
  if (!texto) {
    aviso?.remove();
    caixa.classList.remove('com-erro');
    return;
  }
  if (!aviso) {
    aviso = document.createElement('small');
    aviso.className = 'upload-erro';
    caixa.appendChild(aviso);
  }
  aviso.textContent = texto;
  caixa.classList.add('com-erro');
}

// Devolve o motivo do problema, ou null se o arquivo está bom.
async function conferirItem(item) {
  try {
    await Rede.verificarArquivo(item.arquivo, { lerTudo: item.tipo === 'foto' && item.arquivo.size <= 40 * 1024 * 1024 });
    if (item.arquivo.size > limiteUploadMb * 1024 * 1024) {
      return `o arquivo tem ${textoMb(item.arquivo.size)} e o limite é ${limiteUploadMb} MB por arquivo`;
    }
    return null;
  } catch (erro) {
    return erro.message;
  }
}

const conferidos = new WeakMap(); // arquivo -> motivo do problema (ou null) visto ao escolher
let conferindo = false;
async function conferirEscolhidos() {
  if (conferindo) return;
  conferindo = true;
  try {
    for (const item of itensComArquivo()) {
      if (!conferidos.has(item.arquivo)) conferidos.set(item.arquivo, await conferirItem(item));
      const motivo = conferidos.get(item.arquivo);
      mostrarErroNaCaixa(item.caixa, motivo ? `${item.arquivo.name}: ${motivo}. Escolha o arquivo de novo.` : null);
    }
  } finally {
    conferindo = false;
  }
}

// ───────────── Vídeo: sobe em segundo plano assim que é escolhido ─────────────
const uploadsVideo = [];
let preEnvio = null;
const chaveDoArquivo = (arquivo) => `${arquivo.name}|${arquivo.size}|${arquivo.lastModified}`;
const enviandoVideos = () => uploadsVideo.some((registro) => !registro.concluido && !registro.erro && !registro.cancelado);

function iniciarEnvioDoRegistro(registro) {
  registro.erro = null;
  registro.controlador = new AbortController();
  registro.promessa = window.UploadBlocos.enviarVideoEmBlocos(registro.arquivo, {
    identificador: idDoNavegador,
    sinal: registro.controlador.signal,
    aoIniciar: (codigo) => { registro.id = codigo; },
    aoProgresso: (progresso) => { registro.estado = progresso; registro.espera = null; desenharUploads(); },
    aoEspera: (espera) => { registro.espera = espera; desenharUploads(); }
  }).then((resposta) => {
    registro.concluido = true;
    registro.concluidoEm = Date.now();
    registro.id = resposta.id;
  }).catch((erro) => {
    if (erro.name !== 'AbortError') registro.erro = erro;
  }).finally(() => {
    desenharUploads();
    setTimeout(desenharUploads, 9500);
  });
  desenharUploads();
}

function iniciarPreEnvioVideo() {
  const arquivo = temVideo.checked ? videoInput.files[0] : null;
  const grande = Boolean(arquivo && window.UploadBlocos && arquivo.size >= window.UploadBlocos.MINIMO_PARA_BLOCOS);
  // Trocou ou removeu o vídeo antes de salvar: para o envio do arquivo anterior.
  if (preEnvio && !preEnvio.entregue && (!grande || preEnvio.chave !== chaveDoArquivo(arquivo))) {
    if (!preEnvio.concluido) preEnvio.controlador.abort();
    preEnvio.cancelado = true;
    uploadsVideo.splice(uploadsVideo.indexOf(preEnvio), 1);
    preEnvio = null;
  }
  if (!grande || preEnvio) {
    desenharUploads();
    return;
  }
  if (conferidos.get(arquivo)) return; // arquivo com problema de leitura: não tenta enviar
  preEnvio = {
    chave: chaveDoArquivo(arquivo), arquivo, nome: arquivo.name, tamanho: arquivo.size, estado: null, espera: null,
    id: null, concluido: false, erro: null, entregue: false, equipamento: null, cancelado: false
  };
  uploadsVideo.push(preEnvio);
  iniciarEnvioDoRegistro(preEnvio);
}

function desenharUploads() {
  const agora = Date.now();
  const visiveis = uploadsVideo.filter((registro) => !registro.cancelado
    && (!registro.concluido || !registro.entregue || agora - registro.concluidoEm < 9000));
  painelUploads.classList.toggle('hidden', !visiveis.length);
  painelUploads.innerHTML = visiveis.map((registro, posicao) => {
    const destino = registro.equipamento ? `equipamento ${registro.equipamento}` : 'este cadastro';
    let pct = 0;
    let linha = '';
    if (registro.concluido) {
      pct = 100;
      linha = registro.entregue ? `✅ Vídeo enviado e anexado ao ${destino}.` : '✅ Vídeo enviado. Pode salvar o cadastro.';
    } else if (registro.erro) {
      linha = `⚠️ ${registro.erro.message}`;
    } else if (registro.estado) {
      const estado = registro.estado;
      pct = estado.totalBytes ? Math.floor((estado.bytes / estado.totalBytes) * 100) : 0;
      linha = `${pct}% · ${estado.feitos} de ${estado.total} blocos · ${textoMb(estado.bytes)} de ${textoMb(estado.totalBytes)}${estado.velocidadeBps ? ` · ${textoMb(estado.velocidadeBps)}/s` : ''}${estado.restanteS ? ` · restam ~${tempoCurto(estado.restanteS)}` : ''}${estado.retomado ? ' · continuando de onde parou' : ''}`;
      if (registro.espera) linha = `A conexão falhou. Nova tentativa em ${Math.round(registro.espera.espera / 1000)} s (${registro.espera.tentativa + 1}ª)… O que já foi enviado não se perde.`;
    } else {
      linha = 'Preparando o envio…';
    }
    return `<div class="upload-linha ${registro.erro ? 'com-erro' : ''}">
      <div class="upload-linha-topo"><strong>🎬 ${escapar(registro.nome)}</strong><small>${registro.entregue ? `para o ${escapar(destino)}` : 'enviando em segundo plano — você já pode preencher o resto'}</small></div>
      <div class="queue-bar"><div class="queue-bar-fill" style="width:${pct}%"></div></div>
      <small>${escapar(linha)}</small>
      ${registro.erro ? `<button type="button" class="secondary" data-tentar="${posicao}">Tentar de novo</button>` : ''}
    </div>`;
  }).join('');
  painelUploads.dataset.chaves = visiveis.map((registro) => registro.chave).join('\n');
}

painelUploads.addEventListener('click', (evento) => {
  const botao = evento.target.closest('[data-tentar]');
  if (!botao) return;
  const chave = painelUploads.dataset.chaves.split('\n')[Number(botao.dataset.tentar)];
  const registro = uploadsVideo.find((item) => item.chave === chave);
  if (registro) iniciarEnvioDoRegistro(registro);
});

window.addEventListener('beforeunload', (evento) => {
  if (!enviandoVideos()) return;
  evento.preventDefault();
  evento.returnValue = 'Há um vídeo ainda sendo enviado. Se sair agora, o envio para (escolha o mesmo arquivo depois para continuar de onde parou).';
});

// Pega o id do envio do vídeo (não espera ele terminar: o servidor anexa sozinho no final).
async function garantirIdDoVideo(registro) {
  if (registro.erro && !registro.concluido) iniciarEnvioDoRegistro(registro);
  const limite = Date.now() + 30000;
  while (!registro.id && !registro.erro && Date.now() < limite) await esperar(150);
  if (!registro.id) throw registro.erro || new Error(`Não foi possível iniciar o envio do vídeo "${registro.nome}". Tente de novo.`);
  return registro.id;
}

// ───────────── O que falta para salvar ─────────────
function atualizarChecklist() {
  const faltas = [];
  let total = 0;
  let feitos = 0;
  const exigir = (ok, texto) => {
    total += 1;
    if (ok) feitos += 1;
    else faltas.push(texto);
  };
  exigir(Boolean(clienteSelect.value), 'cliente');
  exigir(Boolean(conjuntoSelect.value), 'conjunto');
  exigir(Boolean(modeloSelect.value), 'modelo');
  partesNaTela.filter(({ check }) => check.checked).forEach(({ parte, entrada }) => exigir(/^\d{6}$/.test(entrada.value.trim()), `código de ${parte.nome}`));
  const pct = total ? Math.round((feitos / total) * 100) : 0;
  barraChecklist.querySelector('.queue-bar-fill').style.width = `${pct}%`;
  barraChecklist.querySelector('.queue-bar-label').textContent = `${pct}%`;
  barraChecklist.querySelector('small').textContent = faltas.length
    ? `Falta para poder salvar: ${faltas.join(', ')}.`
    : 'Tudo pronto: é só clicar em salvar.';
  barraChecklist.classList.toggle('pronto', !faltas.length);
}

// ───────────── Rascunho: o cadastro não se perde se a página fechar ─────────────
const CHAVE_RASCUNHO = 'lacretrack:rascunho-equipamento';
let temporizadorRascunho = null;

const lerRascunho = () => {
  try {
    return JSON.parse(localStorage.getItem(CHAVE_RASCUNHO) || 'null');
  } catch {
    return null;
  }
};

function limparRascunho() {
  try {
    localStorage.removeItem(CHAVE_RASCUNHO);
  } catch {
    // Sem armazenamento: nada a limpar.
  }
  avisoRascunho.classList.add('hidden');
}

function salvarRascunho() {
  if (editandoId || restaurando) return;
  const dados = {
    em: Date.now(), cliente: clienteSelect.value, conjunto: conjuntoSelect.value, modelo: modeloSelect.value,
    nome: form.nome.value, observacoes: form.observacoes.value,
    codigos: Object.fromEntries(partesNaTela.map(({ parte, entrada }) => [parte.id, entrada.value])),
    marcadas: partesNaTela.filter(({ check }) => check.checked).map(({ parte }) => parte.id),
    arquivos: itensComArquivo().map((item) => `${item.rotulo} (${item.arquivo.name})`)
  };
  const vazio = !dados.cliente && !dados.modelo && !dados.nome && !dados.observacoes && !Object.values(dados.codigos).some(Boolean);
  try {
    if (vazio) localStorage.removeItem(CHAVE_RASCUNHO);
    else localStorage.setItem(CHAVE_RASCUNHO, JSON.stringify(dados));
  } catch {
    // Sem armazenamento (modo privado): segue sem rascunho.
  }
}

async function restaurarRascunho() {
  if (editandoId || new URLSearchParams(window.location.search).get('editar')) return;
  const rascunho = lerRascunho();
  if (!rascunho || Date.now() - rascunho.em > 7 * 24 * 3600 * 1000) return;
  restaurando = true;
  try {
    if (rascunho.cliente) {
      clienteSelect.value = rascunho.cliente;
      await carregarConjuntos(rascunho.cliente, rascunho.conjunto || '');
    }
    if (rascunho.modelo) {
      modeloSelect.value = rascunho.modelo;
      atualizarCampos();
    }
    form.nome.value = rascunho.nome || '';
    form.observacoes.value = rascunho.observacoes || '';
    partesNaTela.forEach(({ parte, check, entrada }) => {
      entrada.value = rascunho.codigos?.[parte.id] || '';
      if (rascunho.marcadas) check.checked = rascunho.marcadas.includes(parte.id);
    });
    atualizarCampos();
  } finally {
    restaurando = false;
  }
  const minutos = Math.max(1, Math.round((Date.now() - rascunho.em) / 60000));
  avisoRascunho.querySelector('span').textContent = `Rascunho recuperado (salvo há ${minutos < 60 ? `${minutos} min` : `${Math.round(minutos / 60)} h`}). ${rascunho.arquivos?.length ? `Por segurança, escolha de novo: ${rascunho.arquivos.join(', ')}.` : ''}`;
  avisoRascunho.classList.remove('hidden');
  atualizarChecklist();
}

document.querySelector('#descartar-rascunho').onclick = () => {
  limparRascunho();
  cancelarEdicao();
};

let temporizadorTarefas = null;
function agendarTarefasDoFormulario() {
  clearTimeout(temporizadorTarefas);
  temporizadorTarefas = setTimeout(() => {
    conferirEscolhidos().then(iniciarPreEnvioVideo);
    atualizarChecklist();
    clearTimeout(temporizadorRascunho);
    temporizadorRascunho = setTimeout(salvarRascunho, 400);
  }, 80);
}
form.addEventListener('input', agendarTarefasDoFormulario);
form.addEventListener('change', agendarTarefasDoFormulario);
form.addEventListener('input', atualizarResumoCadastro);
form.addEventListener('change', atualizarResumoCadastro);

// ───────────── Painel de progresso ao salvar ─────────────
function criarPainelSalvar() {
  const etapas = [
    { id: 'conferir', texto: 'Conferindo os arquivos escolhidos', estado: 'pendente' },
    { id: 'video', texto: 'Preparando o vídeo', estado: 'pendente' },
    { id: 'enviar', texto: 'Enviando fotos e dados', estado: 'pendente' },
    { id: 'final', texto: 'Finalizando o cadastro', estado: 'pendente' }
  ];
  let pct = 0;
  let detalhe = '';
  const icones = { pendente: '○', ativa: '⏳', ok: '✅', erro: '❌' };
  const barra = painelSalvar.querySelector('.queue-bar-fill');
  const rotulo = painelSalvar.querySelector('.queue-bar-label');
  const texto = painelSalvar.querySelector('.progresso-texto');
  const lista = painelSalvar.querySelector('.progresso-etapas');
  const desenhar = () => {
    barra.style.width = `${Math.floor(pct)}%`;
    rotulo.textContent = `${Math.floor(pct)}%`;
    texto.textContent = detalhe;
    lista.innerHTML = etapas.map((etapa) => `<li class="etapa ${etapa.estado}"><span>${icones[etapa.estado]}</span> ${escapar(etapa.texto)}</li>`).join('');
  };
  painelSalvar.classList.remove('hidden');
  desenhar();
  return {
    etapa(id, estado, novoTexto) {
      const alvo = etapas.find((etapa) => etapa.id === id);
      alvo.estado = estado;
      if (novoTexto) alvo.texto = novoTexto;
      const fim = { conferir: 5, video: 10, enviar: 90, final: 100 }[id];
      if (estado === 'ok') pct = Math.max(pct, fim);
      desenhar();
    },
    progresso(fracao, extra) {
      pct = Math.max(pct, 10 + 80 * fracao);
      detalhe = extra || '';
      desenhar();
    },
    aviso(extra) {
      detalhe = extra;
      desenhar();
    },
    esconder() {
      painelSalvar.classList.add('hidden');
    }
  };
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
  const painel = criarPainelSalvar();
  let registroDoVideo = null;
  try {
    // 1) Conferir os arquivos: se algum ficou indisponível, o cadastro NÃO se perde.
    painel.etapa('conferir', 'ativa');
    const problemas = [];
    for (const item of itensComArquivo()) {
      const motivo = await conferirItem(item);
      conferidos.set(item.arquivo, motivo);
      if (motivo) problemas.push({ item, motivo });
    }
    if (problemas.length) {
      problemas.forEach(({ item, motivo }) => mostrarErroNaCaixa(item.caixa, `${item.arquivo.name}: ${motivo}. Escolha o arquivo de novo.`));
      const lista = problemas.map(({ item, motivo }) => `• ${item.rotulo} (${item.arquivo.name}): ${motivo}`).join('\n');
      const seguir = window.confirm(`Estes arquivos não podem ser usados:\n\n${lista}\n\nSalvar o cadastro mesmo assim, sem eles? Você poderá enviá-los depois em Editar.\n\nCancelar = escolher os arquivos de novo (nada é perdido).`);
      if (!seguir) {
        painel.etapa('conferir', 'erro');
        mostrarMensagem(`O cadastro ainda NÃO foi salvo. Arquivo(s) com problema: ${problemas.map(({ item }) => item.arquivo.name).join(', ')}. Escolha de novo e salve.`, 'error');
        return;
      }
      problemas.forEach(({ item }) => { item.input.value = ''; mostrarErroNaCaixa(item.caixa, null); });
      mostrarPreview();
    }
    painel.etapa('conferir', 'ok');

    // 2) Vídeo grande: já está subindo em blocos (desde que foi escolhido).
    painel.etapa('video', 'ativa');
    let idDoVideo = null;
    const arquivoVideo = temVideo.checked ? videoInput.files[0] : null;
    if (preEnvio && arquivoVideo && preEnvio.chave === chaveDoArquivo(arquivoVideo)) {
      registroDoVideo = preEnvio;
      idDoVideo = await garantirIdDoVideo(registroDoVideo);
      painel.etapa('video', 'ok', registroDoVideo.concluido ? 'Vídeo já enviado' : 'Vídeo continua subindo em segundo plano (o cadastro não espera)');
    } else {
      painel.etapa('video', 'ok', arquivoVideo ? 'Vídeo pequeno: vai junto com o cadastro' : 'Sem vídeo para enviar');
    }

    // 3) Fotos e dados, com progresso e novas tentativas se a conexão cair.
    const dados = new FormData(form);
    if (idDoVideo) {
      dados.delete('video');
      dados.append('videoUploadId', idDoVideo);
    }
    // Sem vídeo de teste: nada de arquivo novo e o vídeo que existia é removido.
    if (!temVideo.checked) dados.set('removerVideo', '1');
    dados.append('partesIncluidas', JSON.stringify(partesNaTela.filter(({ check }) => check.checked).map(({ parte }) => `parte_${parte.id}`)));
    if (editandoId) dados.append('versao', versaoEdicao ?? '');
    else dados.append('tokenCadastro', tokenCadastro);
    painel.etapa('enviar', 'ativa');
    const inicioEnvio = Date.now();
    const resultado = await Rede.enviarFormulario(editandoId ? `/api/equipamentos/${editandoId}` : '/api/equipamentos', editandoId ? 'PUT' : 'POST', dados, {
      aoProgresso: ({ enviado, total }) => {
        const segundos = (Date.now() - inicioEnvio) / 1000;
        const velocidade = segundos > 0.5 ? enviado / segundos : null;
        painel.progresso(total ? enviado / total : 0, `${textoMb(enviado)} de ${textoMb(total)}${velocidade ? ` · ${textoMb(velocidade)}/s` : ''}${velocidade && total > enviado ? ` · restam ~${tempoCurto((total - enviado) / velocidade)}` : ''}`);
      },
      aoTentar: ({ tentativa, total, espera }) => painel.aviso(`A conexão falhou. Tentando de novo em ${Math.round(espera / 1000)} s (tentativa ${tentativa + 1} de ${total}). Seus dados continuam na tela.`)
    });
    painel.etapa('enviar', 'ok');

    // 4) Pronto.
    painel.etapa('final', 'ok');
    const idSalvo = resultado.id || editandoId;
    if (registroDoVideo) {
      registroDoVideo.entregue = true;
      registroDoVideo.equipamento = `#${idSalvo}`;
      preEnvio = null;
      desenharUploads();
    }
    tokenCadastro = novoToken();
    limparRascunho();
    cancelarEdicao();
    mostrarPreview();
    const partesDaMensagem = [estavaEditando
      ? 'Equipamento atualizado. Use o botão Telegram em Gerenciar equipamentos para enviar as alterações.'
      : `Equipamento #${idSalvo} cadastrado com sucesso.`];
    if (idDoVideo && registroDoVideo && !registroDoVideo.concluido) partesDaMensagem.push('O vídeo continua subindo em segundo plano e se anexa sozinho ao terminar: você já pode cadastrar o próximo equipamento.');
    if (resultado.avisos?.length) {
      partesDaMensagem.push(`Atenção: ${resultado.avisos.length} arquivo(s) não foram salvos (o cadastro foi salvo mesmo assim):`);
      resultado.avisos.forEach((aviso) => partesDaMensagem.push(`• ${aviso.rotulo} (${aviso.nome}): ${aviso.motivo}. Abra Editar para enviar outro.`));
    }
    mostrarMensagem(partesDaMensagem.join('\n'), resultado.avisos?.length ? 'error' : 'success');
    setTimeout(() => painel.esconder(), 2500);
  } catch (error) {
    painel.etapa('enviar', 'erro');
    if (/já foi usado|não foi recebido/i.test(error.message)) {
      uploadsVideo.splice(uploadsVideo.indexOf(registroDoVideo), 1);
      preEnvio = null;
    }
    const extra = error.rede ? '\nSeus dados continuam na tela (e ficam salvos como rascunho). Quando a conexão voltar, clique em salvar de novo: o sistema não cadastra duas vezes.' : '';
    mostrarMensagem(`${error.message}${extra}`, 'error');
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
clienteSelect.onchange = () => carregarConjuntos(clienteSelect.value)
  .then(atualizarResumoCadastro)
  .catch((error) => mostrarMensagem(error.message, 'error'));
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
window.Rede.requisicao('/api/status')
  .then((dados) => {
    if (dados.limiteUploadMb) limiteUploadMb = dados.limiteUploadMb;
    atualizarLimites();
  })
  .catch(() => atualizarLimites());
Promise.all([carregarModelos(), carregarClientes()])
  .then(carregarEdicao)
  .then(restaurarRascunho)
  .then(() => { atualizarResumoCadastro(); atualizarChecklist(); })
  .catch((error) => mostrarMensagem(error.message, 'error'));
