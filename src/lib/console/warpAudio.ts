import { PAGE_SIZE, PcmAudio, SLAB_SIZE, sharedPCM } from '../dsp/pcm';
import { yieldToBrowser } from '../dsp/yield';
import { neutralTime } from '../processors/warp';
import { warpWindow, type ClipWarp, type Library } from './model';
import type { Plan, Voice } from './graph';
import type { Bank } from './render';
import type { WarpRequest, WarpResponse } from './warpRender';

type Step = (progress: number) => void;
type Task = {
  input: PcmAudio;
  edit: ClipWarp;
  controller: AbortController;
  listeners: Set<Step>;
  progress: number;
  result: Promise<PcmAudio>;
};
type Ready = { input: PcmAudio; edit: ClipWarp; audio: PcmAudio; bytes: number };
const transient = new Set<Task>();
const cache = new Set<Ready>();
const cachedByInput = new WeakMap<PcmAudio, Map<ClipWarp, Ready>>();
// An arrangement can contain hundreds of tiny time maps. Limit their
// metadata independently of the PCM budget. The old ceiling of 48
// entries evicted still-needed hits in a single pass through a score.
const maxEntries = 512;
const memory = (globalThis.navigator as Navigator & { deviceMemory?: number })?.deviceMemory ?? 4;
const budget = Math.min(256, Math.max(48, 32 * memory)) * 1024 ** 2;
let bytes = 0;
// A batch of short clips can reuse its worker and compiled stretch kernel.
// Never return a cancelled worker to the pool. A queued message could
// otherwise be mistaken for the next job's audio.
const idleWorkers = new Map<Worker, ReturnType<typeof setTimeout>>();
function borrow() {
  const worker = idleWorkers.keys().next().value;
  if (!worker) return new Worker(new URL('./warp.worker.ts', import.meta.url), { type: 'module' });
  clearTimeout(idleWorkers.get(worker));
  idleWorkers.delete(worker);
  return worker;
}
function discard(worker: Worker) {
  clearTimeout(idleWorkers.get(worker));
  idleWorkers.delete(worker);
  worker.terminate();
}
function recycle(worker: Worker) {
  worker.onmessage = null;
  if (idleWorkers.size >= 2) return discard(worker);
  worker.onerror = worker.onmessageerror = () => discard(worker);
  idleWorkers.set(
    worker,
    setTimeout(() => discard(worker), 400),
  );
}

function release(r: Ready) {
  if (!cache.delete(r)) return;
  cachedByInput.get(r.input)?.delete(r.edit);
  bytes -= r.bytes;
}
export function releaseWarps(library: Library) {
  const inputs = new Set(Array.from(library.values(), (m) => m.buffer));
  for (const r of cache) if (!inputs.has(r.input)) release(r);
  for (const t of transient) if (!inputs.has(t.input)) t.controller.abort();
  if (!inputs.size) for (const worker of idleWorkers.keys()) discard(worker);
}

