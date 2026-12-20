import type { Mark } from './changes';
import { CrossoverBlocks } from './prediction';
import { fft, inverseFft } from '../fft';
import { zeroPhaseHighpass } from './stereoWidth';

export const lowStride = (rate: number, limit: number) => Math.max(1, Math.floor(rate / Math.max(2400, 6 * limit)));

// Analyse only the complement of the zero-phase crossover. Its eighth-
// order roll-off also rejects the images that would alias into our passband.
export function lowBand(input: Float32Array, rate: number, limit: number, hop: number) {
  const stride = lowStride(rate, limit);
  const step = stride * hop;
  const hz = Math.min(limit, 0.43 * rate);
  const low = new Float32Array(Math.ceil(input.length / stride));
  const frames = Math.ceil(input.length / step);
  const upper = new Float64Array(frames);
  const windows = new CrossoverBlocks(rate, input.length, Math.min(hz, rate * 0.5 - hz), step);
  const { pad, block } = windows;
  const scratch = new Float32Array(windows.size);
  for (let start = 0; start < input.length; start += block) {
    const source = windows.read(input, start);
    const high = scratch.subarray(0, source.length);
    high.set(source);
    zeroPhaseHighpass(high, rate, hz);
    const end = Math.min(input.length, start + block);
    for (let i = start; i < end; i += stride) low[i / stride] = input[i] - high[pad + i - start];
    for (let j = start; j < end; j += step) {
      const stop = Math.min(end, j + step);
      let power = 0;
      for (let i = j; i < stop; i++) power += high[pad + i - start] ** 2;
      upper[j / step] = power / (stop - j);
    }
  }
  return { low, upper, step, stride, sr: rate / stride };
}

// Reconstruct the removed low band at the original sample instants. A
// normalized windowed sinc avoids imaging the residual into quiet treble.
export function subtract(x: Float32Array, low: Float32Array, stride: number, mark?: Mark) {
  const size = 16;
  const weights = new Float64Array(size * stride);
  for (let p = 1; p < stride; p++) {
    let sum = 0;
    for (let k = 0; k < size; k++) {
      const a = Math.PI * (k + 1 - size / 2 - p / stride);
      const w = (Math.sin(a) / a) * (0.42 + 0.5 * Math.cos(a / 8) + 0.08 * Math.cos(a / 4));
      weights[p * size + k] = w;
      sum += w;
    }
    for (let k = 0; k < size; k++) weights[p * size + k] /= sum;
  }
  const padded = new Float32Array(low.length + size);
  padded.set(low, size / 2 - 1);
  padded.fill(low[0], 0, size / 2 - 1);
  padded.fill(low[low.length - 1], low.length + size / 2 - 1);
  // Skip only runs whose entire interpolation footprint is empty.
  // Hoist each input tap across all phases at this sample.
  let from = 0;
  for (let j = 0; j < low.length; ) {
    if (!padded[j]) {
      let end = j + 1;
      while (end < padded.length && !padded[end]) end++;
      if (end - j >= size) {
        if (j > from) mark?.(from * stride, j * stride);
        from = j = end - size + 1;
        continue;
      }
    }
    const i = j * stride;
    x[i] -= low[j];
    const a = padded[j],
      b = padded[j + 1],
      c = padded[j + 2],
      d = padded[j + 3],
      e = padded[j + 4],
      f = padded[j + 5],
      g = padded[j + 6],
      h = padded[j + 7];
    const q = padded[j + 8],
      r = padded[j + 9],
      s = padded[j + 10],
      t = padded[j + 11],
      u = padded[j + 12],
      v = padded[j + 13],
      w = padded[j + 14],
      z = padded[j + 15];
    for (let p = 1; p < stride && i + p < x.length; p++) {
      const k = p * size;
      x[i + p] -=
        a * weights[k] +
        b * weights[k + 1] +
        c * weights[k + 2] +
        d * weights[k + 3] +
        e * weights[k + 4] +
        f * weights[k + 5] +
        g * weights[k + 6] +
        h * weights[k + 7] +
        q * weights[k + 8] +
        r * weights[k + 9] +
        s * weights[k + 10] +
        t * weights[k + 11] +
        u * weights[k + 12] +
        v * weights[k + 13] +
        w * weights[k + 14] +
        z * weights[k + 15];
    }
    j++;
  }
  if (from < low.length) mark?.(from * stride, x.length);
}

// Integer overlap on periodic Hann windows gives a constant sum of
// squared windows. Add the masked difference at the detector sample rate.
export function lowTransform(low: Float32Array, size: number, hop: number) {
  const win = Float64Array.from({ length: size }, (_, j) => 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / size));
  const scale = (8 * hop) / (3 * size);
  const r = new Float64Array(size),
    i = new Float64Array(size),
    power = new Float64Array(size / 2 + 1);
  const residual = new Float32Array(low.length);
  const relative = 16 / (3 * size * size);
  function read(center: number) {
    const start = center - size / 2;
    i.fill(0);
    for (let j = 0; j < size; j++) r[j] = (low[j + start] ?? 0) * win[j];
    fft(r, i);
    for (let k = 0; k <= size / 2; k++) power[k] = relative * (r[k] ** 2 + i[k] ** 2);
    power[0] *= 0.5;
    return power;
  }
  function add(center: number, mask: Float64Array) {
    for (let k = 0; k < mask.length; k++) {
      r[k] *= mask[k];
      i[k] *= mask[k];
      if (k > 0) {
        r[size - k] = r[k];
        i[size - k] = -i[k];
      }
    }
    r.fill(0, mask.length, size - mask.length + 1);
    i.fill(0, mask.length, size - mask.length + 1);
    inverseFft(r, i);
    const start = center - size / 2;
    for (let j = Math.max(-start, 0); j < Math.min(low.length - start, size); j++)
      residual[start + j] += r[j] * win[j] * scale;
  }
  return { read, add, residual, r, i };
}
