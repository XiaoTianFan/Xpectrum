import type { PcmAudio } from '../dsp/pcm';
import { loadAssets, type Asset, type Transfer } from './download';
import { touchDevice, type StemModel } from './mix';
import { segments } from './segments';
import { stemOutput, type Piece } from './output';

export type Progress = {
  stage: string;
  fraction?: number;
  transfer?: Transfer;
  lastChange?: number;
  section?: number;
  sectionEnd?: number;
  sections?: number;
  eta?: number;
};

type Report = (update: Progress) => void;
type Reply = {
  listening?: boolean;
  error?: string;
  stage?: string;
  fraction?: number;
  pieces?: Piece[];
  ready?: boolean;
};

// Bound worker loading, decompression, initialisation AND inference. A
// thread-start failure is recoverable without downloading the model again.
function call(
  worker: Worker,
  request: unknown,
  buffers: Transferable[],
  signal: AbortSignal,
  timeout: number,
  progress: Report,
  waitForListener = false,
) {
  return new Promise<Reply>((resolve, reject) => {
    signal.throwIfAborted();
    let timer: number;
    const timeoutMessage = 'The separator stopped responding. Keep this tab open and try again.';
    const arm = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => fail(Error(timeoutMessage)), timeout);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.onmessage = worker.onmessageerror = worker.onerror = null;
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const abort = () => fail(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessageerror = worker.onerror = (event: Event) => {
      event.preventDefault();
      fail(Error('Could not start the separator. Reload the page and retry.'));
    };
    const post = () => {
      try {
        worker.postMessage(request, buffers);
      } catch (e) {
        fail(e);
      }
    };
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.listening) {
        if (waitForListener) {
          waitForListener = false;
          arm();
          post();
        }
        return;
      }
      if (data.error) return fail(Error(data.error));
      if (data.stage) {
        arm();
        progress({ stage: data.stage, fraction: data.fraction });
        return;
      }
      cleanup();
      resolve(data);
    };
    arm();
    if (!waitForListener) post();
  });
}

