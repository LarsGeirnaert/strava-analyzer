const CACHE_NAME = 'strava3-cache-v6';
const ASSETS_TO_CACHE = [
  './', './index.html', './style.css', './app.js', './ui.js', './auth.js', './running.js', './cycling.js', './communes.json'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS_TO_CACHE)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// Eigen bestanden: direct uit de cache tonen en op de achtergrond verversen (stale-while-revalidate).
// Externe verzoeken (Supabase, kaarttegels, CDN's, weer-API's) laten we ongemoeid: die cachen
// vulde de opslag onbeperkt en vertraagde elk verzoek.
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith('http')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(cache =>
      cache.match(req).then(cached => {
        const network = fetch(req).then(res => {
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        }).catch(() => cached);
        return cached || network;
      })
    )
  );
});
