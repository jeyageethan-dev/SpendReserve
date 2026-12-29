const CACHE = 'spend-desk-dashboard-local-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text?.() || '' }; }
  const title = data.title || 'SpendReserve';
  const options = {
    body: data.body || 'You have a new SpendReserve update.',
    icon: '/SpendReserve/sr-light-padded.png',
    badge: '/SpendReserve/sr-light-padded.png',
    tag: data.tag || `spendreserve-${data.type || 'update'}`,
    data: { url: data.url || '/SpendReserve/app/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification.data?.url || '/SpendReserve/app/';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    const existing = clients.find((client) => 'focus' in client);
    if (existing) { existing.navigate(target); return existing.focus(); }
    return self.clients.openWindow(target);
  }));
});

// Local-only runtime cache for native MPA navigation. It never sends data and
// only serves same-origin GET requests already visited by the user.
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    try {
      const response = await fetch(request);
      if (response.ok) void cache.put(request, response.clone());
      return response;
    } catch {
      return cached || new Response('Offline and this Dashboard resource has not been cached yet.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }
  })());
});
