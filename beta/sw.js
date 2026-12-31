// Keeps the page and the routes on the phone, so they open without internet after the first visit.
// Map tiles are not stored here: the free map servers don't allow downloading the map ahead.
const V = 'bike-web-7';
const SHELL = ['./', 'index.html', 'app.css', 'manifest.json', 'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css',
  'vendor/leaflet-maplibre-gl.js', 'vendor/mapbox-gl-rtl-text.js', 'js/app.js', 'js/geo.js', 'js/builder.js', 'js/trails-worker.js', 'js/shared.js',
  'js/ridetime.js', 'js/rideinfo.js', 'js/ourmap.js', 'data/routes.json', 'data/parking.json', 'icons/icon-192.png', 'icons/icon-180.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return;
  // the elevation file is big: stored the first time it is needed
  if (u.pathname.endsWith('/data/israel.dem')) {
    e.respondWith(caches.open(V).then(async c => (await c.match(e.request)) || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r })));
    return;
  }
  // everything else: the network when there is one (so updates arrive), the stored copy when not
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)) } return r })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
