import { residentBlock, sharedPCM } from '../dsp/pcm';
import type { SampleSource } from './sampler';

export const sampleBlock = (n: number) =>
  sharedPCM ? new Float32Array(new SharedArrayBuffer(4 * n)) : new Float32Array(n);

// The odd taps of a 79-tap Blackman half-band. All noncentral even
// taps are zero. Store only every other octave (one extra third of
// the original data) for fast band-limited upward transposition.
export const halfWidth = 39;
const halfTaps = Array.from({ length: (halfWidth + 1) / 2 }, (_, k) => {
  const i = k * 2 + 1;
  const x = (Math.PI * i) / (halfWidth + 1);
  return (Math.sin((i * Math.PI) / 2) * (0.42 + 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x))) / (Math.PI * i);
});
const sum = 4 * halfTaps.reduce((a, b) => a + b);
for (let k = 0; k < halfTaps.length; k++) halfTaps[k] /= sum;
function half(src: Float32Array, share: boolean) {
  const n = Math.ceil(src.length / 2),
    out = share ? sampleBlock(n) : new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = i * 2;
    let v = src[j] * 0.5;
    if (j >= halfWidth && j + halfWidth < src.length) {
      for (let t = 0; t < halfTaps.length; t++) v += halfTaps[t] * (src[j - 1 - 2 * t] + src[j + 1 + 2 * t]);
    } else
      for (let t = 0; t < halfTaps.length; t++)
        v += halfTaps[t] * (src[Math.max(0, j - 1 - 2 * t)] + src[Math.min(src.length - 1, j + 1 + 2 * t)]);
    out[i] = v;
  }
  return out;
}
export function prepareLevels(planes: Float32Array[]) {
  const levels: Float32Array[][] = [];
  while (planes[0].length >= 256 && levels.length < 4) {
    planes = planes.map((p) => half(half(p, false), true));
    levels.push(planes);
  }
  return levels;
}
export function makeSample(
  name: string,
  rate: number,
  inputs: Float32Array[],
  id = crypto.randomUUID() as string,
): SampleSource {
  const planes = inputs.map(residentBlock);
  return {
    id,
    name: (name || 'Sample').slice(0, 512),
    rate,
    frames: planes[0].length,
    channels: planes.length,
    planes,
    levels: prepareLevels(planes),
  };
}
