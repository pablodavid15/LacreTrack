
// Comportamento compartilhado por todas as páginas: menu responsivo, sidebar e PWA.
const menuToggle = document.querySelector('.menu-toggle');
const sidebar = document.querySelector('.sidebar');
const overlay = document.querySelector('.sidebar-overlay');
const collapseButton = document.createElement('button');

if ('serviceWorker' in navigator) {
  // O service worker permite instalação como PWA e cache do shell da aplicação.
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js?v=20261104-6').catch((error) => {
      console.error('Não foi possível ativar o modo aplicativo:', error);
    });
  });
}
collapseButton.type = 'button';
collapseButton.className = 'sidebar-collapse';
collapseButton.textContent = '‹';
collapseButton.title = 'Recolher menu';
collapseButton.setAttribute('aria-label', 'Recolher menu');
sidebar.insertBefore(collapseButton, sidebar.firstElementChild);

const iconesMenu = {
  '/': '⌂',
  '/equipamentos.html': '+',
  '/gerenciar-equipamentos.html': '□',
  '/clientes.html': '♟',
  '/equipamentos-genericos.html': '⚙'
};

sidebar.querySelectorAll('.side-nav a').forEach((link) => {
  const label = link.textContent.trim();
  if (link.querySelector('.nav-icon')) return;
  const icone = document.createElement('span');
  icone.className = 'nav-icon';
  icone.setAttribute('aria-hidden', 'true');
  icone.textContent = iconesMenu[link.getAttribute('href')] || '•';
  link.prepend(icone);
  if (label) {
    const texto = document.createElement('span');
    texto.className = 'nav-label';
    texto.textContent = label;
    link.replaceChildren(icone, texto);
    link.setAttribute('title', label);
  }
});

function alternarSidebarRecolhida(recolhida) {
  // Guarda a preferência do menu apenas no navegador atual.
  document.body.classList.toggle('sidebar-collapsed', recolhida);
  collapseButton.textContent = recolhida ? '›' : '‹';
  collapseButton.title = recolhida ? 'Mostrar menu' : 'Recolher menu';
  collapseButton.setAttribute('aria-label', recolhida ? 'Mostrar menu' : 'Recolher menu');
  localStorage.setItem('lacretrack-sidebar-collapsed', String(recolhida));
}

function alternarMenu(aberto) {
  // Abre/fecha o menu no celular sem recarregar a página.
  sidebar.classList.toggle('mobile-open', aberto);
  overlay.classList.toggle('hidden', !aberto);
  menuToggle.setAttribute('aria-expanded', String(aberto));
  menuToggle.setAttribute('aria-label', aberto ? 'Fechar menu' : 'Abrir menu');
  menuToggle.textContent = aberto ? '×' : '☰';
}

menuToggle.onclick = () => alternarMenu(!sidebar.classList.contains('mobile-open'));
overlay.onclick = () => alternarMenu(false);
sidebar.querySelectorAll('a').forEach((link) => {
  link.onclick = () => alternarMenu(false);
});
collapseButton.onclick = () => alternarSidebarRecolhida(!document.body.classList.contains('sidebar-collapsed'));
if (window.innerWidth > 640 && localStorage.getItem('lacretrack-sidebar-collapsed') === 'true') {
  alternarSidebarRecolhida(true);
}
