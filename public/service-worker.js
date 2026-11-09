// Cache mínimo do PWA. APIs e uploads nunca são interceptados pelo cache.
const CACHE_NAME = 'lacretrack-static-v11';
const APP_SHELL = [
  '/',
  '/index.html',
  '/css/style.css?v=20261104-6',
  '/js/navigation.js',
  '/js/media-modal.js',
  '/js/info-modal.js',
  '/js/home.js',
  '/manifest.webmanifest',
  '/icons/lacretrack-icon-192.png',
  '/icons/lacretrack-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => Promise.all(
        cacheNames
          .filter((cacheName) => cacheName !== CACHE_NAME)
          .map((cacheName) => caches.delete(cacheName))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(self.location.origin)) return;
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copia = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copia));
        return response;
      })
      .catch(() => caches.match(event.request).then((response) => response || caches.match('/')))
  );
});