// Borrow contiguous shared PCM. Fallback copies belong to this job alone,
// so transfer can never detach pages used by Editor, Session undo or A/B.
async function sourcePages(input: PcmAudio, start: number, length: number, signal: AbortSignal, step: Step) {
  let deadline = performance.now() + 5;
  const pages: Float32Array[][] = input.planes.map(() => []);
  const transfer: ArrayBuffer[] = [];
  for (let i = 0; i < length; i += SLAB_SIZE) {
    const count = Math.min(length - i, SLAB_SIZE);
    for (let c = 0; c < pages.length; c++) {
      let block: Float32Array = sharedPCM ? input.sharedView(c, start + i, count) : undefined;
      if (!block) {
        block = new Float32Array(count);
        input.copyTo(block, 0, c, start + i, count);
        transfer.push(block.buffer as ArrayBuffer);
      }
      for (let j = 0; j < count; j += PAGE_SIZE) pages[c].push(block.subarray(j, j + PAGE_SIZE));
    }
    if (performance.now() >= deadline) {
      step((i + count) / length);
      await yieldToBrowser();
      signal.throwIfAborted();
      deadline = performance.now() + 5;
    }
  }
  return { pages, transfer };
}
async function render(input: PcmAudio, edit: ClipWarp, signal: AbortSignal, step: Step) {
  const { start, count, output, rate } = warpWindow(edit, input);
  if (!count) throw new Error('The original audio is no longer available at this clip position.');
  const neutral = neutralTime(edit);
  if (neutral && !start && count === input.length) return input;
  if (output * input.numberOfChannels > 160_000_000)
    throw new Error('The stretched clip would be too large. Shorten it or split it before stretching.');
  const { pages, transfer } = await sourcePages(input, start, count, signal, (p) => step(neutral ? p : p * 0.12));
  signal.throwIfAborted();
  if (neutral) return PcmAudio.fromPages(pages, rate, count);
  // Node-side render tests use the same kernel without a browser worker.
  if (typeof Worker === 'undefined') {
    const { renderWarp } = await import('./warpRender');
    return PcmAudio.fromPages(await renderWarp({ pages, rate, length: count, edit }, step), rate, output);
  }
  const worker = borrow();
  let cancel: () => void;
  let completed = false;
  return new Promise<PcmAudio>((resolve, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    worker.onerror = worker.onmessageerror = () =>
      reject(new Error('The time-stretch worker stopped. Reduce the clip length and try again.'));
    worker.onmessage = ({ data }: MessageEvent<WarpResponse>) => {
      if (data.error) reject(new Error(data.error));
      else if (data.pages) {
        try {
          const audio = PcmAudio.fromPages(data.pages, rate, output);
          completed = true;
          resolve(audio);
        } catch (error) {
          reject(error);
        }
      } else if (data.progress != null) step(0.12 + 0.88 * data.progress);
    };
    worker.postMessage({ pages, rate, length: count, edit } satisfies WarpRequest, transfer);
  }).finally(() => {
    signal.removeEventListener('abort', cancel);
    if (completed && !signal.aborted) recycle(worker);
    else discard(worker);
  });
}

export function cachedWarp(input: PcmAudio, edit: ClipWarp) {
  const r = cachedByInput.get(input)?.get(edit);
  if (!r) return;
  cache.delete(r);
  cache.add(r);
  return r.audio;
}

// An idle preview, transport start, matching and offline print can ask for
// the same version. Cancel a worker only after its last consumer leaves.
export async function warpAudio(input: PcmAudio, edit: ClipWarp, signal: AbortSignal, step: Step = () => {}) {
  signal.throwIfAborted();
  const hit = cachedWarp(input, edit);
  if (hit) {
    step(1);
    return hit;
  }
  let task = Array.from(transient).find((t) => t.input === input && t.edit === edit && !t.controller.signal.aborted);
  if (!task) {
    const controller = new AbortController();
    const t: Task = { input, edit, controller, progress: 0, listeners: new Set(), result: undefined };
    transient.add(t);
    t.result = render(input, edit, controller.signal, (p) => {
      t.progress = p;
      for (const listener of t.listeners) listener(p);
    })
      .then((audio) => {
        controller.signal.throwIfAborted();
        const size = input === audio ? 0 : audio.length * 4 * audio.numberOfChannels;
        if (size <= budget) {
          while (cache.size >= maxEntries || bytes + size > budget) release(cache.values().next().value);
          const entry = { input, edit, audio, bytes: size };
          bytes += size;
          cache.add(entry);
          let edits = cachedByInput.get(input);
          if (!edits) cachedByInput.set(input, (edits = new Map()));
          edits.set(edit, entry);
        }
        return audio;
      })
      .finally(() => transient.delete(t));
    task = t;
  }
  const listener = (p: number) => step(p);
  step(task.progress);
  task.listeners.add(listener);
  let cancel: () => void;
  try {
    return await new Promise<PcmAudio>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      task.result.then(resolve, reject);
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    task.listeners.delete(listener);
    if (!task.listeners.size && transient.has(task)) task.controller.abort();
  }
}

