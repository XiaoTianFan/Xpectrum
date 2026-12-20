// Shared, delay-compensated 4x processing. Interpolate the dry signal up
// to Nyquist. Low-pass only the *change* before returning to sample rate.
// The dry path never crosses the anti-alias transition band.
const up = 48,
  down = 80,
  pad = (up + down) / 2,
  block = 4096;
const width = block + down;
function fir(n: number, phase: number, cutoff: number) {
  const h = Float64Array.from({ length: n }, (_, j) => {
    const t = Math.PI * (j - (n / 2 - 1) - phase / 4);
    const window = 0.42 + 0.5 * Math.cos((2 * t) / n) + 0.08 * Math.cos((4 * t) / n);
    return t ? (window * Math.sin(cutoff * t)) / t : cutoff;
  });
  const sum = h.reduce((a, b) => a + b, 0);
  return Float32Array.from(h, (v) => v / sum);
}
const interpolate = [1, 2, 3].map((p) => fir(up, p, 1));
const decimate = [0, 1, 2, 3].map((p) => fir(down, p, 0.93).reverse());

// Summation by parts bounds every fractional sample from the two centre
// samples and nearby first differences. Skip only blocks provably below
// the clip threshold, including the entire interpolation/decimation halo.
const bounds = interpolate.map((h) => {
  let l = 0,
    r = 0,
    variation = 0;
  for (let j = 0; j < up / 2; j++) {
    variation += Math.abs(l) + Math.abs(r);
    l += h[j];
    r += h[up - 1 - j];
  }
  return [Math.abs(l) + Math.abs(r), variation];
});
const base = Math.max(1, ...bounds.map((b) => b[0]));
const gradient = Math.max(...bounds.map((b) => b[1]));

// Stable operation IDs shared with shape_curve in dsp/oversample.rs.
const curves = { tape: 0, tube: 1, soft: 2, crunch: 3, diode: 4, fold: 5, even: 6, odd: 7, both: 8 } as const;
export type Curve = { style: keyof typeof curves; gain: number; mix: number; trim: number };
export type Oversampler = {
  input: Float32Array;
  phases: Float32Array[];
  output: Float32Array;
  overshape?(n: number, depth: number, shape: (v: number) => number, curve?: Curve): void;
  expand(count: number): void;
  reduce(count: number): void;
};

export function portableOversampler(): Oversampler {
  const input = new Float32Array(block + 2 * pad);
  const output = new Float32Array(block);
  const phases = decimate.map(() => new Float32Array(width));
  return {
    input,
    output,
    phases,
    expand(count) {
      phases[0].set(input.subarray(up / 2, up / 2 + count + down));
      for (let p = 0; p < 3; p++) {
        const h = interpolate[p],
          out = phases[p + 1];
        for (let j = 0; j < count + down; j++) {
          let v = 0;
          for (let k = 0; k < up; k++) v += h[k] * input[j + 1 + k];
          out[j] = v;
        }
      }
    },
    reduce(count) {
      for (let j = 0; j < count; j++) {
        let sum = 0;
        for (let p = 0; p < 4; p++) {
          const h = decimate[p],
            x = phases[p];
          for (let k = 0; k < down; k++) sum += h[k] * x[j + k];
        }
        output[j] = sum * 0.25;
      }
    },
  };
}

type Exports = {
  memory: WebAssembly.Memory;
  input(): number;
  phases(): number;
  output(): number;
  kernels(): number;
  mid(): number;
  shape_curve(n: number, depth: number, mode: number, gain: number, mix: number, trim: number): void;
  cascade(n: number, depth: number): number;
  collapse(n: number, depth: number, fold: number): void;
  expand(count: number): void;
  reduce(count: number): void;
};
export function simdOversampler(instance: WebAssembly.Instance): Oversampler {
  const wasm = instance.exports as unknown as Exports;
  const view = (offset: number, n: number) => new Float32Array(wasm.memory.buffer, offset, n);
  view(wasm.mid(), 8).set(mid);
  const filters = view(wasm.kernels(), 3 * up + 4 * down);
  interpolate.forEach((h, p) => filters.set(h, p * up));
  decimate.forEach((h, p) => filters.set(h, 3 * up + p * down));
  return {
    input: view(wasm.input(), block + 2 * pad),
    output: view(wasm.output(), block),
    phases: decimate.map((_, p) => view(wasm.phases() + p * width * 4, width)),
    expand: wasm.expand,
    reduce: wasm.reduce,
    overshape(n, depth, shape, curve) {
      const pointer = depth ? wasm.cascade(n, depth) : 0;
      if (curve && curve.style !== 'fold') {
        wasm.shape_curve(n, depth, curves[curve.style], curve.gain, curve.mix, curve.trim);
      } else if (depth && !curve) {
        const fine = view(pointer, (4 * (n + down + 16)) << depth);
        for (let i = 0; i < fine.length; i++) fine[i] = shape(fine[i]);
      }
      if (depth) wasm.collapse(n, depth, curve?.style === 'fold' ? curve.gain : 0);
    },
  };
}

