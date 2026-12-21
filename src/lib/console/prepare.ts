import { PcmAudio } from '../dsp/pcm';
import { isolate, neededMedia, type Plan } from './graph';
import type { Library, Region } from './model';
import { renderRange } from './render';
import type { Bank, Planes } from './render';
import { useConsole } from './session';

type Step = (progress: number) => void;
type Converted = { source: PcmAudio; rate: number; planes: Planes };
const cache = new Map<number, Converted>();
useConsole.subscribe(({ library }, prev) => {
  if (library !== prev.library)
    for (const [id, prepared] of cache) if (library.get(id)?.buffer !== prepared.source) cache.delete(id);
});
const shared = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated;
const memoryGiB = (globalThis.navigator as Navigator & { deviceMemory?: number })?.deviceMemory ?? 4;
const maxCache = Math.min(160, Math.max(32, 20 * memoryGiB)) * 1024 ** 2;
function remember(id: number, entry: Converted) {
  cache.delete(id);
  const size = (item: Converted) => item.planes.length * item.planes[0].byteLength;
  let total = size(entry);
  if (total > maxCache) return;
  for (const value of cache.values()) total += size(value);
  for (const [key, value] of cache) {
    if (total <= maxCache) break;
    cache.delete(key);
    total -= size(value);
  }
  cache.set(id, entry);
}
// Without cross-origin isolation each prepared plane is a disposable
// copy, transferred once. Editor pages never enter the transfer list.
export function transferBank(bank: Bank) {
  return shared ? [] : [...bank.values()].flatMap((planes) => planes.map((a) => a.buffer as ArrayBuffer));
}
const yieldThread = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Response = {
  type: 'done' | 'progress' | 'page' | 'error';
  out?: Planes;
  peak?: number;
  left?: Float32Array;
  right?: Float32Array;
  progress?: number;
  message?: string;
};
function work(
  payload: unknown,
  transfer: Transferable[],
  signal: AbortSignal,
  update: (message: Response) => void,
): Promise<Response> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
  let cancel: () => void;
  return new Promise<Response>((resolve, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    worker.onerror = () => reject(new Error('Audio worker stopped. Try a shorter session or lower sample rate.'));
    worker.onmessage = ({ data }: { data: Response }) => {
      if (data.type === 'error') reject(new Error(data.message));
      else if (data.type === 'done') resolve(data);
      else update(data);
    };
    worker.postMessage(payload, transfer);
  }).finally(() => {
    worker.terminate();
    signal.removeEventListener('abort', cancel);
  });
}

async function prepare(source: PcmAudio, rate: number, signal: AbortSignal, step: Step) {
  const convert = source.sampleRate !== rate;
  const planes: Planes = [];
  // History pages are immutable and never transferred or detached. Where
  // isolated, the mixer and the render worker share one private read copy.
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    const plane = new Float32Array(
      shared && !convert ? new SharedArrayBuffer(4 * source.length) : new ArrayBuffer(4 * source.length),
    );
    for (let i = 0; i < source.length; i += 1048576) {
      signal.throwIfAborted();
      source.copyTo(plane, i, channel, i, Math.min(1048576, source.length - i));
      if (i && i % 4194304 === 0) await yieldThread();
    }
    planes.push(plane);
  }
  if (!convert) return planes;
  const response = await work(
    { type: 'convert', planes, shared, ratio: source.sampleRate / rate },
    planes.map((p) => p.buffer as ArrayBuffer),
    signal,
    (data) => step(data.progress),
  );
  return response.out;
}

export async function prepareBank(plan: Plan, library: Library, signal: AbortSignal, step: Step, loaded?: Bank) {
  const bank: Bank = new Map();
  const ids = neededMedia(plan);
  if (loaded) for (const id of loaded.keys()) ids.delete(id);
  for (const id of ids) {
    signal.throwIfAborted();
    const source = library.get(id).buffer;
    const cached = cache.get(id);
    let planes = cached?.source === source && cached.rate === plan.rate ? cached.planes : null;
    if (!planes) {
      planes = await prepare(source, plan.rate, signal, (p) => step((bank.size + p) / ids.size));
      signal.throwIfAborted();
    }
    if (shared && useConsole.getState().library.get(id)?.buffer === source)
      remember(id, { source, rate: plan.rate, planes });
    bank.set(id, planes);
    step(bank.size / ids.size);
  }
  return bank;
}

export async function renderChannel(
  input: Plan,
  library: Library,
  channel: string,
  signal: AbortSignal,
  step: Step,
  range?: Region,
) {
  const plan = isolate(input, channel);
  if (!plan.frames) throw new Error('Add audio to the timeline first.');
  const { first, end } = renderRange(plan, range);
  const bank = await prepareBank(plan, library, signal, (p) => step(p * 0.18));
  const pages: Planes[] = [[], []];
  const { peak } = await work(
    { type: 'render', plan, bank, channel, first, end },
    transferBank(bank),
    signal,
    (data) => {
      if (data.type === 'page') {
        pages[0].push(data.left);
        pages[1].push(data.right);
      }
      step(0.18 + 0.82 * data.progress);
    },
  );
  return { audio: PcmAudio.fromPages(pages, plan.rate, end - first), peak };
}
