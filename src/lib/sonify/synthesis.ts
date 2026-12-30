import { fft, inverseFft } from '../fft';
import { clamp, rowAt, type Field, type Report, type Settings } from './model';
import type { Pulse } from './text';

const tau = Math.PI * 2;
const zeros = (n: number) => new Float32Array(n);
const balance = (i: number) => Math.sin((i + 1) * 2.399963229728653);
export const empty = (n: number, channels: number) => Array.from({ length: channels }, () => zeros(n));

// When one synthesis cell covers several pixels, integrate their power. A
// hairline or a narrow text stroke must not disappear between window centers.
type Weights = { from: number; values: Float32Array };
function footprint(from: number, to: number, size: number): Weights {
  if (to - from <= 1) {
    const p = clamp((from + to) * 0.5 - 0.5, 0, size - 1),
      i = Math.floor(p);
    return { from: i, values: i === size - 1 ? Float32Array.of(1) : Float32Array.of(1 - (p - i), p - i) };
  }
  const a = clamp(from, 0, size),
    b = clamp(to, 0, size),
    first = Math.floor(a);
  const values = Float32Array.from(
    { length: Math.ceil(b) - first },
    (_, j) => (Math.min(first + j + 1, b) - Math.max(first + j, a)) / (b - a),
  );
  return { from: first, values };
}

export function lookup(field: Field, s: Settings, rate: number, n: number, frames: number) {
  const { width: w, height: h, energy, pan } = field;
  const bin = rate / n,
    first = Math.max(1, Math.ceil(s.low / bin)),
    end = Math.min(n / 2, 1 + Math.floor(s.high / bin));
  const bands = Array.from({ length: Math.max(0, end - first) }, (_, i) =>
    footprint(rowAt((i + first - 0.5) * bin, s) * h, rowAt((i + first + 0.5) * bin, s) * h, h),
  );
  const power = zeros(h),
    stereo = zeros(h),
    levels = zeros(n / 2),
    position = zeros(n / 2);
  function column(time: number) {
    const span = footprint((time - 0.5 / frames) * w, (time + 0.5 / frames) * w, w);
    power.fill(0);
    if (pan) stereo.fill(0);
    for (let j = 0; j < span.values.length; j++) {
      const start = (j + span.from) * h;
      const weight = span.values[j];
      for (let y = 0; y < h; y++) {
        const e = energy[start + y] ** 2 * weight;
        power[y] += e;
        if (pan) stereo[y] += pan[start + y] * e;
      }
    }
    for (let k = first; k < end; k++) {
      const { from, values } = bands[k - first];
      let p = 0,
        l = 0;
      for (let j = 0; j < values.length; j++) {
        p += power[from + j] * values[j];
        if (pan) l += stereo[from + j] * values[j];
      }
      levels[k] = Math.sqrt(p);
      if (p && pan) position[k] = clamp(l / p, -1, 1);
    }
  }
  return { first, end, levels, position, column };
}

// A seeded oscillator per active FFT bin, with continuously advancing
// phases and slight, fixed detuning to avoid a short periodic buzz. Hann
// overlap-add interpolates amplitudes; the complex inverse packs L + iR
// into one transform. No phase reset at column boundaries.
export function synthesize(map: Field, s: Settings, rate: number, out: Float32Array[], report: Report) {
  const n = rate > 150000 ? 16384 : rate > 65000 ? 8192 : rate < 24000 ? 2048 : 4096,
    h = n / 4;
  const [left, right] = out,
    length = left.length;
  const { first, end, column, levels, position } = lookup(map, s, rate, n, length / h);
  const window = Float32Array.from({ length: n }, (_, i) => 0.25 - 0.25 * Math.cos((tau * i) / n));
  const re = zeros(n),
    im = zeros(n),
    pan = zeros(n / 2);
  const x = zeros(n / 2),
    y = zeros(n / 2),
    dx = zeros(n / 2),
    dy = zeros(n / 2);
  const width = s.width * 0.01;
  let seed = 729251;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = first; i < end; i++) {
    const phase = tau * random();
    // Equalize broad, bright pictures gently so a field of white doesn't
    // concentrate nearly all of its power in the top octave on a log scale.
    const falloff = s.scale === 'linear' ? 1 : ((s.low + 700) / ((i * rate) / n + 700)) ** 0.35;
    x[i] = Math.cos(phase) * falloff;
    y[i] = Math.sin(phase) * falloff;
    const step = ((tau * h) / n) * (i + 0.9 * (random() - 0.5));
    dx[i] = Math.cos(step);
    dy[i] = Math.sin(step);
    pan[i] = balance(i);
  }
  for (let a = -n + h; a < length; a += h) {
    column(clamp((a + n / 2) / length));
    re.fill(0);
    im.fill(0);
    for (let i = first; i < end; i++) {
      const p = width * (map.pan ? position[i] : pan[i]);
      const l = levels[i] * (right ? Math.sqrt(1 - p) : 1),
        r = right ? levels[i] * Math.sqrt(1 + p) : 0;
      const u = x[i],
        v = y[i];
      re[i] = u * l - v * r;
      im[i] = v * l + u * r;
      re[n - i] = u * l + v * r;
      im[n - i] = u * r - v * l;
      x[i] = u * dx[i] - v * dy[i];
      y[i] = v * dx[i] + u * dy[i];
    }
    inverseFft(re, im);
    const b = Math.min(n, length - a);
    for (let j = Math.max(0, -a); j < b; j++) {
      left[j + a] += re[j] * window[j];
      if (right) right[j + a] += im[j] * window[j];
    }
    if (!(a % (h * 16))) report(a / length);
  }
}

