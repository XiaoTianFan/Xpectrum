import { WINDOW_SIZE, type Kernel } from '../dsp/kernel';
import { Resampler } from '../dsp/resample';
import type { SampleSpan } from '../dsp/audition';
import { Frames, batchSize } from './frames';
import { unit, type RoomProfile } from './roomCurve';

// Use unbroken passages. A splice between two user selections, or the
// zero padding at an FFT edge, must never be measured as a room decay.
function passages(length: number, rate: number, scope?: SampleSpan[]) {
  const spans = (scope ?? [{ start: 0, end: length }])
    .map((s) => ({ start: Math.max(0, s.start), end: Math.min(length, s.end) }))
    .filter((s) => s.end - s.start >= 0.12 * rate);
  const limit = rate * 32;
  const duration = spans.reduce((n, s) => n + s.end - s.start, 0);
  if (duration <= limit) return spans;
  // Four eight-second sections cover a long track, including the end
  // where recorded tails are especially likely to be unobstructed.
  const width = limit / 4;
  const output: SampleSpan[] = [];
  let prev = 0;
  for (let i = 0; i < 4; i++) {
    let a = Math.floor(((duration - width) * i) / 3),
      b = a + width;
    for (const s of spans) {
      const n = s.end - s.start;
      if (a < n && b > 0) {
        const start = Math.max(prev, s.start + Math.max(0, a)),
          end = s.start + Math.min(n, b);
        if (end - start >= 0.12 * rate) output.push({ start, end });
        prev = end;
      }
      a -= n;
      b -= n;
    }
  }
  return output;
}

const db = (v: number) => 10 * Math.log10(Math.max(1e-14, v));
const bound = (t: number) => 10 * Math.round(Math.min(4000, Math.max(150, t)) / 10);
const blank = (): RoomProfile => ({ decay: 0, early: 0, confidence: 0, bands: [] });

