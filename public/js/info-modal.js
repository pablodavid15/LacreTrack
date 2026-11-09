// Modal compartilhado para exibir informações e ações dos cadastros.
const infoModal = document.createElement('dialog');
infoModal.className = 'info-dialog';
infoModal.innerHTML = `
  <button type="button" class="dialog-close" aria-label="Fechar">×</button>
  <h2 class="info-dialog-title"></h2>
  <div class="info-dialog-body"></div>
`;
document.body.appendChild(infoModal);

function fecharInfoModal() {
  if (infoModal.open) infoModal.close();
}

function abrirInfoModal({ titulo, campos = [], conteudo = null, midias = [], acoes = [] }) {
  const corpo = infoModal.querySelector('.info-dialog-body');
  infoModal.querySelector('.info-dialog-title').textContent = titulo;
  corpo.replaceChildren();

  const detalhes = document.createElement('div');
  detalhes.className = 'info-dialog-fields';
  campos.forEach(([rotulo, valor]) => {
    if (!valor) return;
    const linha = document.createElement('div');
    linha.className = 'info-dialog-field';
    const label = document.createElement('strong');
    label.textContent = rotulo;
    const texto = document.createElement('span');
    texto.textContent = valor;
    linha.append(label, texto);
    detalhes.appendChild(linha);
  });
  corpo.appendChild(detalhes);
  if (conteudo) corpo.appendChild(conteudo);

  if (midias.length) {
    const secao = document.createElement('div');
    secao.className = 'info-dialog-section';
    const tituloMidias = document.createElement('strong');
    tituloMidias.textContent = 'Arquivos';
    const lista = document.createElement('div');
    lista.className = 'info-dialog-actions';
    midias.forEach(({ url, nome }) => {
      const botao = document.createElement('button');
      botao.type = 'button';
      botao.className = 'secondary';
      botao.textContent = nome;
      botao.onclick = () => abrirMediaModal(url, nome);
      lista.appendChild(botao);
    });
    secao.append(tituloMidias, lista);
    corpo.appendChild(secao);
  }

  const acoesContainer = document.createElement('div');
  acoesContainer.className = 'info-dialog-actions info-dialog-main-actions';
  acoes.forEach(({ nome, classe = 'secondary', aoClicar }) => {
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = classe;
    botao.textContent = nome;
    botao.onclick = aoClicar;
    acoesContainer.appendChild(botao);
  });
  if (acoes.length) corpo.appendChild(acoesContainer);
  infoModal.showModal();
}

infoModal.querySelector('.dialog-close').onclick = fecharInfoModal;
infoModal.addEventListener('click', (event) => {
  if (event.target === infoModal) fecharInfoModal();
});

function transformarFormularioEmModal(form, titulo, textoBotao) {
  const secao = form.closest('section.card');
  const pai = secao.parentElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'form-dialog';
  const cabecalho = document.createElement('div');
  cabecalho.className = 'form-dialog-header';
  cabecalho.innerHTML = `<h2>${titulo}</h2><button type="button" class="dialog-close" aria-label="Fechar">×</button>`;
  const abrir = document.createElement('button');
  abrir.type = 'button';
  abrir.className = 'primary form-dialog-trigger';
  abrir.textContent = textoBotao;
  pai.insertBefore(abrir, secao);
  pai.removeChild(secao);
  dialog.append(cabecalho, secao);
  pai.appendChild(dialog);
  const fechar = () => {
    if (dialog.open) dialog.close();
  };
  abrir.onclick = () => dialog.showModal();
  cabecalho.querySelector('.dialog-close').onclick = fechar;
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) fechar();
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    fechar();
  });
  return { dialog, abrir, fechar };
}
