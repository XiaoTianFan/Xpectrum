import type { Mark } from './changes';
import { CrossoverBlocks } from './prediction';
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

// Pack the even and odd samples as a single half-size complex transform.
// Each detector reuses these permutations, rotations and work buffers for
// every hop. Split conjugate pairs as we read the spectrum, then recombine
// only the masked frequencies when synthesizing the part to subtract.
export function lowTransform(low: Float32Array, size: number, hop: number) {
  const half = size >> 1;
  const phase = (2 * Math.PI) / size;
  const win = Float64Array.from({ length: size }, (_, j) => 0.5 - 0.5 * Math.cos(phase * j));
  const cos = Float64Array.from({ length: half }, (_, k) => Math.cos(phase * k)),
    sin = Float64Array.from({ length: half }, (_, k) => Math.sin(phase * k));
  const reversed = new Int32Array(half);
  for (let k = 1; k < half; k++) reversed[k] = (reversed[k >> 1] >> 1) | ((k & 1) * (half >> 1));

  const a = new Float64Array(half),
    b = new Float64Array(half);
  const r = new Float64Array(half + 1),
    i = new Float64Array(half + 1),
    power = new Float64Array(half + 1);
  const residual = new Float32Array(low.length);
  const scale = (8 * hop) / (3 * size * size);
  const relative = 16 / (3 * size * size);

  function transform() {
    // Fuse the first radix-2 stages (all coefficients are ±1 or ±i).
    for (let j = 0; j < half; j += 4) {
      const r0 = a[j] + a[j + 1],
        r1 = a[j] - a[j + 1],
        r2 = a[j + 2] + a[j + 3],
        r3 = a[j + 2] - a[j + 3];
      const i0 = b[j] + b[j + 1],
        i1 = b[j] - b[j + 1],
        i2 = b[j + 2] + b[j + 3],
        i3 = b[j + 2] - b[j + 3];
      a[j] = r0 + r2;
      a[j + 1] = r1 + i3;
      a[j + 2] = r0 - r2;
      a[j + 3] = r1 - i3;
      b[j] = i0 + i2;
      b[j + 1] = i1 - r3;
      b[j + 2] = i0 - i2;
      b[j + 3] = i1 + r3;
    }
    for (let jump = 4; jump < half; jump <<= 1) {
      const stride = half / jump;
      for (let start = 0; start < half; start += jump * 2) {
        for (let j = start, k = 0; j < start + jump; j++, k += stride) {
          const v = j + jump;
          const tr = cos[k] * a[v] + sin[k] * b[v],
            ti = cos[k] * b[v] - sin[k] * a[v];
          a[v] = a[j] - tr;
          b[v] = b[j] - ti;
          a[j] += tr;
          b[j] += ti;
        }
      }
    }
  }
  function read(center: number) {
    const start = center - half;
    for (let j = 0; j < half; j++) {
      const n = 2 * j,
        k = reversed[j];
      a[k] = (low[start + n] ?? 0) * win[n];
      b[k] = (low[start + n + 1] ?? 0) * win[n + 1];
    }
    transform();
    r[0] = a[0] + b[0];
    r[half] = a[0] - b[0];
    for (let k = 1; k <= half / 2; k++) {
      const h = half - k;
      const er = (a[k] + a[h]) * 0.5,
        ei = (b[k] - b[h]) * 0.5;
      const oddR = (b[k] + b[h]) * 0.5,
        oddI = (a[h] - a[k]) * 0.5;
      const tr = cos[k] * oddR + sin[k] * oddI,
        ti = cos[k] * oddI - sin[k] * oddR;
      r[k] = er + tr;
      i[k] = ei + ti;
      r[h] = er - tr;
      i[h] = ti - ei;
    }
    power[0] = relative * 0.5 * r[0] * r[0];
    for (let k = 1; k < half; k++) power[k] = relative * (r[k] * r[k] + i[k] * i[k]);
    power[half] = relative * 0.5 * r[half] * r[half];
    return power;
  }
  function add(center: number, mask: Float64Array) {
    const dc = r[0] * mask[0],
      nyquist = r[half] * (mask[half] ?? 0);
    a[0] = dc + nyquist;
    b[0] = nyquist - dc;
    // Conjugating the packed signal lets us use the forward kernel for
    // the inverse. Fold both normalization factors into overlap-add.
    for (let k = 1; k <= half / 2; k++) {
      const h = half - k;
      const u = reversed[k],
        v = reversed[h];
      const left = mask[k] ?? 0,
        right = mask[h] ?? 0;
      const xr = r[k] * left,
        xi = i[k] * left,
        yr = r[h] * right,
        yi = i[h] * right;
      const er = xr + yr,
        ei = xi - yi;
      const oddR = cos[k] * (xr - yr) - sin[k] * (xi + yi),
        oddI = cos[k] * (xi + yi) + sin[k] * (xr - yr);
      a[u] = er - oddI;
      b[u] = -ei - oddR;
      a[v] = er + oddI;
      b[v] = ei - oddR;
    }
    transform();
    const start = center - half;
    for (let j = Math.max(-start, 0); j < Math.min(low.length - start, size); j++) {
      residual[start + j] += (j & 1 ? -b[j >> 1] : a[j >> 1]) * win[j] * scale;
    }
  }
  return { read, add, residual, r, i };
}
