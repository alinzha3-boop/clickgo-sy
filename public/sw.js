/* Click & Go Delivery — Service Worker (PWA + Web Push) */
const CACHE_NAME = 'clickgo-pwa-v2';
const SHELL_ASSETS = ['/manifest.json', '/icon-192.png?v=2', '/icon-512.png?v=2', '/icon-512-maskable.png?v=2'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/send-push' || url.pathname === '/health') return;

  // Network-first for HTML, cache fallback for icons/manifest
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req).catch(() => caches.match('/'))
    );
    return;
  }
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req))
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'Click & Go Delivery', body: event.data ? event.data.text() : 'يوجد تحديث جديد' };
  }

  const title = data.title || 'Click & Go Delivery';
  const options = {
    body: data.body || 'يوجد طلب جديد بانتظارك',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || 'clickgo-order',
    renotify: true,
    requireInteraction: true,
    vibrate: [200, 100, 200, 100, 300],
    dir: 'rtl',
    lang: 'ar',
    data: { url: data.url || '/', orderId: data.orderId || '' }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
