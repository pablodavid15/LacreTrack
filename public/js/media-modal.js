// Visualiza fotos e vídeos sem sair da página.
const mediaModal = document.createElement('dialog');
mediaModal.className = 'media-dialog';
mediaModal.innerHTML = `
  <button type="button" class="dialog-close" aria-label="Fechar">×</button>
  <h2 class="media-dialog-title"></h2>
  <div class="media-dialog-content"></div>
  <a class="secondary media-dialog-download" download>Baixar arquivo</a>
`;
document.body.appendChild(mediaModal);

const mediaDialogTitle = mediaModal.querySelector('.media-dialog-title');
const mediaDialogContent = mediaModal.querySelector('.media-dialog-content');
const mediaDialogDownload = mediaModal.querySelector('.media-dialog-download');

function fecharMediaModal() {
  if (mediaModal.open) mediaModal.close();
  mediaDialogContent.replaceChildren();
}

function abrirMediaModal(url, titulo) {
  const video = /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url);
  mediaDialogTitle.textContent = titulo;
  mediaDialogContent.replaceChildren();
  const elemento = document.createElement(video ? 'video' : 'img');
  elemento.src = url;
  elemento.controls = video;
  elemento.autoplay = video;
  elemento.alt = video ? '' : titulo;
  elemento.className = 'media-dialog-preview';
  mediaDialogContent.appendChild(elemento);
  mediaDialogDownload.href = url;
  mediaDialogDownload.download = titulo;
  mediaModal.showModal();
}

mediaModal.querySelector('.dialog-close').onclick = fecharMediaModal;
mediaModal.addEventListener('click', (event) => {
  if (event.target === mediaModal) fecharMediaModal();
});
mediaModal.addEventListener('close', () => mediaDialogContent.replaceChildren());
