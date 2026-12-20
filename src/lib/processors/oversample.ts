// Shared, delay-compensated 4–64× processing. Interpolate the dry signal up
// to Nyquist. Low-pass only the *change* before returning to sample rate.
// The dry path never crosses the anti-alias transition band.
// 144 taps at the first midpoint and eight source samples of extra
// support per side for the two quarter positions. Also see dsp/oversample.rs.
const up = 144 + 16,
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
const half = fir(up - 16, 2, 1);
function midpoint(radius: number) {
  return Float64Array.from({ length: radius }, (_, i) => {
    let value = 1;
    for (let j = 1 - radius; j <= radius; j++) if (j !== -i) value *= (0.5 - j) / (-i - j);
    return value;
  });
}
const quarter = Float32Array.from(midpoint(16));
const decimate = [0, 1, 2, 3].map((p) => fir(down, p, 0.93).reverse());

// Summation by parts bounds every fractional sample from the two centre
// samples and nearby first differences. Skip only blocks provably below
// the clip threshold, including the entire interpolation/decimation halo.
// The centre half-sample is the worst case in both norms across the
// 16 clipping phases. Keep headroom for single-precision rounding.
const gradient = (() => {
  const h = half;
  let l = 0,
    r = 0,
    variation = 0;
  for (let j = 0; j < h.length / 2; j++) {
    variation += Math.abs(l) + Math.abs(r);
    l += h[j];
    r += h[h.length - 1 - j];
  }
  return variation;
})();
// Stable operation IDs shared with shape_curve in dsp/oversample.rs.
const curves = { tape: 0, tube: 1, soft: 2, crunch: 3, diode: 4, fold: 5, even: 6, odd: 7, both: 8 } as const;
export type Curve = { style: keyof typeof curves; gain: number; mix: number; trim: number };
export type Oversampler = {
  input: Float32Array;
  phases: Float32Array[];
  output: Float32Array;
  clip?(n: number, onset: number, ceiling: number): boolean;
  overshape?(n: number, depth: number, shape: (v: number) => number, curve?: Curve): void;
  expand(count: number): void;
  reduce(count: number): void;
};

