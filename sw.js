// Offline support: the app shell is cached; nothing else is ever cached or sent.
const VERSION = 'pf-v11';
// GitHub Pages sends Cache-Control: max-age=600, so every network fetch here skips the
// browser's HTTP cache; otherwise a stale config.js or shell file can stick around.
const fresh = (req) => fetch(req, { cache: 'no-store' });
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/db.js', 'js/parser.js', 'js/categories.js', 'js/csv.js', 'js/gmail.js', 'js/samples.js', 'js/statement.js', 'js/stmtfile.js', 'js/summary.js', 'js/ledger.js', 'js/pwhints.js', 'js/gmailstmt.js', 'js/autodebit.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Google APIs go straight to the network
  // config.js: network first so a newly pasted client ID shows up.
  if (url.pathname.endsWith('/config.js')) {
    e.respondWith(fresh(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request)));
    return;
  }
  // Navigations (including ones carrying #sms=...) get the cached shell.
  if (e.request.mode === 'navigate') {
    const net = fresh('index.html').then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put('index.html', copy)); }
      return r;
    });
    e.respondWith(caches.match('index.html').then((r) => r || net));
    e.waitUntil(net.catch(() => {}));
    return;
  }
  // Stale-while-revalidate for the shell files.
  e.respondWith(caches.match(e.request).then((cached) => {
    const net = fresh(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => cached);
    return cached || net;
  }));
});
