import type { Setup } from './boot';

export const cacheName = 'xpectrum-workspace-v1';
const manifestPrefix = '/assets/xpectrum-workspace-';
type Manifest = { build: string; html: string; bytes: number; assets: string[] };

async function control() {
  const worker = document.querySelector<HTMLMetaElement>('meta[name=xpectrum-worker]')?.content;
  if (!worker || !/^[a-f0-9]{16}$/.test(worker)) throw Error('Missing offline worker version.');
  if (!window.isSecureContext || !navigator.serviceWorker)
    throw Error('The offline workspace needs HTTPS or localhost and service workers.');
  const workers = navigator.serviceWorker;
  // Module workers are separate clients under /assets. A service worker
  // scoped only to /agent/ cannot start them offline.
  if (!workers.controller?.scriptURL.endsWith('xpectrum-offline-' + worker + '.js'))
    await workers.register('/xpectrum-offline-' + worker + '.js', { scope: '/', updateViaCache: 'all' });
  if (!workers.controller?.scriptURL.endsWith(worker + '.js')) {
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        if (!workers.controller?.scriptURL.endsWith(worker + '.js')) return;
        close();
        resolve();
      };
      const close = () => {
        workers.removeEventListener('controllerchange', done);
        clearTimeout(timeout);
      };
      const timeout = setTimeout(() => {
        close();
        reject(Error('Offline worker did not take control. Reload this page.'));
      }, 120000);
      workers.addEventListener('controllerchange', done);
      done();
    });
  }
}

async function download(path: string) {
  const response = await fetch(path, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw Error('Could not prepare ' + path + ' (' + response.status + ').');
  return response;
}

async function prepare(build: string, progress: (state: Setup) => void) {
  const cache = await caches.open(cacheName);
  const path = manifestPrefix + build + '.json';
  const manifest: Manifest = await ((await cache.match(path)) ?? (await download(path))).json();
  const { assets, bytes, html } = manifest;
  if (manifest.build !== build || !assets.length || !html) throw Error('The offline manifest is for another release.');
  const shell = await cache.match('/agent/');
  const previous = shell?.headers.get('X-Xpectrum-Build');
  const present = new Set((await cache.keys()).map((key) => new URL(key.url).pathname));
  const hashed = (url: string) => url.startsWith('/assets/');
  const missing = assets.filter((url) => !present.has(url) || (!hashed(url) && build !== previous));
  const result = { offline: true, build, bytes, assets: assets.length };
  let completed = assets.length - missing.length;
  progress({ ...result, completed });
  // Reuse binaries by content hash across releases. A build-specific query
  // bypasses stale copies of the small, unversioned discovery documents.
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(
      missing.slice(i, i + 4).map(async (url) => {
        const response = await download(hashed(url) ? url : url + '?xpectrum-build=' + build);
        await cache.put(url, response);
        progress({ ...result, completed: ++completed });
      }),
    );
  }
  if (previous === build && !missing.length && present.has(path)) return result;
  // Publish the new offline shell only after all its dependencies exist.
  // Interruption while downloading an update leaves the old shell usable.
  await cache.put(path, Response.json(manifest));
  await cache.put(
    '/agent/',
    new Response(html, {
      headers: {
        'X-Xpectrum-Build': build,
        'Content-Type': 'text/html; charset=utf-8',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    }),
  );
  // Retain the preceding release for tabs that have not yet reloaded.
  const keep = new Set([...assets, path]);
  if (previous) {
    const last = manifestPrefix + previous + '.json';
    const prior = await cache.match(last);
    if (prior) {
      keep.add(last);
      const old: Manifest = await prior.json();
      for (const url of old.assets) keep.add(url);
    }
  }
  await Promise.all([...present].filter((url) => hashed(url) && !keep.has(url)).map((url) => cache.delete(url)));
  return result;
}
export async function offlineReady(build: string, progress: (state: Setup) => void) {
  if (!/^[a-f0-9]{16}$/.test(build)) throw Error('Invalid editor version.');
  await control();
  // Concurrent tabs must not collect each other's partially prepared assets.
  const run = () => prepare(build, progress);
  return navigator.locks ? navigator.locks.request(cacheName, run) : run();
}
