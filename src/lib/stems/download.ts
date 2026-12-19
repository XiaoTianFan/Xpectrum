// Sizes are the compressed bytes shipped by this build, independent of
// Content-Length (often absent on HTTP/2, chunked responses and proxies).
export interface Asset {
  name: string;
  url: string;
  size: number;
  digest: string;
}
export type Transfer = {
  received: number;
  total: number;
  saved: number;
  retrying: string;
  pending?: { name: string; retry: boolean; deadline: number };
};
const storage = 'xpectrum-separator-1';
export const sizeOf = (files: Asset[]) => files.reduce((sum, file) => sum + file.size, 0);
export const dataSize = (n: number) =>
  n < 1000 ? Math.round(n) + ' B' : n < 1e6 ? (n / 1000).toFixed(1) + ' kB' : (n / 1e6).toFixed(2) + ' MB';

// Storage is optional. Private tabs, quota limits, older iOS and broken
// storage implementations must never block a network request or inference.
async function optional<T>(fn: () => Promise<T>, signal?: AbortSignal, ms = 1800): Promise<T | undefined> {
  if (signal?.aborted) return;
  let timer: ReturnType<typeof setTimeout>;
  let stop: () => void;
  try {
    return await Promise.race([
      fn(),
      new Promise<undefined>((resolve) => {
        stop = () => resolve(undefined);
        timer = setTimeout(stop, ms);
        signal?.addEventListener('abort', stop, { once: true });
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
function openCache(signal?: AbortSignal) {
  return optional(() => caches.open(storage), signal);
}

export async function savedBytes(files: Asset[]) {
  const cache = await openCache();
  if (!cache) return 0;
  const keys = await optional(() => cache.keys());
  const saved = new Set(keys?.map((r) => r.url));
  return sizeOf(files.filter((file) => saved.has(file.url)));
}

// Cache only immutable, verified model data. Never store recordings here.
async function valid(file: Asset, bytes: ArrayBuffer, signal: AbortSignal) {
  if (bytes.byteLength !== file.size) return false;
  if (!globalThis.crypto?.subtle) return true; // local HTTP development
  const digest = await optional(() => crypto.subtle.digest('SHA-256', bytes), signal, 6000);
  signal.throwIfAborted();
  if (!digest) return false;
  const hash = new Uint8Array(digest);
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === file.digest;
}

// XHR owns the response buffer and exposes byte events even on WebKit
// builds that buffer a fetch stream. Reset the deadline only on NEW bytes.
function request(
  file: Asset,
  signal: AbortSignal,
  retry: boolean,
  refresh: boolean,
  progress: (bytes: number, deadline: number) => void,
) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    xhr.open('GET', file.url);
    xhr.responseType = 'arraybuffer';
    if (retry || refresh) xhr.setRequestHeader('Cache-Control', 'no-cache');
    let timer: ReturnType<typeof setTimeout>,
      seen = 0;
    const idle = retry ? 20000 : 12000;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        fail('Download stalled');
        xhr.abort();
      }, idle);
      progress(seen, performance.now() + idle);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      xhr.onabort = xhr.onerror = xhr.onload = xhr.onprogress = null;
    };
    const fail = (reason: string) => {
      cleanup();
      reject(new Error(reason));
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
      xhr.abort();
    };
    xhr.onprogress = (event) => {
      // Proxies may add their own transport encoding. Validate the actual
      // response in onload. Extra wire bytes must not extend the deadline.
      const loaded = Math.min(event.loaded, file.size);
      if (loaded <= seen) return;
      seen = loaded;
      reset();
    };
    xhr.onabort = xhr.onerror = () => fail('Network error');
    xhr.onload = () => {
      cleanup();
      if (xhr.status !== 200 || !xhr.response) return fail('Download failed');
      resolve(xhr.response);
    };
    signal.addEventListener('abort', abort, { once: true });
    reset();
    if (signal.aborted) return;
    try {
      xhr.send();
    } catch {
      fail('Download blocked');
    }
  });
}

export async function loadAssets(files: Asset[], signal: AbortSignal, report: (value: Transfer) => void) {
  const cache = await openCache(signal);
  signal.throwIfAborted();
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const active = controller.signal;
  const counts = files.map(() => 0);
  const retries = new Set<string>();
  const pending = new Map<number, Transfer['pending']>();
  const total = sizeOf(files);
  let saved = 0;
  const emit = () => {
    if (!active.aborted)
      report({
        total,
        saved,
        received: counts.reduce((n, v) => n + v, 0),
        retrying: [...retries].join(', '),
        pending: [...pending.values()].sort((a, b) => a.deadline - b.deadline)[0],
      });
  };
  async function load(file: Asset, index: number) {
    let refresh = false;
    if (cache) {
      const response = await optional(async () => (await cache.match(file.url))?.arrayBuffer(), active);
      active.throwIfAborted();
      if (response) {
        if (await valid(file, response, active)) {
          saved += file.size;
          counts[index] = file.size;
          emit();
          return response;
        }
        refresh = true;
        await optional(() => cache.delete(file.url), active);
      }
    }
    emit();
    for (let attempt = 0; ; attempt++) {
      active.throwIfAborted();
      try {
        const bytes = await request(file, active, !!attempt, refresh, (n, deadline) => {
          counts[index] = n;
          pending.set(index, { name: file.name, retry: !!attempt, deadline });
          if (n) retries.delete(file.name);
          emit();
        });
        pending.delete(index);
        if (!(await valid(file, bytes, active))) throw Error('Incomplete or damaged download');
        active.throwIfAborted();
        counts[index] = file.size;
        retries.delete(file.name);
        emit();
        // Response takes its own snapshot. The original can transfer
        // immediately to the processing worker, even on a slow disk.
        if (cache && globalThis.crypto?.subtle) void optional(() => cache.put(file.url, new Response(bytes)));
        return bytes;
      } catch (error) {
        active.throwIfAborted();
        if (attempt || navigator.onLine === false) {
          const why = navigator.onLine === false ? 'Offline' : (error as Error).message;
          throw Error(why + ' (' + file.name + '). Check your connection and retry. Saved files will be reused.');
        }
        pending.delete(index);
        counts[index] = 0;
        retries.add(file.name);
        emit();
      }
    }
  }
  try {
    return await Promise.all(files.map(load));
  } finally {
    stop();
    signal.removeEventListener('abort', stop);
  }
}
