import { fft } from '../fft';
import type { Dehum, HumTrace } from './restore';
import type { Progress } from './repair';

const tau = 2 * Math.PI;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

// Anti-alias before reducing the tracking rate. Keep the last harmonic
// below one sixth of that rate, well inside the flat part of the filter.
function decimate(planes: Float32Array[], step: number) {
  if (step === 1) return planes;
  const radius = 6 * step;
  const h = Float64Array.from({ length: radius + 1 }, (_, i) => {
    const a = (Math.PI * i) / step,
      b = (Math.PI * i) / radius;
    return i ? (Math.sin(a) / a) * (0.42 + 0.5 * Math.cos(b) + 0.08 * Math.cos(2 * b)) : 1;
  });
  const norm = 1 / (2 * h.reduce((s, v) => s + v, 0) - 1);
  return planes.map((x) => {
    const y = new Float32Array(Math.ceil(x.length / step));
    for (let j = 0; j < y.length; j++) {
      const i = j * step;
      let value = x[i];
      if (i >= radius && i + radius < x.length) {
        for (let k = 1; k <= radius; k++) value += h[k] * (x[i - k] + x[i + k]);
      } else {
        for (let k = 1; k <= radius; k++) value += h[k] * ((x[i - k] ?? 0) + (x[i + k] ?? 0));
      }
      y[j] = value * norm;
    }
    return y;
  });
}

function tracker(planes: Float32Array[], rate: number, hop: number, opt: Dehum) {
  const size = Math.min(planes[0].length, hop * 2);
  const n = 2 ** Math.ceil(Math.log2(size * 4));
  const r = new Float64Array(n),
    i = new Float64Array(n);
  const win = Float64Array.from({ length: size }, (_, j) => 0.5 - 0.5 * Math.cos((tau * j) / size));
  // One complex FFT measures both channels, without stereo cancellation.
  const power = (k: number) => {
    const a = Math.abs(k),
      b = (n - a) % n;
    return r[a] ** 2 + i[a] ** 2 + r[b] ** 2 + i[b] ** 2;
  };
  return (center: number) => {
    const first = clamp(center - Math.floor(size / 2), 0, planes[0].length - size);
    r.fill(0);
    i.fill(0);
    for (let j = 0; j < size; j++) {
      r[j] = planes[0][j + first] * win[j];
      if (planes[1]) i[j] = planes[1][j + first] * win[j];
    }
    fft(r, i);
    const f = n / rate;
    let best = 0,
      hz = opt.hz;
    for (let h = 1; h <= Math.min(opt.harmonics, 3); h++) {
      const lo = Math.max(2, Math.round(f * h * (opt.hz - opt.drift))),
        hi = Math.round(f * h * (opt.hz + opt.drift));
      let j = lo;
      for (let k = lo + 1; k <= hi; k++) if (power(k) > power(j)) j = k;
      const peak = power(j);
      if (peak < 1e-14 || peak < power(j - 1) || peak < power(j + 1)) continue;
      const l = Math.log(power(j - 1) + 1e-30),
        m = Math.log(peak),
        u = Math.log(power(j + 1) + 1e-30);
      const delta = (0.5 * (l - u)) / (l - 2 * m + u || -1);
      const side = Math.round((2.4 * n) / size);
      const background = (power(j - side) + power(j + side)) * 0.5;
      const confidence = peak / (peak + 10 * background + 1e-12);
      const score = ((confidence * Math.sqrt(peak)) / h) * (h === 1 && confidence > 0.82 ? 8 : 1);
      // A clear fundamental takes priority over a louder, detuned
      // instrument that happens to be near a higher harmonic.
      if (score > best) {
        best = score;
        hz = (j + delta) / (f * h);
      }
    }
    return clamp(hz, opt.hz - opt.drift, opt.hz + opt.drift);
  };
}