// Treat the vertical scanline as half of a cycle and mirror it to remove
// the wrap discontinuity. Remove DC and taper the last few allowed partials
// before reading the evolving band-limited table at the chosen fundamental.
export function wavetable(map: Field, s: Settings, rate: number, out: Float32Array[], report: Report) {
  const { width: w, height: h, energy: e } = map;
  const [left, right] = out;
  const n = 2048,
    mask = n - 1,
    half = n / 2;
  const last = Math.min(half - 1, Math.floor(s.high / s.fundamental));
  const step = (n * s.fundamental) / rate;
  const count = Math.min(w, Math.max(2, Math.ceil((left.length / rate) * 120)));
  const re = zeros(n),
    im = zeros(n);
  function table(index: number, dst: Float32Array[]) {
    const span = footprint((index * w) / count, ((index + 1) * w) / count, w);
    re.fill(0);
    im.fill(0);
    for (let x = 0; x < span.values.length; x++) {
      const offset = (span.from + x) * h;
      for (let j = 0; j < half; j++) {
        const f = (j * (h - 1)) / (half - 1),
          lo = Math.floor(f);
        re[j] +=
          (e[offset + lo] * (1 - f + lo) + e[offset + Math.min(lo + 1, h - 1)] * (f - lo)) * span.values[x];
      }
    }
    for (let j = 0; j < half; j++) re[n - 1 - j] = re[j];
    fft(re, im);
    re[0] = im[0] = re[half] = im[half] = 0;
    for (let k = 1; k < half; k++) {
      const taper = k > last ? 0 : clamp((last + 1 - k) / Math.max(1, last * 0.08));
      const p = s.width * 0.01 * balance(k);
      const l = right ? Math.sqrt(1 - p) : 1,
        r = right ? Math.sqrt(1 + p) : 0;
      const u = re[k] * taper,
        v = im[k] * taper;
      re[k] = u * l - v * r;
      im[k] = v * l + u * r;
      re[n - k] = u * l + v * r;
      im[n - k] = u * r - v * l;
    }
    inverseFft(re, im);
    dst[0].set(re);
    if (right) dst[1].set(im);
  }
  let before = empty(n, out.length),
    after = empty(n, out.length);
  table(0, before);
  for (let t = 1; t < count; t++) {
    table(t, after);
    const a = Math.round(((t - 1) * left.length) / (count - 1)),
      end = Math.round((t * left.length) / (count - 1));
    for (let c = 0; c < out.length; c++) {
      const A = before[c],
        B = after[c],
        plane = out[c];
      for (let i = a; i < end; i++) {
        const f = i * step,
          j = Math.floor(f),
          u = j & mask,
          v = (j + 1) & mask,
          k = f - j,
          m = (i - a) / (end - a);
        plane[i] = (A[u] * (1 - k) + A[v] * k) * (1 - m) + (B[u] * (1 - k) + B[v] * k) * m;
      }
    }
    [after, before] = [before, after];
    if (!(t % 32)) report(t / count);
  }
}

export function voices(list: Pulse[], s: Settings, rate: number, out: Float32Array[], report: Report) {
  const [left, right] = out;
  for (let t = 0; t < list.length; t++) {
    const event = list[t],
      a = Math.round(event.start * left.length),
      end = Math.round(event.end * left.length);
    const p = event.pan * s.width * 0.01;
    const l = event.level * (right ? Math.sqrt(1 - p) : 1),
      r = event.level * (right ? Math.sqrt(1 + p) : 0);
    const count = end - a;
    const attack = 1 / Math.max(1, Math.min(rate * 0.006, count * 0.2));
    const tail = 1 / Math.max(1, Math.min(rate * 0.04, count * 0.3));
    const decay = Math.exp((-s.decay * 0.075) / Math.max(count, 1));
    const phase = (tau * event.hz) / rate,
      cos = Math.cos(phase),
      sin = Math.sin(phase);
    let x = 1,
      y = 0,
      amp = 1;
    for (let i = a; i < end; i++) {
      const f = Math.min(1, (i - a) * attack, (end - i - 1) * tail);
      const gain = amp * f * f * (3 - 2 * f);
      left[i] += y * l * gain;
      if (right) right[i] += y * r * gain;
      const u = x;
      x = x * cos - y * sin;
      y = u * sin + y * cos;
      amp *= decay;
    }
    if (!(t % 64)) report(event.start);
  }
}

// Set an audition level without flattening dynamics. Keep weak signals
// truly silent and preserve the level relationship between both channels.
export function finish(planes: Float32Array[], rate: number) {
  let peak = 0,
    power = 0;
  const length = planes[0].length,
    margin = Math.min(Math.floor(rate * 0.01), length >> 2);
  for (const plane of planes) {
    for (let i = 0; i < margin; i++) {
      const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / margin);
      plane[i] *= w;
      plane[length - 1 - i] *= w;
    }
    for (let i = 0; i < length; i++) {
      const x = plane[i];
      peak = Math.max(peak, Math.abs(x));
      power += x * x;
    }
  }
  const gain = peak < 1e-8 ? 0 : Math.min(0.7 / peak, 0.095 / Math.sqrt(power / (length * planes.length)));
  for (const plane of planes) for (let i = 0; i < length; i++) plane[i] *= gain;
  return peak * gain;
}
