import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { inflate } from '../stems/inflate';
import { dataSize, loadAssets, savedBytes, sizeOf, type Asset, type Transfer } from '../stems/download';

function file(name: string): Asset {
  return {
    name,
    url: 'https://example.test/assets/' + name + '.bin',
    size: name.length,
    digest: createHash('sha256').update(name).digest('hex'),
  };
}

function fixture(t: TestContext, send: (xhr: Request, attempt: number) => void, cache?: unknown) {
  const requests = new Map<string, number>();
  class HTTP extends Request {
    send() {
      const attempt = 1 + (requests.get(this.name) ?? 0);
      requests.set(this.name, attempt);
      send(this, attempt);
    }
  }
  for (const [key, value] of Object.entries({ XMLHttpRequest: HTTP, caches: cache })) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return requests;
}

// No Content-Length, ReadableStream, storage or service worker is required.
class Request {
  name: string;
  status = 200;
  response: ArrayBuffer;
  aborted = false;
  fresh = false;
  onload: () => void;
  onprogress: (event: { loaded: number }) => void;
  open(method: string, url: string) {
    assert.equal(method, 'GET');
    this.name = url.split('/').at(-1).replace('.bin', '');
  }
  setRequestHeader(key: string, value: string) {
    this.fresh = key === 'Cache-Control' && value === 'no-cache';
  }
  abort() {
    this.aborted = true;
  }
  finish(content = this.name) {
    this.response = new TextEncoder().encode(content).buffer;
    this.onload();
  }
}
const files = [file('Engine'), file('Drums')];

test('stem downloads show actual bytes even without a size header or storage access', async (t) => {
  assert.equal(sizeOf(files), 11);
  assert.equal(dataSize(0), '0 B');
  assert.equal(dataSize(134567), '134.6 kB');
  assert.equal(dataSize(16600000), '16.60 MB');
  const updates: Transfer[] = [];
  const requests = fixture(
    t,
    (x) => {
      x.onprogress({ loaded: 2 });
      x.onprogress({ loaded: 1 });
      x.finish();
    },
    {
      open() {
        throw Error('Private tab');
      },
    },
  );
  assert.equal(await savedBytes(files), 0);
  const data = await loadAssets(files, new AbortController().signal, (x) => updates.push(x));
  assert.ok(updates.some((x) => x.received === 2));
  assert.ok(updates.every((x) => x.total === 11 && x.received <= 11));
  assert.equal(updates.at(-1).received, 11);
  assert.deepEqual(
    data.map((a) => new TextDecoder().decode(a)),
    ['Engine', 'Drums'],
  );
  assert.deepEqual([...requests.values()], [1, 1]);
});

test('stem downloads reuse verified files, replacing corrupt cache entries even at the expected size', async (t) => {
  const store = new Map(files.map((x) => [x.url, x.name === 'Drums' ? 'wrong' : x.name]));
  const cache = {
    keys: async () => Array.from(store.keys(), (url) => ({ url })),
    match: async (url: string) => (store.has(url) ? new Response(store.get(url)) : undefined),
    delete: async (url: string) => store.delete(url),
    put: async (url: string, response: Response) => store.set(url, await response.text()),
  };
  const requests = fixture(
    t,
    (x) => {
      assert.equal(x.name, 'Drums');
      assert.ok(x.fresh);
      x.finish();
    },
    { open: async () => cache },
  );
  assert.equal(await savedBytes(files), 11);
  const updates: Transfer[] = [];
  await loadAssets(files, new AbortController().signal, (x) => updates.push(x));
  assert.equal(updates.at(-1).saved, 6);
  await new Promise((resolve) => setImmediate(resolve));
  await loadAssets(files, new AbortController().signal, (x) => updates.push(x));
  assert.equal(updates.at(-1).saved, 11);
  assert.deepEqual([...requests.entries()], [['Drums', 1]]);
});

test('a partial response gets one independent retry without reloading completed files', async (t) => {
  const updates: Transfer[] = [];
  const requests = fixture(t, (x, n) => {
    if (n === 1 && x.name === 'Drums') x.finish('Dr');
    else x.finish();
  });
  const data = await loadAssets(files, new AbortController().signal, (x) => updates.push(x));
  assert.deepEqual(
    [...requests.entries()],
    [
      ['Engine', 1],
      ['Drums', 2],
    ],
  );
  assert.ok(updates.some((x) => x.retrying === 'Drums'));
  assert.equal(updates.at(-1).received, 11);
  assert.equal(new TextDecoder().decode(data[1]), 'Drums');
});

test('a stalled connection retries once, then ends with a file-specific error', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attempts: Request[] = [];
  fixture(t, (x) => attempts.push(x));
  const pending = loadAssets([files[0]], new AbortController().signal, () => {});
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  await flush();
  t.mock.timers.tick(11500);
  attempts[0].onprogress({ loaded: 1 });
  t.mock.timers.tick(11500);
  assert.equal(attempts.length, 1);
  attempts[0].onprogress({ loaded: 1 }); // a duplicate event does not restart the clock
  t.mock.timers.tick(500);
  await flush();
  assert.ok(attempts[0].aborted && attempts[1].fresh);
  t.mock.timers.tick(20000);
  await assert.rejects(pending, /stalled.*Engine.*retry/);
  assert.equal(attempts.length, 2);
  assert.ok(attempts.every((x) => x.aborted));
});

test('cancelling a retry aborts every request and stops all progress events', async (t) => {
  const controller = new AbortController();
  const updates: Transfer[] = [];
  const active: Request[] = [];
  fixture(t, (x, n) => {
    if (x.name === 'Drums' && n === 1) {
      x.status = 503;
      x.finish();
    } else {
      active.push(x);
      if (n === 2) controller.abort();
    }
  });
  await assert.rejects(
    loadAssets(files, controller.signal, (x) => updates.push(x)),
    { name: 'AbortError' },
  );
  assert.equal(active.length, 2);
  assert.equal(updates.at(-1).retrying, 'Drums');
  assert.ok(active.every((x) => x.aborted && !x.onprogress));
});

test('an unavailable cache cannot block cancellation or hold the network open indefinitely', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = fixture(t, (x) => x.finish(), { open: () => new Promise(() => {}) });
  const stop = new AbortController();
  const pending = loadAssets(files, stop.signal, () => {});
  stop.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(requests.size, 0);
  const recovered = loadAssets(files, new AbortController().signal, () => {});
  t.mock.timers.tick(1800);
  assert.equal((await recovered).length, 2);
  assert.equal(requests.size, 2);
});

test('a valid wire size cannot hide corrupt weights and repeated damage stops after one retry', async (t) => {
  const requests = fixture(t, (x) => {
    x.onprogress({ loaded: x.name.length });
    x.finish('x'.repeat(x.name.length));
  });
  await assert.rejects(
    loadAssets([files[1]], new AbortController().signal, () => {}),
    /damaged.*Drums/,
  );
  assert.equal(requests.get('Drums'), 2);
});

test('the fallback decoder handles a split gzip stream when the native decoder stalls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream');
  class Stalled extends TransformStream {
    constructor() {
      super({ flush: () => new Promise(() => {}) });
    }
  }
  Object.defineProperty(globalThis, 'DecompressionStream', { value: Stalled, configurable: true });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'DecompressionStream', saved);
    else Reflect.deleteProperty(globalThis, 'DecompressionStream');
  });
  const encoded = new Uint8Array(gzipSync('split test'));
  const result = inflate([encoded.slice(0, 7).buffer, encoded.slice(7).buffer]);
  t.mock.timers.tick(6000);
  assert.equal(new TextDecoder().decode(await result), 'split test');
});