// Generate one cycle of the fitted harmonic series. Interpolating this
// table has constant cost per output sample regardless of harmonic count.
const cycle = 1024;
const cosine = Float64Array.from({ length: cycle }, (_, i) => Math.cos((tau * i) / cycle));
function lookup(table: Float64Array, phase: number) {
  const i = Math.floor(phase),
    t = phase - i;
  const a = table[(i - 1) & (cycle - 1)],
    b = table[i & (cycle - 1)],
    c = table[(i + 1) & (cycle - 1)],
    d = table[(i + 2) & (cycle - 1)];
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

function grid(rate: number, opt: Dehum) {
  const step = Math.max(1, Math.floor(rate / Math.max(2400, 6 * (opt.hz + opt.drift) * opt.harmonics)));
  const sr = rate / step,
    H = Math.round(sr * 0.32);
  return { step, sr, H, hop: H * step };
}

function filter(
  planes: Float32Array[],
  rate: number,
  opt: Dehum,
  progress: Progress,
  out = planes.map((x) => x.slice()),
) {
  const length = planes[0].length;
  const harmonics = opt.harmonics;
  const { step, sr, H, hop } = grid(rate, opt);
  const windows = 1 + Math.ceil(length / hop);
  const hum: HumTrace = {
    hop,
    frequencies: new Float32Array(windows).fill(opt.hz),
    removed: planes.map(() => new Float32Array(windows * harmonics)),
  };
  const depth = 1 - 10 ** (-opt.depth / 20);
  if (!depth || length < (3 * rate) / opt.hz) return { planes: out, hum, note: 'No resolved hum cycles.' };
  const down = decimate(planes, step);
  const first = windows > 2 ? 1 : 0,
    last = Math.max(first, Math.floor(length / hop) - 1);
  const f = hum.frequencies;
  progress(0.12);
  if (opt.drift) {
    const stride = Math.max(1, Math.floor(sr / 2400));
    const track = decimate(down, stride);
    const find = tracker(track, sr / stride, Math.round(H / stride), opt);
    for (let j = first; j <= last; j++) {
      f[j] = find(Math.round((j * H) / stride));
      progress(0.12 + (0.19 * j) / windows);
    }
    // Unrelated musical pitches can move the estimate from one window
    // to the next. Consult a longer window only in unstable passages.
    const smooth = f.slice();
    let wide: ReturnType<typeof tracker>;
    const anchors = new Map<number, number>();
    const at = (j: number) => {
      j = clamp(j, 4, Math.max(4, last - 3));
      if (!anchors.has(j)) anchors.set(j, wide(Math.round((j * H) / stride)));
      return anchors.get(j);
    };
    for (let j = first; j <= last; j++) {
      const k = clamp(j, first + 1, last - 1);
      if (last - first < 2 || Math.abs(2 * f[k] - f[k - 1] - f[k + 1]) < 0.035) continue;
      wide ??= tracker(track, sr / stride, Math.round(H / stride) * 4, opt);
      const a = j - (j % 3);
      smooth[j] = at(a) + ((at(a + 3) - at(a)) * (j - a)) / 3;
    }
    f.set(smooth);
    for (let j = first - 1; j >= 0; j--)
      f[j] = clamp(2 * f[j + 1] - f[Math.min(last, j + 2)], opt.hz - opt.drift, opt.hz + opt.drift);
    for (let j = last + 1; j < windows; j++)
      f[j] = clamp(2 * f[j - 1] - f[Math.max(first, j - 2)], opt.hz - opt.drift, opt.hz + opt.drift);
  }
  // A single continuous phase reference for every harmonic and channel.
  const phases = new Float64Array(windows);
  for (let j = 1; j < windows; j++) phases[j] = (phases[j - 1] + (0.5 * (f[j - 1] + f[j]) * H) / sr) % 1;
  const size = Math.min(down[0].length, 2 * H);
  const win = Float64Array.from({ length: size }, (_, j) => (2 - 2 * Math.cos((tau * j) / size)) / size);
  let low = Infinity,
    high = 0;
  const real = planes.map(() => new Float64Array(harmonics * windows));
  const imag = planes.map(() => new Float64Array(harmonics * windows));
  for (let w = first; w <= last; w++) {
    low = Math.min(low, f[w]);
    high = Math.max(high, f[w]);
    const begin = Math.max(0, w * H - H);
    for (let j = 0; j < size; j++) {
      const k = begin + j,
        base = Math.floor(k / H);
      const t = k - base * H;
      const angle = tau * (phases[base] + (t / sr) * (f[base] + (0.5 * (f[base + 1] - f[base]) * t) / H));
      const c = Math.cos(angle),
        s = Math.sin(angle);
      const left = win[j] * down[0][k],
        right = down[1] ? win[j] * down[1][k] : 0;
      let u = c,
        v = s;
      for (let h = 0; h < harmonics; h++) {
        const index = w * harmonics + h;
        real[0][index] += u * left;
        imag[0][index] += v * left;
        if (down[1]) {
          real[1][index] += u * right;
          imag[1][index] += v * right;
        }
        const tmp = u * c - v * s;
        v = u * s + v * c;
        u = tmp;
      }
    }
    if (first === last && (size * opt.hz) / sr >= 6) {
      // A single window has no adjacent phase evidence. Require a narrow
      // peak above its two sidebands before subtracting any sinusoid.
      for (let ch = 0; ch < down.length; ch++) {
        for (let h = 1; h <= harmonics; h++) {
          const z = w * harmonics + h - 1;
          const strength = real[ch][z] ** 2 + imag[ch][z] ** 2;
          if (!strength) continue;
          let flanks = 0;
          for (const direction of [-1, 1]) {
            const slope = ((f[w] * h) / sr + (direction * 2) / size) * cycle;
            let a = 0,
              b = 0;
            for (let k = 0; k < size; k++) {
              const v = win[k] * down[ch][k];
              a += v * lookup(cosine, k * slope);
              b += v * lookup(cosine, k * slope - cycle / 4);
            }
            flanks += a * a + b * b;
          }
          const keep = clamp((strength / (flanks + 1e-24) - 2) / 4, 0, 1);
          real[ch][z] *= keep;
          imag[ch][z] *= keep;
        }
      }
    }
    progress(0.31 + (0.25 * w) / windows);
  }
  const blend = Float64Array.from({ length: hop }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / hop));
  for (let ch = 0; ch < planes.length; ch++) {
    let current = new Float64Array(cycle),
      next = new Float64Array(cycle);
    const make = (table: Float64Array, j: number) => {
      table.fill(0);
      let active = false;
      const center = clamp(j, first, last);
      for (let h = 1; h <= harmonics && h * f[j] < rate / 2; h++) {
        let re = 0,
          im = 0,
          weights = 0,
          magnitude = 0;
        for (let k = Math.max(first, center - 3); k <= Math.min(last, center + 3); k++) {
          const index = k * harmonics + h - 1;
          const a = real[ch][index],
            b = imag[ch][index];
          const weight = 4 - Math.abs(k - center);
          re += weight * a;
          im += weight * b;
          weights += weight;
          magnitude += weight * (a * a + b * b);
        }
        // Detuned tones rotate in the fitted phase frame. Suppress only
        // components that persist at the tracked harmonic phase.
        const coherence = Math.hypot(re, im) / Math.sqrt(magnitude * weights + 1e-20);
        let keep = clamp((coherence - 0.84) / 0.12, 0, 1);
        if (last - first >= 8 && coherence < 0.98) {
          // When a line is intermittently masked, a longer coherent
          // estimate can separate it from short, uncorrelated notes.
          let a = 0,
            b = 0,
            power = 0,
            n = 0;
          for (let k = Math.max(first, center - 10); k <= Math.min(last, center + 10); k++) {
            const z = k * harmonics + h - 1;
            const u = real[ch][z],
              v = imag[ch][z];
            power += u * u + v * v;
            a += u;
            b += v;
            n++;
          }
          const stable = Math.hypot(a, b) / Math.sqrt(n * power + 1e-20);
          const long = clamp((stable - 2.4 / Math.sqrt(n)) / 0.18, 0, 1);
          if (long > keep || long === 1) {
            re = a;
            im = b;
            weights = n;
            keep = long;
          }
        }
        if (!keep) continue;
        active = true;
        re *= (depth * keep) / weights;
        im *= (depth * keep) / weights;
        hum.removed[ch][j * harmonics + h - 1] = Math.hypot(re, im);
        for (let p = 0; p < cycle; p++) {
          table[p] += re * cosine[(p * h) & (cycle - 1)] + im * cosine[(p * h - cycle / 4) & (cycle - 1)];
        }
      }
      return active;
    };
    let ongoing = make(current, 0);
    const y = out[ch];
    for (let j = 0; j < windows - 1; j++) {
      const start = make(next, j + 1);
      const offset = j * hop,
        stop = Math.min(hop, length - offset);
      const phase = phases[j] * cycle,
        delta = (f[j] * cycle) / rate,
        slope = ((f[j + 1] - f[j]) * cycle) / (2 * rate * hop);
      if (ongoing || start)
        for (let i = 0; i < stop; i++) {
          const index = phase + i * (delta + i * slope);
          const a = lookup(current, index),
            b = lookup(next, index);
          y[offset + i] -= a + (b - a) * blend[i];
        }
      ongoing = start;
      [current, next] = [next, current];
      progress(0.56 + (0.44 * (ch + (j + 1) / (windows - 1))) / planes.length);
    }
  }
  if (planes.length > 1)
    for (let c = 0; c < planes.length; c++) {
      const x = planes[c];
      for (let i = 0; i < length; ) {
        if (x[i]) {
          i++;
          continue;
        }
        const start = i;
        while (i < length && !x[i]) i++;
        if (i - start >= 0.002 * rate) out[c].fill(0, start, i);
      }
    }
  return { planes: out, hum, note: 'Tracked ' + low.toFixed(2) + '–' + high.toFixed(2) + ' Hz' };
}

