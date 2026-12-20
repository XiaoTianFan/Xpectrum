import { audioMargins } from './prediction';
import type { PcmAudio } from '../dsp/pcm';
import type { Point } from './warp';

// The prototype cutoff is 95.5% of the lower Nyquist frequency. Stretch
// its *support* along with its cutoff: otherwise a high speed leaves
// only a handful of effective taps in the transition band.
const radius = 96;
const resolution = 2048;
let table: Float32Array;
function prototype() {
  if (table) return table;
  // Evaluate a Kaiser-windowed lowpass on a sparse grid, then interpolate
  // the impulse once. No trigonometric calls in the resampling loop.
  const grid = 64,
    n = radius * grid;
  const bessel = (u: number) => {
    let value = 1,
      term = 1;
    for (let j = 1; j <= 30; j++) {
      term *= u / (4 * j * j);
      value += term;
      if (term < value * 1e-14) break;
    }
    return value;
  };
  const beta = 13 * 13;
  const dc = bessel(beta),
    sparse = new Float64Array(n + 4);
  for (let j = 0; j <= n; j++) {
    const v = (j * Math.PI) / grid;
    sparse[j + 1] = ((v ? Math.sin(0.955 * v) / v : 0.955) * bessel(beta * (1 - (j / n) ** 2))) / dc;
  }
  sparse[0] = sparse[2];
  const center = radius * resolution;
  table = new Float32Array(2 * center + 2);
  for (let j = 0; j <= n; j++) {
    const a = sparse[j],
      b = sparse[j + 1],
      c = sparse[j + 2],
      d = sparse[j + 3];
    const p = (c - a) / 2 - (d - 3 * c + 3 * b - a) / 6,
      q = (a + c) / 2 - b,
      r = (d - 3 * c + 3 * b - a) / 6;
    for (let i = 0; i < resolution / grid; i++) {
      const pos = j * (resolution / grid) + i;
      if (pos > center) break;
      const t = (i * grid) / resolution;
      table[center - pos] = table[center + pos] = b + t * (p + t * (q + t * r));
    }
  }
  return table;
}

// A positive width selects a steady polyphase filter, a negative
// width a changing cutoff. Zero denotes an exact source sample.
type RatePage = {
  src: Float32Array[];
  out: Float32Array[];
  offset: number;
  count: number;
  length: number;
  positions: Float64Array;
  spread: Float64Array;
};
export type Converter = (page: RatePage) => void;

export function portableRate(): Converter {
  const h = prototype();
  let previous = 0,
    phases = 0,
    size = 0;
  const rows: Float32Array[] = [];
  function row(index: number) {
    if (rows[index]) return rows[index];
    const step = resolution / previous;
    let k = radius * resolution + (1 - size - index / phases) * step;
    const taps = (rows[index] = new Float32Array(size * 2));
    for (let i = 0; i < taps.length; i++, k += step) {
      if (k < 0 || k > 2 * radius * resolution) continue;
      const p = k | 0;
      taps[i] = (h[p] + (h[p + 1] - h[p]) * (k - p)) / previous;
    }
    return taps;
  }
  return ({ src, out, offset, count, positions, spread }) => {
    const l = src[0],
      r = src[1];
    for (let i = 0; i < count; i++) {
      const width = spread[i],
        position = positions[i],
        center = Math.floor(position);
      let a = 0,
        b = 0;
      if (!width) {
        a = l[Math.round(position)];
        if (r) b = r[Math.round(position)];
      } else if (width > 0) {
        if (width !== previous) {
          previous = width;
          phases = 16 * Math.ceil(resolution / width / 16);
          size = Math.ceil((radius * width) / 8) * 8;
          rows.length = 0;
        }
        const q = (position - center) * phases,
          j = Math.floor(q);
        const start = center - size + 1;
        const v = row(j),
          w = q === j ? v : row(j + 1);
        if (w === v) {
          for (let k = 0; k < v.length; k += 4) {
            const t = start + k;
            a += l[t] * v[k] + l[t + 1] * v[k + 1] + l[t + 2] * v[k + 2] + l[t + 3] * v[k + 3];
            if (r) b += r[t] * v[k] + r[t + 1] * v[k + 1] + r[t + 2] * v[k + 2] + r[t + 3] * v[k + 3];
          }
        } else
          for (let k = 0; k < v.length; k++) {
            const tap = v[k] + (q - j) * (w[k] - v[k]);
            a += l[k + start] * tap;
            if (r) b += r[k + start] * tap;
          }
      } else {
        const widthAbs = -width,
          half = Math.ceil(radius * widthAbs);
        const first = center - half + 1;
        const step = resolution / widthAbs;
        let k = radius * resolution + (first - position) * step;
        for (let j = first; j <= center + half; j++, k += step) {
          if (k < 0 || k > 2 * radius * resolution) continue;
          const p = k | 0;
          const v = h[p] + (h[p + 1] - h[p]) * (k - p);
          a += l[j] * v;
          if (r) b += r[j] * v;
        }
        a /= widthAbs;
        b /= widthAbs;
      }
      out[0][offset + i] = a;
      if (r) out[1][offset + i] = b;
    }
  };
}