// Lite and Detail can process independent sections. Limit parallel
// working sets on small devices. Fast shares the input between networks.
function workerCount(model: StemModel, sections: number) {
  const cores = navigator.hardwareConcurrency || 2;
  const ram = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (cores <= 2 || ram <= 2) return 1;
  if (model === 'lite') {
    const limit = touchDevice() ? 3 : 4;
    return Math.min(cores - 1, limit, sections);
  }
  if (model === 'scnet') {
    const limit = touchDevice() ? 2 : 3;
    return Math.min(cores - 1, limit, sections);
  }
  if (!self.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') return 1;
  // Open-Unmix splits its four networks into equal groups.
  return cores >= 5 ? 4 : 2;
}

export async function separate(
  source: PcmAudio,
  model: StemModel,
  files: Asset[],
  signal: AbortSignal,
  report: Report,
) {
  const { length, sampleRate: rate } = source;
  const sections = segments(length, rate, model);
  const output = stemOutput(source);
  const threads = workerCount(model, sections.length);
  const workers: Worker[] = [];
  let group = new AbortController();
  const abort = () => group.abort();
  signal.addEventListener('abort', abort, { once: true });
  function stop() {
    // A rejected sibling, timeout or cancellation must also detach every
    // pending listener and timer before attempting a one-core restart.
    abort();
    for (const worker of workers) {
      worker.onmessage = worker.onmessageerror = worker.onerror = null;
      worker.terminate();
    }
    workers.length = 0;
  }
  let last = -Infinity;
  let timer: number;
  function update(transfer: Transfer) {
    clearTimeout(timer);
    const now = performance.now();
    const { received, total, saved, retrying } = transfer;
    const publish = () => {
      last = performance.now();
      const stage = retrying
        ? 'Retrying download'
        : received === total
          ? 'Checking model'
          : saved === received
            ? 'Connecting'
            : 'Downloading model';
      report({ stage, transfer, fraction: received ? received / total : undefined, lastChange: now });
    };
    // Include a trailing update. If the last request stalls we still
    // show all the bytes that already arrived on other connections.
    if (received < total && !retrying && now - last < 85) timer = window.setTimeout(publish, 85 - (now - last));
    else publish();
  }
  try {
    // Overlap the worker's script request with the model transfer. A
    // blocked or failed early launch can still take the one-core path.
    const listening = new WeakSet<Worker>();
    const launch = () => {
      const worker = new Worker(new URL('./separate.worker.ts', import.meta.url), { type: 'module' });
      // Module evaluation can outlast a cache hit. Keep the acknowledgement
      // if it arrives during download, otherwise call() waits for it.
      worker.onmessage = ({ data }) => {
        if (data.listening) listening.add(worker);
      };
      workers.push(worker);
      return worker;
    };
    const count = model === 'umx' ? 1 : threads;
    let launchFailed = false;
    try {
      for (let i = 0; i < count; i++) {
        launch().onerror = (event) => {
          event.preventDefault();
          launchFailed = true;
        };
      }
    } catch {
      launchFailed = true;
    }
    let assets = await loadAssets(files, signal, update);
    clearTimeout(timer);
    const init = async (n: number) => {
      signal.throwIfAborted();
      if (!workers.length) launch();
      await Promise.all(
        workers.map((worker, index) => {
          // Retain only compressed input until a parallel launch succeeds.
          return call(
            worker,
            { type: 'start', model, rate, threads: n, compat: n === 1 && threads > 1, files: assets },
            n > 1 ? [] : assets,
            group.signal,
            n > 1 ? 14000 : 40000,
            index === 0 ? report : () => {},
            !listening.has(worker),
          );
        }),
      );
    };
    report({ stage: 'Starting separator' });
    try {
      if (launchFailed) throw Error('Could not load the separator. Reload the page and retry.');
      await init(threads);
    } catch (e) {
      if (signal.aborted || threads === 1) throw e;
      stop();
      group = new AbortController();
      report({ stage: 'Retrying on one core' });
      await init(1);
    }
    assets = [];
    const start = performance.now();
    // Count completed sections plus real work reported by each active
    // worker. CPU deadlines refresh on each step, even on slow browsers.
    const partial = new Float64Array(workers.length);
    let completed = 0;
    function processing(force = false) {
      const now = performance.now();
      if (!force && now - last < 95) return;
      last = now;
      const worked = partial.reduce((n, v) => n + v, completed);
      const fraction = worked / sections.length;
      report({
        stage: 'Separating stems',
        fraction: fraction || undefined,
        section: completed + 1,
        sectionEnd: Math.min(completed + workers.length, sections.length),
        sections: sections.length,
        eta: worked > 0.2 ? (((now - start) / 1000) * (1 - fraction)) / fraction : undefined,
      });
    }
    const schedule = async (worker: Worker, i: number) => {
      signal.throwIfAborted();
      const segment = sections[i];
      const planes = source.planes.map((_, c) => source.read(c, segment.start, segment.end - segment.start));
      return call(
        worker,
        { type: 'run', planes, segment },
        planes.map((x) => x.buffer),
        group.signal,
        120000,
        ({ fraction }) => {
          partial[i % workers.length] = fraction ?? 0;
          processing();
        },
      );
    };
    // One in-flight section per worker. Consume in time order so we can
    // overlap-add immediately. Refill each slot without waiting for the
    // entire group, even when some cores run slower on a phone.
    const dispatch = (worker: Worker, i: number) => {
      const result = schedule(worker, i);
      // Observe sibling failures now. An earlier section can fail before
      // the loop reaches this slot and all outstanding calls are aborted.
      void result.catch(() => {});
      return result;
    };
    const pending = workers.map(dispatch);
    for (let i = 0; i < sections.length; i++) {
      processing(i === 0);
      const slot = i % workers.length;
      const reply = await pending[slot];
      completed++;
      partial[slot] = 0;
      if (i + workers.length < sections.length) pending[slot] = dispatch(workers[slot], i + workers.length);
      for (const piece of reply.pieces) output.append(piece.samples, piece);
    }
    return output.finish(model);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    stop();
  }
}
