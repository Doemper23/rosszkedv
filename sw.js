// Service worker: hálózat-első, csak a saját oldal fájljaira.
// A Supabase-hívásokat (adatok, bejelentkezés, képek) SOHA nem érinti és nem gyorsítótárazza.
// Új kiadásnál emeld a VERSION értékét, hogy a régi gyorsítótár törlődjön.
const VERSION = 'v4';
const CACHE = `rossz-kedv-${VERSION}`;
const SHELL = [
  '/',
  '/index.html',
  '/admin.html',
  '/css/style.css',
  '/js/app.js',
  '/js/admin.js',
  '/js/common.js',
  '/js/config.js',
  '/js/draw-logic.js',
  '/js/map-data.js',
  '/js/supabase.js',
  '/manifest.webmanifest',
  '/icons/favicon.svg',
  '/icons/icon-192.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('rossz-kedv-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase és minden külső kérés érintetlen
  if (url.pathname === '/sw.js') return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req, { ignoreSearch: true });
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const shell = await caches.match(url.pathname.endsWith('admin.html') ? '/admin.html' : '/index.html');
          if (shell) return shell;
        }
        return Response.error();
      }),
  );
});