// An oscillator fitted across a digital edit would print negative hum
// into a silent splice. Keep the phase and amplitude fits independent.
export function dehum(planes: Float32Array[], rate: number, opt: Dehum, progress: Progress) {
  const length = planes[0].length,
    gap = Math.ceil(rate * 0.02);
  const ranges: { start: number; end: number }[] = [];
  for (let j = 0, start = 0; j <= length; ) {
    if (j < length && (planes[0][j] || planes[1]?.[j])) {
      j++;
      continue;
    }
    const end = j;
    while (j < length && !planes[0][j] && !planes[1]?.[j]) j++;
    if (j < length && j - end < gap) continue;
    if (start < end) ranges.push({ start, end });
    if (j === length) break;
    start = j;
  }
  if (ranges.length === 1 && ranges[0].start === 0 && ranges[0].end === length)
    return filter(planes, rate, opt, progress);
  const { hop } = grid(rate, opt),
    windows = 1 + Math.ceil(length / hop);
  const hum: HumTrace = {
    hop,
    frequencies: new Float32Array(windows).fill(opt.hz),
    removed: planes.map(() => new Float32Array(windows * opt.harmonics)),
  };
  const out = planes.map((x) => x.slice());
  let low = Infinity,
    high = 0;
  for (const { start, end } of ranges) {
    if (end - start < (3 * rate) / opt.hz) continue;
    const segment = filter(
      planes.map((x) => x.subarray(start, end)),
      rate,
      opt,
      (t) => progress((start + (end - start) * t) / length),
      out.map((x) => x.subarray(start, end)),
    );
    for (let j = Math.round(start / hop); j <= Math.round(end / hop); j++) {
      const k = clamp(j - Math.round(start / hop), 0, segment.hum.frequencies.length - 1);
      const hz = segment.hum.frequencies[k];
      low = Math.min(low, hz);
      high = Math.max(high, hz);
      hum.frequencies[j] = hz;
      segment.hum.removed.forEach((amplitudes, c) => {
        hum.removed[c].set(amplitudes.subarray(k * opt.harmonics, (k + 1) * opt.harmonics), j * opt.harmonics);
      });
    }
  }
  return {
    planes: out,
    hum,
    note: high ? 'Tracked ' + low.toFixed(2) + '–' + high.toFixed(2) + ' Hz' : 'No resolved hum cycles.',
  };
}