// Detect a genuinely isolated excitation. A direct arrival needs a
// quiet lead-in, a short crest and a sustained, approximately exponential
// fall in reverse-integrated energy. Keep the observed peaks for display.
function impulse(planes: Float32Array[], start: number, end: number, rate: number) {
  let peak = 0,
    at = start,
    channel = planes[0];
  for (const x of planes)
    for (let j = start; j < end; j++) {
      if (Math.abs(x[j]) > peak) {
        peak = Math.abs(x[j]);
        at = j;
        channel = x;
      }
    }
  if (peak < 1e-6 || end - at < 0.11 * rate) return;
  const ms = rate / 1000;
  let before = 0,
    direct = 0,
    after = 0;
  for (let j = Math.max(start, at - Math.floor(ms * 45)); j < at + Math.floor(ms * 24); j++) {
    const power = channel[j] ** 2;
    if (j < at - ms * 2) before += power;
    else if (j < at + ms * 2) direct += power;
    else after += power;
  }
  if (before > 0.012 * direct || after > 1.7 * direct || direct > peak * peak * 0.65 * ms) return;
  const step = Math.max(1, Math.round(ms * 2));
  let n = Math.min(Math.floor((end - at) / step), Math.floor((4.4 * rate) / step));
  const e = new Float64Array(n),
    peaks = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0,
      p = 0;
    for (let j = 0; j < step; j++) {
      const y = channel[at + i * step + j] / peak;
      v += y * y;
      p = Math.max(p, Math.abs(y));
    }
    e[i] = v;
    peaks[i] = p;
  }
  // Reverse integration must not include a later note or another clap.
  // Look for an energy rebound after the early reflection interval.
  for (let j = 38; j + 4 <= n; j++) {
    let last = 0,
      next = 0;
    for (let k = 0; k < 4; k++) {
      last += e[j - 1 - k] + e[j - 5 - k];
      next += e[j + k];
    }
    if (next > 1e-9 && next > 8 * last) {
      n = j;
      break;
    }
  }
  if (n < 55) return;
  let noise = 0;
  const tail = Math.max(4, Math.min(Math.floor(n * 0.09), 40));
  for (let j = n - tail; j < n; j++) noise += e[j] / tail;
  let sum = 0;
  for (let j = n - 1; j >= 0; j--) {
    sum += e[j] - noise;
    e[j] = Math.max(0, sum);
  }
  const first = Math.min(15, Math.floor(n * 0.11));
  if (e[first] < 0.00002 || e[first] < noise * n * 0.4) return;
  const base = db(e[first]);
  let a = first;
  while (a < n && db(e[a]) > base - 4) a++;
  let b = a;
  while (b < n && db(e[b]) > base - 24) b++;
  if (b - a < 15 || b === n || db(e[b - 1]) > base - 20) return;
  let y = 0,
    yy = 0,
    xy = 0;
  const len = b - a;
  for (let j = a; j < b; j++) {
    const v = db(e[j]) - base;
    y += v;
    yy += v * v;
    xy += v * (j - a - (len - 1) / 2);
  }
  const xx = (len * (len * len - 1)) / 12;
  const r2 = (xy * xy) / (xx * (yy - (y * y) / len) + 1e-15);
  if (!(r2 > 0.971) || xy >= 0) return;
  const decay = (-60 * xx * step) / (ms * xy);
  if (decay < 95 || decay > 5200 || (a - first) * step > 0.24 * decay * ms) return;
  let early = first;
  for (let j = first; j < b; j++) if (peaks[j] > 0.14) early = j;
  const hop = Math.max(1, Math.ceil(Math.min(n, (1.12 * decay * ms) / step) / 200));
  const marks = [];
  for (let j = 0; j < n && j < 200 * hop; j += hop) {
    let p = 0;
    for (let k = j; k < Math.min(n, j + hop); k++) p = Math.max(p, peaks[k]);
    marks.push(db(p * p));
  }
  // Convert integrated energy back to per-sample exponential power.
  // A 2 ms bucket contains different sample counts at different rates.
  const level = db(-e[first] * Math.expm1((-6 * Math.LN10) / (ms * decay))) + (60 * first * step) / (ms * decay);
  return {
    decay,
    level,
    start: at,
    end: at + n * step,
    early: Math.max(20, Math.min(65, Math.round((early * step) / ms))),
    measured: { peaks: marks, step: (hop * step) / ms },
  };
}

