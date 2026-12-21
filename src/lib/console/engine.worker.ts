import simd from '../dsp/separator.wasm?url';
import { audioBridge, recurrentEngine } from '../stems/recurrent';
import { PAGE_SIZE } from '../dsp/pcm';
import { chunks, Resampler } from '../dsp/resample';
import { Mixer, warmInserts, type Bank, type Planes } from './render';
import type { Plan } from './graph';

type Task =
  | { type: 'convert'; planes: Planes; ratio: number; shared: boolean }
  | { type: 'render'; plan: Plan; bank: Bank; channel: string; first: number; end: number };
const send = (message: unknown, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

async function convert({ planes, ratio, shared }: Extract<Task, { type: 'convert' }>) {
  // Only the existing SIMD sinc routine is used. No model or weights.
  const accelerator = await fetch(simd)
    .then((r) => r.arrayBuffer())
    .then((b) => recurrentEngine(new Uint8Array(b)))
    .then(audioBridge)
    .catch(() => null);
  const converter = new Resampler(ratio);
  const total = Math.max(1, Math.round(planes[0].length / ratio));
  const out = planes.map(
    () => new Float32Array(shared ? new SharedArrayBuffer(4 * total) : new ArrayBuffer(4 * total)),
  );
  let last = 0;
  for (const chunk of chunks(planes[0].length, ratio)) {
    const src = planes.map((p) => p.subarray(chunk.start, chunk.start + chunk.length));
    const result = accelerator
      ? accelerator.convert(src, ratio, chunk.start, chunk.offset, chunk.count)
      : converter.convert(src, chunk);
    out.forEach((p, i) => p.set(result[i], chunk.offset));
    if (chunk.offset - last > total / 100) {
      send({ type: 'progress', progress: chunk.offset / total });
      last = chunk.offset;
    }
  }
  send({ type: 'done', out }, shared ? [] : out.map((p) => p.buffer as ArrayBuffer));
}

function render({ plan, bank, channel, first, end }: Extract<Task, { type: 'render' }>) {
  const mixer = new Mixer(plan, bank);
  const target = mixer.nodes.get(channel);
  if (!target || !plan.frames) throw new Error('No audio on the timeline.');
  warmInserts(mixer, first, (at) => send({ type: 'progress', progress: at / end }));
  let peak = 0;
  for (let base = first; base < end; base += PAGE_SIZE) {
    const length = Math.min(PAGE_SIZE, end - base);
    const left = new Float32Array(length),
      right = new Float32Array(length);
    for (let pos = 0; pos < length; pos += mixer.capacity) {
      const count = Math.min(mixer.capacity, length - pos);
      mixer.process(base + pos, count);
      left.set(target.left.subarray(0, count), pos);
      right.set(target.right.subarray(0, count), pos);
    }
    peak = Math.max(peak, target.peakL, target.peakR);
    if (!Number.isFinite(peak)) throw new Error('Invalid signal in ' + channel + '. Check the channel gain.');
    send({ type: 'page', left, right, progress: (base + length) / end }, [left.buffer, right.buffer]);
  }
  send({ type: 'done', peak });
}

self.onmessage = async ({ data }: { data: Task }) => {
  try {
    if (data.type === 'convert') await convert(data);
    else render(data);
  } catch (e) {
    send({ type: 'error', message: (e as Error).message });
  }
};
