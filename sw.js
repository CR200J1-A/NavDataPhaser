const CACHE_NAME = 'navdataphaser-v23';
const CORE_ASSETS = [
  './planner.html',
  './index.html',
  './waypoints.html',
  './css/styles.css',
  './css/mobile.css',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './manifest.json',
  './icon.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (
    url.pathname.startsWith('/api/') ||
    url.hostname.includes('open-meteo.com') ||
    url.hostname.includes('huggingface.co') ||
    url.hostname.includes('hf-mirror.com') ||
    url.origin !== self.location.origin
  ) {
    return;
  }
  // Network-first so local updates are always immediate; fallback to cache when offline
  e.respondWith(
    fetch(e.request)
      .then((resp) => {
        if (resp && resp.ok && e.request.method === 'GET' && url.origin === self.location.origin) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, copy));
        }
        return resp;
      })
      .catch(() => caches.match(e.request))
  );
});
