// Generated with a list of the exact build artifacts. Only static GETs
// enter Cache Storage. Audio, commands and results never pass through here.
const { build, assets, bytes, html } = self.xpectrumBuild;
const prefix = 'xpectrum-offline-v1-';
const version = prefix + build;
const shared = 'xpectrum-compiled-v1';
const inventory = '/.xpectrum-assets';
const known = new Set(assets);
const compiled = (path) => path.startsWith('/assets/');
let loading;
const clientsPreparing = new Set();
function report(completed) {
  for (const port of clientsPreparing) port.postMessage({ build, assets: assets.length, bytes, completed });
}

async function keys(cache) {
  return new Set((await cache.keys()).map((key) => new URL(key.url).pathname));
}

async function prepare() {
  // Models and compiled workers have content-hashed URLs. A new deployment
  // reuses unchanged binaries without downloading them or storing a second copy.
  const [app, binaries] = await Promise.all([caches.open(version), caches.open(shared)]);
  const [fixed, hashed] = await Promise.all([keys(app), keys(binaries)]);
  const missing = assets.filter((path) => !(compiled(path) ? hashed : fixed).has(path));
  let completed = assets.length - missing.length;
  report(completed);
  // Small batches bound peak memory when caching the model shards.
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(
      missing.slice(i, i + 4).map(async (path) => {
        const response = await fetch(path, { credentials: 'omit', redirect: 'error' });
        if (!response.ok) throw Error('Could not prepare ' + path + ' (' + response.status + ').');
        await (compiled(path) ? binaries : app).put(path, response);
        report(++completed);
      }),
    );
  }
  await app.put(inventory, new Response(JSON.stringify(assets.filter(compiled))));
  // Keep the previous build's chunks for other open tabs. Never purge
  // application caches belonging to other features, such as separated stems.
  const old = (await caches.keys()).filter((key) => key.startsWith(prefix) && key !== version);
  const keep = new Set(assets);
  if (old.length) {
    const prior = await (await caches.open(old.pop())).match(inventory);
    if (prior) for (const path of await prior.json()) keep.add(path);
  }
  await Promise.all(old.map((key) => caches.delete(key)));
  await Promise.all([...hashed].filter((path) => !keep.has(path)).map((path) => binaries.delete(path)));
  return { build, offline: true, assets: assets.length, bytes };
}

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'xpectrum-offline' || !event.ports[0]) return;
  const port = event.ports[0];
  clientsPreparing.add(port);
  loading ??= prepare().finally(() => {
    loading = undefined;
  });
  event.waitUntil(
    loading
      .then(
        (result) => port.postMessage(result),
        (error) => port.postMessage({ build, offline: false, message: error.message }),
      )
      .finally(() => clientsPreparing.delete(port)),
  );
});

function shell() {
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  });
}
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && ['/', '/agent', '/agent/', '/agent/index.html'].includes(url.pathname)) {
    event.respondWith(fetch(request).then((response) => (response.status >= 500 ? shell() : response), shell));
    return;
  }
  if (!known.has(url.pathname) && !compiled(url.pathname)) return;
  event.respondWith(
    caches.open(compiled(url.pathname) ? shared : version).then(async (cache) => {
      const match = await cache.match(url.pathname);
      // Before preparation, normal page requests can race the initial fill.
      return match ?? fetch(request);
    }),
  );
});
