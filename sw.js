// Service worker de Visión: hace la app instalable y la deja abrir aunque Apache no responda.
// Red primero (siempre se ve la última versión); sin conexión, la última copia guardada.
// Solo toca archivos de /vision/: el motor (127.0.0.1:8765) y Gemini van directo, sin pasar por aquí.
const CACHE = 'vision-v3'; // v3: direcciones nuevas de los íconos (?v=2) para que Chrome actualice la app instalada
const SHELL = ['./', './manifest.json', './icon-192.png?v=2', './icon-512.png?v=2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith('/vision/')) return;
  e.respondWith(
    fetch(e.request)
      .then(r => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