// Weighted decay-rate distributions. Overlapping windows vote in log
// RT60 space, so a 10% difference gets the same tolerance at any rate.
const steps = 81;
function votes() {
  return { weight: new Float64Array(steps), level: new Float64Array(steps), span: new Float64Array(steps) };
}
type Votes = ReturnType<typeof votes>;
const durations = [54, 75, 105, 150, 210, 290, 410, 570, 830, 1160, 1640, 2300];
function collect(power: Float64Array, ms: number, bank: Votes) {
  const n = power.length - 2;
  if (n < 6) return;
  let peak = 0;
  for (const p of power) peak = Math.max(peak, p);
  if (peak < 1e-9) return;
  const inv = 1 / peak;
  const y = new Float64Array(n);
  for (let i = 0; i < power.length; i++) power[i] = db(power[i] * inv);
  for (let j = 0; j < n; j++) y[j] = (power[j] + 2 * power[j + 1] + power[j + 2]) * 0.25;
  const prior = Math.max(1, Math.floor(115 / ms));
  let previous = 0;
  for (const span of durations) {
    const count = Math.max(6, Math.round(span / ms) + 1);
    if (count === previous || count > n) continue;
    previous = count;
    const dt = (count - 1) * ms;
    const center = (count - 1) * 0.5;
    const scale = 12 / (count * (count + 1));
    for (let start = 0; start + count <= n; start += Math.max(1, Math.floor(count / 7))) {
      if (y[start] < -51 || y[start] - y[start + count - 1] < 3) continue;
      let mean = 0,
        slope = 0;
      for (let j = 0; j < count; j++) {
        const a = y[start + j];
        mean += a;
        slope += (center - j) * a;
      }
      const drop = slope * scale;
      const t = (60 * dt) / drop;
      const top = mean / count + drop * 0.5;
      if (drop < 9 || t < 93 || t > 4500 || top < -47 || top - drop < -82) continue;
      let residual = 0,
        worst = 0;
      for (let j = 0; j < count; j++) {
        const d = y[start + j] - top + (j * drop) / (count - 1);
        residual += d * d;
        worst = Math.max(worst, Math.abs(d));
      }
      const error = Math.sqrt(residual / count);
      if (error > Math.min(3.2, drop * 0.15) || worst > Math.min(7.2, drop * 0.34)) continue;
      let priorPeak = -140,
        delta = 0;
      for (let j = Math.max(0, start - prior); j < start; j++)
        if (y[j] > priorPeak) {
          priorPeak = y[j];
          delta = (start - j) * ms;
        }
      // A sustained, straight slope *after* a drop is stronger evidence
      // than the steep leading edge of a syllable or a limiter release.
      const fallen = priorPeak - top;
      const weight =
        ((Math.min(drop / 15, 1.6) ** 1.4 * dt) / 150) *
        Math.min(dt / 190, 2.4) ** 0.72 *
        Math.exp(-1.75 * error) *
        Math.max(0.02, unit((fallen + 0.5) / 8)) ** 1.6 *
        Math.max(0.08, unit((-top - 3) / 22)) ** 1.5;
      const bin = Math.max(0, Math.min(steps - 1, Math.round((Math.log(t / 1000) + 2.4) * 20)));
      const level = Math.max(-42, Math.min(-5, (60 * delta) / t - fallen - 10 * Math.log10(Math.max(1, t / 70))));
      bank.weight[bin] += weight;
      bank.level[bin] += weight * level;
      bank.span[bin] = Math.max(bank.span[bin], drop * Math.min(1, weight / 0.01));
    }
  }
}

function combine(all: Votes[]) {
  const combined = votes();
  for (let b = 0; b < all.length; b++) {
    const amount = b === all.length - 1 ? 0.3 : b === 0 ? 0.08 : b === 1 ? 0.3 : b <= 4 ? 1 : 0.2;
    const v = all[b];
    for (let i = 0; i < steps; i++) {
      combined.weight[i] += v.weight[i] * amount;
      combined.level[i] += v.level[i] * amount;
      combined.span[i] = Math.max(combined.span[i], v.span[i]);
    }
  }
  return combined;
}

function mode(v: Votes, near?: number) {
  let best = 0,
    p = 0,
    total = 0;
  const center = near ? 20 * (Math.log(near / 1000) + 2.4) : 0;
  for (let i = 0; i < steps; i++) {
    total += v.weight[i];
    let sum = 0;
    for (let j = Math.max(0, i - 11); j <= Math.min(steps - 1, i + 11); j++)
      sum += v.weight[j] * Math.exp(-((i - j) ** 2) / 22);
    if (near) sum *= Math.exp(-((i - center) ** 2) / 190);
    if (sum > best) {
      best = sum;
      p = i;
    }
  }
  if (!(best > 1e-7)) return;
  let mass = 0,
    num = 0,
    level = 0,
    span = 0;
  for (let j = Math.max(0, p - 11); j <= Math.min(steps - 1, p + 11); j++) {
    const w = Math.exp(-((p - j) ** 2) / 22);
    mass += v.weight[j] * w;
    num += v.weight[j] * j * w;
    level += v.level[j] * w;
    span = Math.max(span, v.span[j] * w);
  }
  const confidence = unit((mass / total - 0.08) * 1.85) * unit((span - 8) / 11) * unit(Math.sqrt(3 * mass));
  return { decay: 1000 * Math.exp(num / mass / 20 - 2.4), level: level / mass, confidence };
}

