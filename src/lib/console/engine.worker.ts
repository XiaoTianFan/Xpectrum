import { sharedPCM } from '../dsp/pcm';
import { SLAB } from './source';
import { Mixer, warmInserts, type Bank } from './render';
import type { Plan } from './graph';

type Task = { type: 'render'; plan: Plan; bank: Bank; channel: string; first: number; end: number; editor: boolean };
const send = (message: unknown, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

function render({ plan, bank, channel, first, end, editor }: Task) {
  const mixer = new Mixer(plan, bank);
  const target = mixer.nodes.get(channel);
  if (!target || !plan.frames) throw new Error('No audio on the timeline.');
  warmInserts(mixer, first, (at) => send({ type: 'progress', progress: at / end }));
  let peak = 0;
  // Send one contiguous slab instead of eight separate page messages.
  // An Editor return can immediately feed the Console without a copy.
  const share = editor && sharedPCM;
  const allocate = (n: number) => (share ? new Float32Array(new SharedArrayBuffer(n * 4)) : new Float32Array(n));
  for (let base = first; base < end; base += SLAB) {
    const length = Math.min(SLAB, end - base);
    const left = allocate(length),
      right = allocate(length);
    for (let pos = 0; pos < length; pos += mixer.capacity) {
      const count = Math.min(mixer.capacity, length - pos);
      mixer.process(base + pos, count);
      left.set(target.left.subarray(0, count), pos);
      right.set(target.right.subarray(0, count), pos);
    }
    peak = Math.max(peak, target.peakL, target.peakR);
    if (!Number.isFinite(peak)) throw new Error('Invalid signal in ' + channel + '. Check the channel gain.');
    send({ type: 'page', left, right, progress: (base + length) / end }, share ? [] : [left.buffer, right.buffer]);
  }
  send({ type: 'done', peak });
}

self.onmessage = async ({ data }: { data: Task }) => {
  try {
    render(data);
  } catch (e) {
    send({ type: 'error', message: (e as Error).message });
  }
};
