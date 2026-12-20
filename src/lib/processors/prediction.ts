import type { PcmAudio } from '../dsp/pcm';

// Burg reflection coefficients. A gap uses two disjoint contexts
// and a prediction-error polynomial. A single edge needs only the
// reflection coefficients and final state of a synthesis lattice.
export function burg(
  f: Float64Array,
  b: Float64Array,
  l: number,
  r: number,
  p: number,
  power: number,
  a: Float64Array,
  state?: Float64Array,
) {
  if (!power) return 0;
  if (!state) {
    a.fill(0);
    a[0] = 1;
  }
  let order = 0,
    cross = 0,
    energy = 0;
  for (let s = 0; s <= (r ? 1 : 0); s++) {
    const begin = s ? l + 1 : 1,
      stop = s ? l + r : l;
    for (let j = begin; j < stop; j++) {
      const u = f[j],
        v = b[j - 1];
      cross += u * v;
      energy += u * u + v * v;
    }
  }
  for (let k = 1; k <= p; k++) {
    if (energy < power * 1e-10) break;
    const alpha = (-2 * cross) / (energy + power * 1e-8);
    if (state) state[k - 1] = b[l - 1];
    else
      for (let j = 1; j <= k / 2; j++) {
        const t = a[j];
        a[j] += alpha * a[k - j];
        if (j !== k - j) a[k - j] += alpha * t;
      }
    a[k] = alpha;
    order = k;
    if (k === p) break;
    cross = energy = 0;
    // Fold the next correlation scan into this lattice update. Read the
    // old backward error before replacing it. Each side starts afresh.
    for (let s = 0; s <= (r ? 1 : 0); s++) {
      const begin = s ? l + k : k,
        stop = s ? l + r : l;
      let v = b[begin - 1],
        prev = v + alpha * f[begin];
      const next = b[begin];
      f[begin] += alpha * v;
      b[begin] = prev;
      v = next;
      for (let j = begin + 1; j < stop; j++) {
        const u = f[j],
          w = u + alpha * v,
          t = v + alpha * u;
        v = b[j];
        f[j] = w;
        b[j] = t;
        cross += w * prev;
        energy += w * w + prev * prev;
        prev = t;
      }
    }
  }
  return order;
}

// Only extrapolate a repeating edge if whole cycles match in the
// neighboring audio. The left and right searches are independent.
export function edgePeriod(x: Float32Array, rate: number, right: boolean, dc = 0) {
  const limit = Math.min(Math.floor(rate * 0.08), Math.floor(x.length / 2));
  const count = Math.min(limit, Math.ceil(rate * 0.055)),
    min = Math.ceil(rate * 0.004);
  if (count < min || count < 48) return 0;
  const base = right ? x.length - count : 0,
    sign = right ? -1 : 1;
  const probes = Array.from(
    { length: 32 },
    (_, j) => Math.floor(((j + 0.5 + 0.4 * Math.sin(15 * j)) * count) / 32) + base,
  );
  let power = 0;
  for (const k of probes) power += (x[k] - dc) * (x[k] - dc);
  let error = power * 0.00015,
    best = 0;
  if (error < 1e-24) return 0;
  for (let d = min; d <= limit; d++) {
    let e = 0;
    for (let i = 0; i < probes.length && e < error; i++) {
      const k = probes[i],
        delta = x[k] - x[k + sign * d];
      e += delta * delta;
    }
    if (e < error) {
      best = d;
      error = e;
    }
  }
  if (!best) return 0;
  let diff = 0,
    energy = 0;
  for (let j = 0; j < Math.max(best, count); j++) {
    const k = right ? x.length - 1 - j : j;
    const delta = x[k] - x[k + sign * best];
    diff += delta * delta;
    energy += (x[k] - dc) * (x[k] - dc);
  }
  return diff < energy * 0.0001 ? best : 0;
}

