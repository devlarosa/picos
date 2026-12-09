// La app (no los datos: esos van en IndexedDB) disponible sin conexión.
// Con red, siempre la última versión; sin red, la guardada.
const CACHE = 'picos-app';
const APP = ['./', 'index.html', 'estilo.css', 'app.js', 'horizonte.js', 'manifest.webmanifest', 'icono.svg', 'icono-180.png', 'icono-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(APP)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;   // teselas y picos: los gestiona el trabajador
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const control = new AbortController();
      const plazo = setTimeout(() => control.abort(), 4000);
      const r = await fetch(e.request, { signal: control.signal, cache: 'no-cache' });
      clearTimeout(plazo);
      if (r.ok) cache.put(e.request, r.clone());
      return r;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) || (await cache.match('index.html')) || Response.error();
    }
  })());
});
