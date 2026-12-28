// Offline cache for the trip notebook. Bump VERSION when any file changes.
const VERSION = 'carnet-v50';
// Photos named in a trip file are cached the first time they are shown (see fetch below).
const FILES = ['./', 'index.html', 'depart.js', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never stores the old page.
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  // jsqr.js is not in FILES (only phones without a built-in QR reader fetch it): its saved copy moves to the new cache,
  // or an iPhone updated just before going offline could not read QR codes.
  e.waitUntil(caches.match('jsqr.js').then(async r => r && (await caches.open(VERSION)).put('jsqr.js', r)).catch(() => {})
    .then(() => caches.keys())
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// The app's own page and script come from the network first, so a new version shows as soon as it is online
// (the saved copy after 3 s, or offline). Everything else: the saved copy at once, refreshed in the background.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // version.json always comes from the network: it tells whether a newer app is online.
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.endsWith('/version.json')) return;
  const appli = e.request.mode === 'navigate' || /\/(index\.html|depart\.js|app\.js)?$/.test(url.pathname);
  e.respondWith(caches.open(VERSION).then(async cache => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request, { cache: 'no-cache' }).then(res => {
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    });
    if (!hit) return fresh;
    if (!appli) { fresh.catch(() => {}); return hit; }
    return Promise.race([fresh, new Promise(r => setTimeout(r, 3000, hit))]).catch(() => hit);
  }));
});