type Exports = {
  memory: WebAssembly.Memory;
  kernel(radius: number, resolution: number): number;
  prepare(length: number, count: number, channels: number): number;
  positions(): number;
  widths(): number;
  run(channels: number): number;
};

export function simdRate(instance: WebAssembly.Instance): Converter {
  const api = instance.exports as unknown as Exports;
  const h = prototype();
  const at = api.kernel(radius, resolution);
  new Float32Array(api.memory.buffer, at, h.length).set(h);
  return ({ src, out, length, count, positions, spread, offset }) => {
    const channels = src.length;
    const input = api.prepare(length, count, channels);
    const memory = api.memory.buffer;
    for (let c = 0; c < channels; c++)
      new Float32Array(memory, input + 4 * c * length, length).set(src[c].subarray(0, length));
    new Float64Array(memory, api.positions(), count).set(positions.subarray(0, count));
    new Float64Array(memory, api.widths(), count).set(spread.subarray(0, count));
    const ptr = api.run(channels);
    for (let c = 0; c < channels; c++)
      out[c].set(new Float32Array(api.memory.buffer, ptr + 4 * c * count, count), offset);
  };
}

// Conversion is synchronous and all state is scratch or keyed by
// cutoff, so previews can reuse one instance across parameter changes.
let loaded: Promise<Converter>;
export function loadRate() {
  return (loaded ??= (async () => {
    try {
      const file = await fetch(new URL('../dsp/varispeed.wasm', import.meta.url));
      const { instance } = await WebAssembly.instantiate(await file.arrayBuffer());
      return simdRate(instance);
    } catch {
      return portableRate();
    }
  })());
}

// Compute the exact source position and derivative on the same
// time map used by the cursor and the preserved-pitch paths.
function intervals(map: Point[], rate: number) {
  return map.slice(0, -1).map((a, j) => {
    const b = map[j + 1];
    const h = a.logSpeedRatio ?? 0;
    const speed = ((b.x - a.x) / (b.y - a.y)) * (h ? h / Math.expm1(h) : 1);
    return { start: a.y * rate, stop: b.y * rate, source: a.x * rate, speed, bend: h / ((b.y - a.y) * rate) };
  });
}

// Smooth a moving maximum instead of the cutoff itself. The filter is
// narrow enough on *both* sides of a pin, even with closely spaced pins.
// Integer sums make an arbitrary seek identical to a continuous render.
function protect(widths: Float64Array, n: number, margin: number, queue: Int32Array) {
  let head = 0,
    end = 0;
  const size = 2 * margin;
  for (let j = 0; j < n; j++) {
    while (end > head && queue[head] < j - size) head++;
    while (end > head && widths[queue[end - 1]] <= widths[j]) end--;
    queue[end++] = j;
    if (j >= size) widths[j - size] = widths[queue[head]];
  }
  for (let pass = 0; pass < 2; pass++) {
    let sum = 0;
    const length = n - size - pass * margin;
    for (let j = 0; j < length; j++) {
      sum += widths[j];
      if (j >= margin) {
        const previous = widths[j - margin];
        widths[j - margin] = sum;
        sum -= previous;
      }
    }
  }
}

