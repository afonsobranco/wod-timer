/* WOD Timer service worker, scoped to its own folder (registered as ./sw.js).
   The app shell is served from the cache first, so it opens instantly in a gym with no
   signal, and refreshed in the background; a new version shows on the next open. */
const CACHE = 'wod-timer-v2';
const SHELL = ['./', './index.html', './core.js', './app.js', './manifest.webmanifest',
  './icons/favicon.svg', './icons/icon-192.png', './icons/icon-512.png',
  './icons/icon-maskable-512.png', './icons/apple-touch-icon.png'];

// The shared sync module on the hub (best effort: if it can't be fetched, the app still installs and works without sync).
const SYNC = ['/sync/v1/tuna-sync.js', '/sync/v1/config.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).then(() => Promise.all(SYNC.map(u => c.add(u).catch(() => {}))))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('wod-timer-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const inScope = url.pathname.startsWith(new URL('./', self.registration.scope).pathname);
  const isSync = url.pathname.startsWith('/sync/v1/') && !url.pathname.endsWith('.html');
  if (!inScope && !isSync) return;
  const key = req.mode === 'navigate' ? './index.html' : req;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(key, { ignoreSearch: true });
    const fresh = fetch(req).then(res => {
      if (res.ok && res.type === 'basic') cache.put(key, res.clone());
      return res;
    });
    if (cached) { e.waitUntil(fresh.catch(() => {})); return cached; }
    return fresh.catch(() => Response.error());
  }));
});
