// Playlist Scope service worker: makes the app installable and lets it open
// without a connection. Pages: network first, cached copy when offline.
// Built files (/assets/*, hashed names): cache first. API calls: never cached.
const CACHE = 'ps-v1';
// The phone app has these files inside it: a second copy would only take space.
const IN_APP = self.location.hostname === 'appassets.androidplatform.net';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/favicon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((IN_APP ? Promise.resolve() : caches.open(CACHE).then(c => c.addAll(SHELL))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => IN_APP || k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// A new build has new file names: the files of the build before it are not needed any more.
async function keepPage(res) {
  const c = await caches.open(CACHE), before = await c.keys(), old = await c.match('/'), html = await res.clone().text();
  await c.put('/', res);
  if (!old || await old.text() === html) return;
  for (const r of before) { const p = new URL(r.url).pathname; if (p.startsWith('/assets/') && !html.includes(p)) await c.delete(r); }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (IN_APP || req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/v/')) return;

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    })));
    return;
  }

  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(res => {
      if (res.ok && url.pathname === '/') e.waitUntil(keepPage(res.clone()));
      return res;
    }).catch(() => caches.match('/')));
  }
});