export function portableOversampler(): Oversampler {
  const input = new Float32Array(block + 2 * pad);
  const output = new Float32Array(block);
  const phases = decimate.map(() => new Float32Array(width));
  const halves = new Float32Array(width + 16);
  return {
    input,
    output,
    phases,
    expand(count) {
      const first = up / 2;
      phases[0].set(input.subarray(first, first + count + down));
      for (let j = 0; j < count + down + 16; j++) {
        let v = 0;
        for (let k = 0; k < half.length; k++) v += half[k] * input[j + 1 + k];
        halves[j] = v;
      }
      phases[2].set(halves.subarray(8, 8 + count + down));
      for (let j = 0; j < count + down; j++) {
        const m = j + first,
          h = j + 8;
        let left = 0,
          right = 0;
        for (let k = 0; k < 8; k++) {
          const a = quarter[2 * k],
            b = quarter[2 * k + 1];
          left += a * (input[m - k] + halves[h + k]) + b * (input[m + k + 1] + halves[h - k - 1]);
          right += a * (input[m + k + 1] + halves[h - k]) + b * (input[m - k] + halves[h + k + 1]);
        }
        phases[1][j] = left;
        phases[3][j] = right;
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
  clip_excess(n: number, onset: number, ceiling: number): boolean;
  cascade(n: number, depth: number): number;
  collapse(n: number, depth: number, fold: number): void;
  expand(count: number): void;
  reduce(count: number): void;
};
export function simdOversampler(instance: WebAssembly.Instance): Oversampler {
  const wasm = instance.exports as unknown as Exports;
  const view = (offset: number, n: number) => new Float32Array(wasm.memory.buffer, offset, n);
  view(wasm.mid(), 8).set(mid);
  const filters = view(wasm.kernels(), up + 4 * down);
  filters.set(half);
  filters.set(quarter, half.length);
  decimate.forEach((h, p) => filters.set(h, up + p * down));
  return {
    input: view(wasm.input(), block + 2 * pad),
    output: view(wasm.output(), block),
    phases: decimate.map((_, p) => view(wasm.phases() + p * width * 4, width)),
    clip: wasm.clip_excess,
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
  ceiling: number;
  onset: number;
  record(index: number, ratio: number): void;
  progress(fraction: number): void;
};

// A steep wavefolder can produce dozens of harmonics. After the initial
// 4x interpolation only 1/4 of the band is occupied, so additional 2x
// stages can use a short maximally-flat half-band interpolator. Transpose
// the same filters on the way down. Their combined support in both
// directions is <32 samples at 4x (eight source samples on each side).
const mid = midpoint(8);
function cascade(depth: number, shape: (x: number) => number, clip?: Clipping) {
  const buffers = Array.from({ length: depth + 1 }, (_, i) => new Float32Array((4 * width) << i));
  return (phases: Float32Array[], count: number, start: number) => {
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
    let affected = !clip;
    for (let i = 0; i < size << depth; i++) {
      const value = fine[i];
      const change = shape(value);
      fine[i] = change;
      if (clip && change) {
        affected = true;
        const j = (i >> (depth + 2)) - down / 2 - 8;
        if (j >= 0 && j < count) clip.record(start + j, value / (value - change));
      }
    }
    if (!affected) return false;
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
    return true;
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
  const { clip, curve } = options;
  const depth = clip ? 2 : (options.depth ?? 0);
  const extra = depth && !(clip ? engine.clip : engine.overshape) ? cascade(depth, shape, clip) : null;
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
      if (peak + gradient * slope < clip.onset * 0.99999) continue;
    }
    engine.expand(n + 2 * guard);
    if (extra) {
      if (!extra(phases, n, start)) continue;
    } else if (clip) {
      if (!engine.clip(n, clip.onset, clip.ceiling)) continue;
      for (let j = 0; j < n; j++) if (output[j]) clip.record(start + j, output[j]);
    } else if (depth || (curve && curve.style !== 'fold' && engine.overshape)) engine.overshape(n, depth, shape, curve);
    else for (const phase of phases) for (let j = 0; j < n + down; j++) phase[j] = shape(phase[j]);
    engine.reduce(n);
    if (clip) for (let i = 0; i < n; i++) x[start + i] -= output[i];
    else x.set(output.subarray(0, n), start);
  }
}

// The highest stored sample can beat with the sample clock. Follow the
// reconstructed crest inside a clipping event, without engaging the true
// peak limiter on unrelated audio. A three-point cosine fit estimates
// the maximum between adjacent quarter-sample positions.
export function clippingPeaks(samples: Float32Array, engine: Oversampler, onset: number, active: Uint32Array) {
  const { input, phases, output } = engine;
  const [a, b, c, d] = phases;
  let from = 0,
    until = 0,
    live = false;
  const apex = (v: number, left: number, right: number) => {
    const r = (left + right) / (2 * v);
    const slope = 0.5 * (right - left);
    const cosine = Math.max(0, Math.min(0.999999999, r));
    return Math.sqrt(v * v + (slope * slope) / (1 - cosine * cosine));
  };
  return (j: number) => {
    if (j === until) {
      from = j;
      const n = Math.min(512, samples.length - j);
      until = j + n;
      if (j) input.copyWithin(0, 512, 512 + pad);
      else input.fill(samples[0], 0, pad);
      const data = samples.subarray(j, until + pad);
      input.set(data, pad);
      if (data.length < n + pad) input.fill(samples[samples.length - 1], pad + data.length, n + pad * 2);
      live = false;
      for (let k = j >>> 5; k <= (until - 1) >>> 5; k++) {
        if (active[k]) {
          live = true;
          break;
        }
      }
      if (live) {
        engine.expand(n);
        for (let i = 0; i < n; i++) {
          const k = i + down / 2;
          const u = Math.abs(a[k]),
            v = Math.abs(b[k]),
            w = Math.abs(c[k]),
            z = Math.abs(d[k]);
          let peak = Math.max(u, v, w, z);
          if (!(active[(i + j) >>> 5] & (1 << ((i + j) & 31)))) peak = u;
          else if (peak > onset * 0.91) {
            if (peak === u && u >= Math.abs(d[k - 1])) peak = apex(a[k], d[k - 1], b[k]);
            else if (peak === v) peak = apex(b[k], a[k], c[k]);
            else if (peak === w) peak = apex(c[k], b[k], d[k]);
            else if (peak === z && z >= Math.abs(a[k + 1])) peak = apex(d[k], c[k], a[k + 1]);
          }
          output[i] = peak;
        }
      }
    }
    return live ? output[j - from] : Math.abs(samples[j]);
  };
}