const precision = 2 ** 24;
// A page can start before time zero when the interpolator needs its
// left margin. Adding that margin to a fractional position can change
// which side of an exact phase it rounds to. Keep 32 fractional bits
// on the absolute clock, then shift into a page without losing any.
const subframe = 2 ** 32;
const samplePosition = (frame: number) => Math.round(frame * subframe) / subframe;
export function tapeReader(audio: PcmAudio, map: Point[], convert: Converter) {
  const rate = audio.sampleRate;
  const cuts = intervals(map, rate);
  const margin = Math.max(1, Math.round(0.0005 * rate));
  const padding = 2 * margin;
  const max = 4096;
  const current = new Float64Array(max + 2 * padding),
    queue = new Int32Array(current.length);
  const positions = new Float64Array(max),
    spread = new Float64Array(max),
    dry = new Float64Array(max);
  let inputs: Float32Array[] = [];
  const edge = audioMargins(audio, Math.ceil(rate * 0.16), radius * 10);
  return ({
    out,
    offset,
    start,
    end,
    progress,
  }: {
    out: Float32Array[];
    offset: number;
    start: number;
    end: number;
    progress: (n: number) => void;
  }) => {
    for (let base = start; base < end; base += max) {
      const count = Math.min(max, end - base);
      const lo = base - padding,
        hi = base + count + padding;
      let blend = false,
        maxWidth = 1;
      const first = cuts[0];
      if (cuts.length === 1 && !first.bend && Math.abs(first.speed - 1) >= 1e-10) {
        // Constant-rate pitch conversion needs one cutoff for the
        // entire span. The maximum and both running means of a
        // constant are that same constant, including at file edges.
        const { source, speed, start, stop } = first;
        maxWidth = Math.round(Math.max(1, Math.min(9, speed)) * precision) / precision;
        spread.fill(maxWidth, 0, count);
        for (let i = 0; i < count; i++) {
          positions[i] = samplePosition(source + speed * Math.min(stop - start, Math.max(0, base + i - start)));
        }
      } else {
        let x = 0,
          y = cuts.length - 1;
        while (x < y) {
          const mid = (x + y) >>> 1;
          if (cuts[mid].stop <= lo) x = mid + 1;
          else y = mid;
        }
        let k = x;
        for (let frame = lo; frame < hi; frame++) {
          while (k + 1 < cuts.length && frame >= cuts[k].stop) k++;
          const { start, stop, source, speed, bend } = cuts[k];
          const t = Math.min(stop - start, Math.max(0, frame - start));
          const v = bend ? Math.expm1(t * bend) : 0;
          const ratio = speed * (1 + v);
          current[frame - lo] = Math.round(Math.max(1, Math.min(9, ratio)) * precision);
          if (frame >= base && frame < base + count) {
            const pos = source + speed * (bend ? v / bend : t);
            const i = frame - base;
            positions[i] = samplePosition(pos);
            spread[i] = bend ? -1 : current[frame - lo];
            dry[i] = 0;
            if (!bend && Math.abs(speed - 1) < 1e-10 && Math.abs(pos - Math.round(pos)) < 1e-6) {
              // Unity, sample-aligned spans use the source verbatim, with a
              // short transition to the filtered signal near changed speeds.
              const distance = Math.min(k ? frame - start : Infinity, k + 1 < cuts.length ? stop - frame : Infinity);
              if (distance >= padding * 2) spread[i] = 0;
              else if (distance > padding) {
                dry[i] = 0.5 - 0.5 * Math.cos((Math.PI * (distance - padding)) / padding);
                blend = true;
              }
            }
          }
        }
        protect(current, hi - lo, margin, queue);
        const divisor = precision * (margin + 1) ** 2;

        for (let i = 0; i < count; i++) {
          const width = current[i] / divisor;
          if (width > 1 || spread[i]) spread[i] = width === 1 || width === spread[i] / precision ? width : -width;
          if (width > maxWidth) maxWidth = width;
        }
      }
      const pad = Math.ceil(maxWidth * radius) + 8;
      const origin = Math.floor(positions[0]) - pad;
      const length = Math.floor(positions[count - 1]) - origin + pad + 2;
      if (!inputs.length || inputs[0].length < length)
        inputs = out.map(() => new Float32Array(Math.max(length, max * 2)));
      const a = Math.max(0, origin),
        b = Math.min(audio.length, origin + length);
      for (let c = 0; c < inputs.length; c++) {
        if (a > origin) inputs[c].set(edge(c, false).subarray(origin - a), 0);
        if (b < origin + length) inputs[c].set(edge(c, true).subarray(0, origin + length - b), b - origin);
        if (a < b) audio.copyTo(inputs[c], a - origin, c, a, b - a);
      }
      for (let j = 0; j < count; j++) positions[j] -= origin;
      for (let c = 0; c < out.length; c += 2) {
        const src = inputs.length > 2 ? inputs.slice(c, c + 2) : inputs;
        const dst = out.length > 2 ? out.slice(c, c + 2) : out;
        convert({ src, out: dst, offset: base - offset, count, length, positions, spread });
      }
      if (blend)
        for (let i = 0; i < count; i++)
          if (dry[i])
            for (let c = 0; c < out.length; c++) {
              const j = base - offset + i;
              out[c][j] += dry[i] * (inputs[c][Math.round(positions[i])] - out[c][j]);
            }
      progress((base + count - start) / (end - start));
    }
  };
}
