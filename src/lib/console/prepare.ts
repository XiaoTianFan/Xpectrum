import kernelUrl from '../dsp/console.wasm?url';
import { buildBank, printWindow, releaseClosed, transferBank, type Window } from './bank';
import { reserveAhead } from './ahead';
import type { Source } from './source';
import { PAGE_SIZE, PcmAudio, sharedPCM } from '../dsp/pcm';
import type { GrowingSpectrum } from '../audioEngine';
import { isolate, type Plan } from './graph';
import type { Library, Region } from './model';
import { renderRange } from './render';
import type { Bank, Planes } from './render';
import { useConsole } from './session';
import { releaseWarps, warpedVoices, withWarpedMedia } from './warpAudio';

type Step = (progress: number) => void;
useConsole.subscribe(({ library }, prev) => {
  if (library !== prev.library) {
    releaseClosed(library);
    releaseWarps(library);
  }
});
export { transferBank };

let kernel: Promise<Uint8Array | undefined>;
function simd() {
  return (kernel ??= fetch(kernelUrl)
    .then((r) => r.arrayBuffer())
    .then((b) => new Uint8Array(b))
    .then((bytes) => (WebAssembly.validate(bytes) ? bytes : undefined))
    .catch(() => undefined));
}

// Small sessions already fit easily in one callback. For larger banks,
// let one dedicated worker stay ahead using an upper bound of 16 MiB.
// Console can always render directly if the extra worker is unavailable.
export function prepareAhead(bank: Bank, rate: number) {
  if (!sharedPCM || !globalThis.Worker) return;
  const sources: Source[] = [];
  let cost = 0,
    channels = 0;
  for (const media of bank.values()) {
    if (Array.isArray(media) || !media.filter) continue;
    const n = media.blocks[0].length;
    if (channels + n > 128) break;
    channels += n;
    cost += n * rate * media.filter.taps * (media.filter.simd ? 1 : 5);
    sources.push(media);
  }
  if (cost < 8 * 48000 * 192) return;
  let worker: Worker;
  try {
    const wake = new Int32Array(new SharedArrayBuffer(8));
    for (const source of sources) source.ahead = reserveAhead(source.blocks[0].length, wake);
    worker = new Worker(new URL('./ahead.worker.ts', import.meta.url), { type: 'module' });
    const stop = () => {
      Atomics.store(wake, 1, 1);
      Atomics.store(wake, 0, 1);
      Atomics.notify(wake, 0);
      worker.terminate();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      stop();
    };
    worker.postMessage(sources);
    return stop;
  } catch {
    worker?.terminate();
    for (const source of sources) delete source.ahead;
  }
}

type Response = {
  type: 'done' | 'progress' | 'page' | 'error';
  peak?: number;
  left?: Float32Array;
  right?: Float32Array;
  progress?: number;
  message?: string;
};

const spawnRenderer = () => new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
let staged: Worker;

// The dialog gives the browser time to load the offline mixer. This
// worker holds no samples until Render. Closing the dialog cancels it.
export function warmMixdown() {
  if (staged) return;
  try {
    const idle = (staged = spawnRenderer());
    const close = () => {
      if (idle !== staged) return;
      staged = undefined;
      idle.terminate();
    };
    idle.onerror = close;
    return close;
  } catch {
    // Retry on Render so failures are reported in the normal UI.
  }
}

function work(
  payload: object,
  prepare: (signal: AbortSignal) => Promise<Bank>,
  signal: AbortSignal,
  update: (message: Response) => void,
): Promise<Response> {
  signal.throwIfAborted();
  const worker = staged ?? spawnRenderer();
  staged = undefined;
  let cancel: () => void;
  const setup = new AbortController();
  return new Promise<Response>((resolve, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    worker.onerror = () => reject(new Error('Audio worker stopped. Try a shorter session or lower sample rate.'));
    worker.onmessage = ({ data }: { data: Response }) => {
      if (data.type === 'error') reject(new Error(data.message));
      else if (data.type === 'done') resolve(data);
      else {
        try {
          update(data);
        } catch (error) {
          reject(error);
        }
      }
    };
    void prepare(setup.signal)
      .then((bank) => {
        if (!setup.signal.aborted) worker.postMessage({ ...payload, bank }, transferBank(bank));
      })
      .catch(reject);
  }).finally(() => {
    setup.abort();
    worker.terminate();
    signal.removeEventListener('abort', cancel);
  });
}

export async function prepareBank(
  plan: Plan,
  library: Library,
  signal: AbortSignal,
  step: Step,
  loaded?: Bank,
  range?: Window,
) {
  const work = warpedVoices(plan, loaded);
  if (!work.size) return buildBank(plan, library, signal, step, simd, loaded, range);
  const media = await withWarpedMedia(work, library, signal, (p) => step(p * 0.85));
  return buildBank(plan, media, signal, (p) => step(0.85 + 0.15 * p), simd, loaded, range);
}

export async function renderChannel(
  input: Plan,
  library: Library,
  channel: string,
  signal: AbortSignal,
  step: Step,
  range?: Region,
  growing?: GrowingSpectrum,
) {
  let plan = isolate(input, channel);
  if (!plan.frames) throw new Error('Add audio to the timeline first.');
  const { first, end } = renderRange(plan, range);
  const window = range ? { first, end } : undefined;
  if (window) plan = printWindow(plan, window);
  const pages: Planes[] = [[], []];
  let length = 0;
  const { peak } = await work(
    { type: 'render', plan, channel, first, end, editor: !!growing },
    (cancel) => prepareBank(plan, library, cancel, (p) => step(p * 0.18), undefined, window),
    signal,
    (data) => {
      if (data.type === 'page') {
        for (let i = 0; i < data.left.length; i += PAGE_SIZE) {
          pages[0].push(data.left.subarray(i, i + PAGE_SIZE));
          pages[1].push(data.right.subarray(i, i + PAGE_SIZE));
        }
        length += data.left.length;
        growing?.append(pages, plan.rate, length);
      }
      step(0.18 + 0.82 * data.progress);
    },
  );
  return { audio: PcmAudio.fromPages(pages, plan.rate, end - first), peak };
}