export function warpedVoices(plan: Plan, loaded?: Bank) {
  const work = new Map<number, Voice['warped']>();
  for (const channel of plan.channels)
    for (const v of channel.voices) if (v.warped && !loaded?.has(v.source)) work.set(v.source, v.warped);
  return work;
}

// Limit work in flight on phones and on large multichannel clips. A
// parallel launch must allow for both source staging and output storage.
function footprint(input: PcmAudio, edit: ClipWarp) {
  const { count, output } = warpWindow(edit, input);
  return (count + output) * input.numberOfChannels * 4;
}
function concurrency(jobs: ReturnType<typeof warpedVoices>, library: Library) {
  if (jobs.size < 2 || memory < 4 || (globalThis.navigator?.hardwareConcurrency ?? 1) < 4) return 1;
  for (const { document, edit } of jobs.values())
    if (footprint(library.get(document).buffer, edit) > budget / 2) return 1;
  return 2;
}

// Opening a saved arrangement should warm its edited clips before Play.
// Reserve at least half the cache for explicit edits. Skip sources that
// would displace work the musician has already asked us to render.
export function stageWarps(plan: Plan, library: Library, busy: () => boolean) {
  const jobs = warpedVoices(plan);
  if (!jobs.size) return;
  let spare = Math.min(budget / 2, budget - bytes);
  let slots = maxEntries - cache.size;
  for (const [id, { document, edit }] of jobs) {
    const input = library.get(document).buffer;
    const cost = footprint(input, edit);
    if (!slots || cost > spare || input.streaming || cachedWarp(input, edit)) jobs.delete(id);
    else {
      spare -= cost;
      slots--;
    }
  }
  if (!jobs.size) return;
  const stop = new AbortController();
  const queue = jobs.values();
  async function fill() {
    while (!busy() && !stop.signal.aborted) {
      const next = queue.next();
      if (next.done) return;
      const { document, edit } = next.value;
      await warpAudio(library.get(document).buffer, edit, stop.signal);
    }
  }
  const start = () => {
    if (stop.signal.aborted) return;
    // Play can join an in-flight render and takes over the remaining jobs.
    for (let i = 0, n = concurrency(jobs, library); i < n; i++)
      void fill().catch(() => {
        /* Retry on explicit Play. */
      });
  };
  const idle = typeof requestIdleCallback === 'function';
  const handle = idle ? requestIdleCallback(start, { timeout: 500 }) : window.setTimeout(start, 70);
  return () => {
    stop.abort();
    if (idle) cancelIdleCallback(handle);
    else window.clearTimeout(handle);
  };
}
export async function withWarpedMedia(
  jobs: ReturnType<typeof warpedVoices>,
  library: Library,
  signal: AbortSignal,
  step: Step,
) {
  const result = new Map(library);
  signal.throwIfAborted();
  // Acquire all hits before a miss can evict one. With a working set
  // larger than the budget, sequentially rendering misses in track order
  // used to flush the rest of the timeline just before reaching it.
  const pending: [number, Voice['warped']][] = [];
  for (const [id, job] of jobs) {
    const source = library.get(job.document);
    const buffer = cachedWarp(source.buffer, job.edit);
    if (buffer) result.set(id, { ...source, id, buffer });
    else pending.push([id, job]);
  }
  const queue = pending.values();
  let done = jobs.size - pending.length;
  if (done) step(done / jobs.size);
  signal.throwIfAborted();
  if (!pending.length) return result;
  const group = new AbortController();
  const abort = () => group.abort(signal.reason);
  async function next() {
    for (const [id, { document, edit }] of queue) {
      const source = library.get(document);
      let last = 0;
      const report = (p: number) => {
        done += p - last;
        last = p;
        step(Math.min(1, done / jobs.size));
      };
      const buffer = await warpAudio(source.buffer, edit, group.signal, report);
      group.signal.throwIfAborted();
      result.set(id, { ...source, id, buffer });
      report(1);
    }
  }
  signal.addEventListener('abort', abort, { once: true });
  try {
    await Promise.all(Array.from({ length: concurrency(jobs, library) }, next));
  } finally {
    group.abort();
    signal.removeEventListener('abort', abort);
  }
  return result;
}
