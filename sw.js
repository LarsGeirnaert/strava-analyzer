const CACHE_NAME = 'strava3-cache-v17';
const LIB_CACHE = 'strava3-libs-v1';
const ASSETS_TO_CACHE = [
  './', './index.html', './style.css',
  './app.js', './ui.js', './auth.js', './running.js', './cycling.js', './activity-feed.js',
  './cache.js', './net-status.js', './gpx-worker.js', './gpx-client.js',
  './analysis-core.js', './analysis-extras.js',
  './communes.json'
];

// Alleen deze externe hosts (scripts, stijlen, lettertypen) worden bewaard, zodat de app ook offline opstart.
// Kaarttegels, Supabase en weer-API's blijven buiten de Service Worker: die cachen vulde de opslag onbeperkt.
const LIB_HOSTS = ['cdn.jsdelivr.net', 'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', event => {
  // allSettled: één ontbrekend bestand mag de hele installatie niet laten mislukken
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => Promise.allSettled(ASSETS_TO_CACHE.map(a => cache.add(a))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME && key !== LIB_CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// Direct uit de cache tonen en op de achtergrond verversen (stale-while-revalidate).
function staleWhileRevalidate(req, cacheName, allowOpaque) {
  return caches.open(cacheName).then(cache =>
    cache.match(req).then(cached => {
      const network = fetch(req).then(res => {
        if (res && (res.ok || (allowOpaque && res.type === 'opaque'))) cache.put(req, res.clone());
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
}

// Eigen bestanden (GitHub Pages): eerst het netwerk, zodat een nieuwe deploy meteen gebruikt wordt en je nooit
// een mix van oude en nieuwe scripts krijgt. 'no-cache' = altijd even bij de server controleren (goedkope 304),
// de browser-cache van Pages (±10 min) wordt dus overgeslagen. Offline of traag (> 4 s)? Dan de bewaarde versie.
function networkFirst(req, cacheName) {
  return caches.open(cacheName).then(cache => {
    const net = fetch(req, { cache: 'no-cache' }).then(res => {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    });
    net.catch(() => {});   // geen 'unhandled rejection' als de bewaarde versie al getoond is
    const slow = new Promise(resolve => setTimeout(() => resolve(null), 4000));
    return Promise.race([net, slow]).then(res => res || cache.match(req).then(c => c || net))
      .catch(() => cache.match(req));
  });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith('http')) return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    event.respondWith(
      networkFirst(req, CACHE_NAME).then(res => {
        if (res) return res;
        // Offline en nog niets bewaard voor deze pagina: val terug op de app-shell
        if (req.mode === 'navigate') return caches.match('./index.html').then(r => r || Response.error());
        return Response.error();
      })
    );
    return;
  }

  if (LIB_HOSTS.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(req, LIB_CACHE, true).then(res => res || Response.error()));
  }
});