export async function loadOversampler() {
  try {
    const response = await fetch(new URL('../dsp/oversample.wasm', import.meta.url));
    return simdOversampler((await WebAssembly.instantiate(await response.arrayBuffer())).instance);
  } catch {
    return portableOversampler();
  }
}

type Clipping = {
  onset: number;
  record(index: number, ratio: number): void;
  progress(fraction: number): void;
};

// A steep wavefolder can produce dozens of harmonics. After the initial
// 4x interpolation only 1/4 of the band is occupied, so additional 2x
// stages can use a short maximally-flat half-band interpolator. Transpose
// the same filters on the way down. Their combined support in both
// directions is <32 samples at 4x (eight source samples on each side).
const mid = Float64Array.from({ length: 8 }, (_, i) => {
  let value = 1;
  for (let j = -7; j <= 8; j++) if (j !== -i) value *= (0.5 - j) / (-i - j);
  return value;
});
function cascade(depth: number, shape: (x: number) => number) {
  const buffers = Array.from({ length: depth + 1 }, (_, i) => new Float32Array((4 * width) << i));
  return (phases: Float32Array[], count: number) => {
    const size = 4 * (count + down + 16);
    for (let p = 0; p < 4; p++) for (let j = 0; j < size / 4; j++) buffers[0][4 * j + p] = phases[p][j];
    for (let stage = 0; stage < depth; stage++) {
      const src = buffers[stage],
        dst = buffers[stage + 1];
      for (let j = 7; j < (size << stage) - 8; j++) {
        let v = 0;
        for (let k = 0; k < 8; k++) v += mid[k] * (src[j - k] + src[j + 1 + k]);
        dst[2 * j] = src[j];
        dst[2 * j + 1] = v;
      }
    }
    const fine = buffers[depth];
    for (let i = 0; i < size << depth; i++) fine[i] = shape(fine[i]);
    for (let stage = depth - 1; stage >= 0; stage--) {
      const src = buffers[stage + 1],
        dst = buffers[stage];
      for (let j = 8; j < (size << stage) - 8; j++) {
        let v = 0;
        for (let k = 0; k < 8; k++) v += mid[k] * (src[2 * j - 1 - 2 * k] + src[2 * j + 1 + 2 * k]);
        dst[j] = 0.5 * (src[2 * j] + v);
      }
    }
    for (let p = 0; p < 4; p++) for (let j = 0; j < count + down; j++) phases[p][j] = buffers[0][4 * (j + 8) + p];
  };
}

// The input can be overwritten once its unmodified tail has been saved.
// For Clipper subtract the excess in place. For Coloration return the
// aligned wet-minus-dry residual for band recombination.
export function residual(
  x: Float32Array,
  engine: Oversampler,
  shape: (x: number) => number,
  options: { clip?: Clipping; depth?: number; curve?: Curve } = {},
) {
  const { input, output, phases } = engine;
  const { clip, depth = 0, curve } = options;
  const extra = depth && !engine.overshape ? cascade(depth, shape) : null;
  const guard = depth ? 8 : 0;
  const halo = pad + guard;
  const size = clip ? 512 : block - 2 * guard;
  for (let start = 0; start < x.length; start += size) {
    const n = Math.min(x.length - start, size);
    if (start) input.copyWithin(0, size, size + halo);
    else input.fill(x[0], 0, halo);
    const src = x.subarray(start, start + n + halo);
    input.set(src, halo);
    if (src.length < n + halo) input.fill(x[x.length - 1], halo + src.length, n + 2 * halo);
    if (clip) {
      if (start % 16384 === 0) clip.progress(start / x.length);
      let peak = Math.abs(input[0]),
        slope = 0;
      for (let j = 1; j < n + 2 * halo; j++) {
        peak = Math.max(peak, Math.abs(input[j]));
        slope = Math.max(slope, Math.abs(input[j] - input[j - 1]));
      }
      if (base * peak + gradient * slope < clip.onset * 0.99999) continue;
    }
    engine.expand(n + 2 * guard);
    let affected = !clip;
    if (extra) extra(phases, n);
    else if (depth || (curve && curve.style !== 'fold' && engine.overshape)) engine.overshape(n, depth, shape, curve);
    else
      for (const phase of phases) {
        if (!clip) {
          for (let j = 0; j < n + down; j++) phase[j] = shape(phase[j]);
        } else {
          for (let j = 0; j < n + down; j++) {
            const v = phase[j];
            if (Math.abs(v) <= clip.onset) {
              phase[j] = 0;
              continue;
            }
            const delta = shape(v);
            phase[j] = delta;
            affected = true;
            const i = j - down / 2;
            if (i >= 0 && i < n) clip.record(start + i, v / (v - delta));
          }
        }
      }
    if (!affected) continue;
    engine.reduce(n);
    if (clip) for (let i = 0; i < n; i++) x[start + i] -= output[i];
    else x.set(output.subarray(0, n), start);
  }
}
