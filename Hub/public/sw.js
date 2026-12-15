// Hub service worker. It exists so the hub is installable and opens offline.
// It only ever touches the hub's OWN files: each app under /<key>/ keeps its
// own service worker (scoped to /<key>/), and fetches for app paths pass
// straight through untouched. No /_hub/ answer is ever cached here: the
// home page keeps the last Today itself (localStorage) to paint it offline.
// v3 (HB-5, 2026-11-12): also keeps tokens.css, theme.js and ui.js, so the
// offline page has its colours, theme and toasts.
// v4 (Visual polish v3, 2026-12-05): also keeps home-core.js, which the home page needs to draw Today.
// v5 (Line icons, 2026-12-09): also keeps the app icon sprite /_shared/icons/apps.svg.
// v9 (Your 2026, 2026-12-10): the home page's year card.
// v10 (Tax forms, 2026-12-11): the Taxes tile emoji in home-core.js.
// OFF SWITCH: create Hub\data\sw-off and the server answers /sw.js with a
// worker that clears these caches and unregisters itself (see server.js).
const CACHE = 'hub-v14';
const OWN = ['/', '/index.html', '/home-core.js', '/manifest.webmanifest', '/icon.svg', '/icon-192.png',
  '/_shared/family.css', '/_shared/tokens.css', '/_shared/nav.js', '/_shared/theme.js', '/_shared/ui.js', '/_shared/icons/apps.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(OWN)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('hub-') && k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !OWN.includes(url.pathname)) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((r) => { if (r.ok && r.type === 'basic' && !r.redirected) { /* never keep a sign-in page in place of the hub */ const c = r.clone(); caches.open(CACHE).then((cc) => cc.put(e.request, c)); } return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
