// This read-only router stays stable across editor releases. The page owns
// preparation. User files, RPC messages and generated output never enter it.
const { cacheName, fixed } = self.xpectrumStatic;
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && ['/', '/agent', '/agent/', '/agent/index.html'].includes(url.pathname)) {
    // Online navigation picks up the newest release. The cached local
    // workspace includes its original isolation headers and no remote fonts.
    event.respondWith(
      (async () => {
        const response = await fetch(request).catch(() => null);
        if (response && response.status < 500) return response;
        return (await caches.match('/agent/', { cacheName })) ?? response ?? Response.error();
      })(),
    );
    return;
  }
  if (url.search || (!fixed.includes(url.pathname) && !url.pathname.startsWith('/assets/'))) return;
  event.respondWith(caches.match(url.pathname, { cacheName }).then((hit) => hit ?? fetch(request)));
});