// Extrapolate into a scratch margin only. Neither predictions nor
// synthetic cycles are appended to the audio. The lattice form avoids
// ill-conditioned polynomial coefficients on pitched or oversampled input.
export function predictMargin(rate: number, x: Float32Array, right: boolean, output: Float32Array) {
  const pad = output.length;
  if (!pad) return;
  const first = right ? x.length - 1 : 0,
    sign = right ? -1 : 1,
    offset = right ? -1 : pad;
  const period = edgePeriod(x, rate, right, x[first]);
  if (period) {
    for (let j = 1; j <= pad; j++) output[offset - j * sign] = x[first + sign * (period - 1 - ((j - 1) % period))];
    return;
  }
  const count = Math.min(x.length, Math.round(rate * 0.04));
  const order = Math.min(56, Math.floor(count / 4));
  const f = new Float64Array(count),
    b = new Float64Array(count),
    a = new Float64Array(order + 1);
  let power = 0,
    peak = 0,
    constant = true;
  for (let j = 0; j < count; j++) {
    const v = x[first + sign * (count - 1 - j)];
    if (v !== x[first]) constant = false;
    peak = Math.max(peak, Math.abs(v));
    power += v * v;
    b[j] = f[j] = v;
  }
  if (constant || order < 2) {
    output.fill(x[first]);
    return;
  }
  const state = new Float64Array(order + 1);
  const p = burg(f, b, count, 0, order, power, a, state);
  const limit = peak * 1.3,
    fade = Math.exp(-1 / (rate * 0.025));
  let gain = 1;
  for (let j = 1; j <= pad; j++) {
    let v = 0;
    for (let k = p; k > 0; k--) {
      v -= a[k] * state[k - 1];
      state[k] = state[k - 1] + a[k] * v;
    }
    state[0] = v;
    gain *= fade;
    output[offset - j * sign] = Math.max(-limit, Math.min(v * gain, limit));
  }
}

// A seek only predicts boundaries it reaches. Keep proportional channels
// proportional even after multiple transforms: tiny differences in a
// previous stage can otherwise produce different long-range predictions.
export function audioMargins(audio: PcmAudio, context: number, pad: number) {
  const length = Math.min(audio.length, context);
  const ends: Float32Array[][] = [];
  return (channel: number, right: boolean) => {
    const side = right ? 1 : 0;
    if (!ends[side]) {
      const start = right ? audio.length - length : 0;
      const saved = (ends[side] = audio.planes.map(() => new Float32Array(pad)));
      const ref = audio.read(0, start, length);
      predictMargin(audio.sampleRate, ref, right, saved[0]);
      for (let c = 1; c < saved.length; c++) {
        const x = audio.read(c, start, length);
        let rr = 0,
          xx = 0,
          xr = 0;
        for (let j = 0; j < length; j++) {
          rr += ref[j] * ref[j];
          xx += x[j] * x[j];
          xr += x[j] * ref[j];
        }
        if (!xx) continue;
        if (rr && xr * xr >= (1 - 1e-12) * xx * rr) {
          const ratio = xr / rr;
          for (let j = 0; j < pad; j++) saved[c][j] = saved[0][j] * ratio;
        } else predictMargin(audio.sampleRate, x, right, saved[c]);
      }
    }
    return ends[side][channel];
  };
}

// Overlapping zero-phase filter windows. Keep the previous block's
// unprocessed samples, even for in-place edits. Prepare the right margin
// once before overwriting any audio, so a short last block uses exactly
// the same continuation as its neighbor.
export class CrossoverBlocks {
  readonly pad: number;
  readonly block: number;
  private original: Float32Array;
  private suffix: Float32Array;
  readonly size: number;
  constructor(
    private rate: number,
    n: number,
    slowest: number,
    align = 1,
  ) {
    this.pad = Math.max(0, Math.min(n - 1, Math.ceil((9 * rate) / slowest)));
    this.block = Math.min(n, align * Math.ceil(Math.max(131072, this.pad) / align));
    this.size = this.block + 2 * this.pad;
    this.original = new Float32Array(this.size);
    this.suffix = new Float32Array(this.pad);
  }

  // The caller processes a scratch copy and leaves this view untouched.
  read(x: Float32Array, start: number, right?: Float32Array) {
    const { rate, original, pad, block, suffix } = this;
    const count = Math.min(block, x.length - start);
    const available = Math.min(count + pad, x.length - start);
    if (start) original.copyWithin(0, block, block + pad);
    else {
      const length = Math.min(x.length, Math.ceil(rate * 0.16));
      let tail = x.subarray(x.length - length);
      if (right) {
        const side = original.subarray(0, length);
        for (let j = 0; j < length; j++) side[j] = (tail[j] - right[x.length - length + j]) * 0.5;
        tail = side;
      }
      predictMargin(rate, tail, true, suffix);
    }
    if (right) for (let i = 0; i < available; i++) original[pad + i] = (x[start + i] - right[start + i]) * 0.5;
    else original.set(x.subarray(start, start + available), pad);
    if (!start) predictMargin(rate, original.subarray(pad, pad + available), false, original.subarray(0, pad));
    if (available < count + pad) original.set(suffix.subarray(0, count + pad - available), pad + available);
    return original.subarray(0, count + 2 * pad);
  }
}
