const CACHE = 'spend-desk-dashboard-local-v2';
const OLD_CACHES = ['spend-desk-dashboard-local-v1'];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => OLD_CACHES.includes(key)).map((key) => caches.delete(key)))).then(() => self.clients.claim())));

// Local-only runtime cache for native MPA navigation. It never sends data and
// only serves same-origin GET requests already visited by the user.
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    try {
      // Always ask the network first for documents so a new deploy cannot be
      // hidden behind Safari's old /app/ cache. Keep cache only as offline fallback.
      const response = await fetch(request);
      if (response.ok) void cache.put(request, response.clone());
      return response;
    } catch {
      return cached || new Response('Offline and this Dashboard resource has not been cached yet.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }
  })());
});
