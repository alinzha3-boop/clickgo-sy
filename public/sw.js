/* Click & Go Delivery — Service Worker v3 (PWA + Web Push + Safe Offline Fallback) */
const CACHE_NAME = 'clickgo-pwa-v3';
const SHELL_ASSETS = [
  '/',
  '/manifest.json',
  '/icon-192.png?v=3',
  '/icon-512.png?v=3',
  '/icon-512-maskable.png?v=3'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(SHELL_ASSETS.map((url) => cache.add(url)))
    )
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

  // Network-first for HTML/navigation, always return a valid Response (never undefined)
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match('/');
          if (cached) return cached;
          return new Response(
            '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Click &amp; Go</title></head><body style="font-family:sans-serif;text-align:center;padding:40px;background:#F4F8F9;color:#0F172A"><h2>لا يوجد اتصال بالإنترنت</h2><p>تحقق من الشبكة وأعد المحاولة.</p><button onclick="location.reload()" style="padding:12px 24px;border:none;border-radius:10px;background:#0E7C86;color:#fff;font-size:16px;font-weight:700">إعادة المحاولة</button></body></html>',
            { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        })
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) =>
      cached ||
      fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
    )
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
    icon: '/icon-192.png?v=3',
    badge: '/icon-192.png?v=3',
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
          try {
            const current = new URL(client.url);
            const target = new URL(targetUrl, self.location.origin);
            if (current.pathname !== target.pathname) {
              client.navigate(target.href).catch(() => {});
            }
          } catch (e) {}
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