function analyze(planes: Float32Array[], rate: number, start: number, end: number, kernel: Kernel, banks: Votes[]) {
  const source = planes.map((p) => p.subarray(start, end));
  // Keep the time resolution near 8–12 ms even at very high sample rates.
  const sr = Math.min(rate, 48000);
  const x =
    sr === rate
      ? source
      : new Resampler(rate / sr, 9).convert(source, {
          offset: 0,
          start: 0,
          count: Math.floor(((end - start) * sr) / rate),
          length: end - start,
        });
  const spacing = sr <= 21000 ? 4 : sr <= 38000 ? 2 : 1;
  const size = WINDOW_SIZE / spacing,
    hop = size / 4;
  const count = 1 + Math.floor((x[0].length - size) / hop);
  if (count < 8) return;
  const frames = new Frames(kernel, spacing);
  const power = banks.map(() => new Float64Array(count));
  const map = Int32Array.from({ length: size / 2 + 1 }, (_, k) =>
    Math.round(Math.log2(Math.max(1, (k * sr) / size) / 125)),
  );
  for (const channel of x) {
    for (let f = 0; f < count; f += batchSize) {
      const n = Math.min(batchSize, count - f);
      frames.read(channel, size / 2 + f * hop, n);
      for (let j = 0; j < n; j++) {
        const { r, i } = frames.bins[j];
        let full = 0;
        for (let k = 1; k <= size / 2; k++) {
          const band = map[k],
            p = r[k] * r[k] + i[k] * i[k];
          if (band >= 0 && band < banks.length - 1) power[band][f + j] += p;
          if (k * sr > size * 130 && k * sr < size * 6200) full += p;
        }
        power.at(-1)[f + j] += full;
      }
    }
  }
  let strongest = 0;
  for (const e of power) for (const p of e) strongest = Math.max(strongest, p);
  for (let b = 0; b < banks.length; b++) {
    if (power[b].some((p) => p > strongest * 1e-7)) collect(power[b], (1000 * hop) / sr, banks[b]);
  }
}

export function learnRoom(planes: Float32Array[], rate: number, kernel: Kernel, scope?: SampleSpan[]): RoomProfile {
  const sections = passages(planes[0].length, rate, scope);
  const centers = [125, 250, 500, 1000, 2000, 4000, 8000].filter((hz) => hz < rate * 0.44);
  const banks = Array.from({ length: centers.length + 1 }, votes);
  let observed: ReturnType<typeof impulse>;
  for (const { start, end } of sections) {
    observed = impulse(planes, start, end, rate);
    if (observed) break;
  }
  // In an isolated measurement use the same event for every band.
  for (const { start, end } of observed ? [observed] : sections) analyze(planes, rate, start, end, kernel, banks);
  const overall = mode(combine(banks));
  if (!observed && !overall) return blank();
  const estimate = observed?.decay ?? overall.decay * 0.928;
  const decay = bound(estimate);
  const level = observed?.level ?? overall.level;
  const evidence = banks.slice(0, -1).map((b) => mode(b, estimate));
  const support = evidence.filter(
    (e) => e && Math.abs(Math.log(e.decay / estimate)) < 0.42 && e.confidence > 0.15,
  ).length;
  const confidence = observed ? 1 : Math.sqrt(overall.confidence * unit(support / 3));
  if (!observed && (confidence < 0.07 || support < 2)) return blank();
  const early = observed?.early ?? Math.round(Math.min(55, Math.max(39, 43 + 0.007 * decay)));
  const bands = centers.map((hz, j) => {
    const e = evidence[j];
    const reliability = e
      ? Math.min(1, e.confidence * 1.7) * unit((1.05 - Math.abs(Math.log(e.decay / estimate))) * 1.55)
      : 0;
    const t = e ? e.decay * (observed ? 1 : 0.928) : estimate;
    return {
      hz,
      reliability,
      decay: decay * Math.exp(Math.log(t / estimate) * reliability),
      level: level + (!observed && e && overall ? e.level - overall.level : 0) * reliability,
    };
  });
  return { decay, early, confidence, bands, measured: observed?.measured };
}
