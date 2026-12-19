import { inflate } from './inflate';
import { acceleration, loadUnmix, predictUnmix, recurrentEngine } from './recurrent';
import type { Infer } from './network';

// Each worker owns exactly one group of networks. No copies of another
// group's weights, samples or inference state are kept in its heap.
export async function prepareGroup(
  engine: Uint8Array,
  offset: number,
  weights: ArrayBuffer[],
  compat: boolean,
  done?: () => void,
) {
  const kernel = await recurrentEngine(engine);
  const slots: number[] = [];
  for (const [i, file] of weights.entries()) {
    slots.push(offset + i);
    loadUnmix(kernel, offset + i, await inflate([file], compat));
  }
  const predict: Infer = async (x, frames) => predictUnmix(kernel, slots, x, frames, done);
  return { predict, dsp: acceleration(kernel) };
}
