import { fft, inverseFft } from '../fft';
import { fixedOffsets, inRange, ranked, type AudioSlice, type Passage, type Offset, type Search } from './alignment';
import { mapTime, type Point } from './warp';

// Broad log-energy bands follow vowels, consonants and breaths across
// differences in pitch, recording level and fine waveform phase.
const edges = [65, 210, 345, 515, 745, 1000, 1360, 1840, 2500, 3400, 4600, 6200, 8000];
const bands = edges.length - 1;
const dims = bands + 3;
type Features = { data: Float32Array; active: Uint8Array; count: number };
type Seed = Offset & { scale: number };

function describe({ x, rate }: AudioSlice, fps: number, high: number): Features {
  const count = Math.floor((x.length * fps) / rate);
  const data = new Float32Array(count * dims);
  const active = new Uint8Array(count);
  const stride = Math.max(1, Math.floor(rate / 16000));
  const n = rate / stride > 23000 ? 1024 : 512;
  const window = Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const real = new Float32Array(n),
    imag = new Float32Array(n);
  const bins = edges.map((hz) => Math.round((Math.min(hz, high) * n * stride) / rate));
  const level = new Float32Array(count);
  let peak = -Infinity;
  for (let i = 0; i < count; i++) {
    const start = Math.round(((i + 0.5) * rate) / fps) - (n / 2) * stride;
    for (let j = 0; j < n; j++) {
      let sum = 0;
      for (let k = 0; k < stride; k++) sum += x[start + j * stride + k] ?? 0;
      real[j] = (sum * window[j]) / stride;
    }
    imag.fill(0);
    fft(real, imag);
    let full = 0;
    for (let j = 0; j < bands; j++) {
      let power = 0;
      for (let k = bins[j]; k < bins[j + 1]; k++) power += real[k] ** 2 + imag[k] ** 2;
      full += power;
      data[i * dims + j] = 10 * Math.log10(1e-15 + power / (n * n));
    }
    level[i] = 10 * Math.log10(1e-15 + full / (n * n));
    peak = Math.max(peak, level[i]);
  }
  // Remove each recording's long-term coloration. Silent frames have no
  // matching weight, so common leading or trailing silence cannot win.
  const gate = Math.max(-100, peak - 48);
  let voiced = 0;
  for (let i = 0; i < count; i++)
    if (level[i] > gate) {
      active[i] = 1;
      voiced++;
    }
  if (!voiced) return { data: data.fill(0), active, count };
  for (let j = 0; j < bands; j++) {
    let mean = 0,
      square = 0;
    for (let i = 0; i < count; i++)
      if (active[i]) {
        const v = Math.max(peak - 62, data[i * dims + j]);
        mean += v;
        square += v * v;
      }
    mean /= voiced;
    const deviation = Math.sqrt(Math.max(36, square / voiced - mean * mean));
    for (let i = 0; i < count; i++) {
      const k = i * dims + j;
      data[k] = active[i] ? (Math.max(peak - 62, data[k]) - mean) / deviation : 0;
    }
  }
  // Local changes distinguish the two sides of a syllable boundary.
  const gap = Math.max(1, Math.round(fps * 0.025));
  for (let i = 0; i < count; i++)
    if (active[i]) {
      const a = Math.max(0, i - gap) * dims,
        b = Math.min(count - 1, i + gap) * dims;
      for (let j = 0; j < bands; j++) data[i * dims + bands + (j >> 2)] += (data[b + j] - data[a + j]) * 0.22;
    }
  for (let i = 0; i < count; i++) {
    let norm = 0;
    for (let j = 0; j < dims; j++) norm += data[i * dims + j] ** 2;
    const gain = 1 / Math.sqrt(Math.max(0.1, norm));
    for (let j = 0; j < dims; j++) data[i * dims + j] *= gain;
  }
  return { data, active, count };
}

// Cross-correlate feature sequences at a bank of possible tempos. Sum
// the complex products first so each tempo needs only one inverse FFT.
function candidates(a: Features, b: Features, fps: number, options: Search) {
  const limit = options.stretch / 100;
  const stride = Math.max(1, Math.round(fps / 40), Math.ceil(Math.max(a.count, b.count) / 4096));
  const hz = fps / stride,
    na = Math.ceil(a.count / stride);
  const n = 2 ** Math.ceil(Math.log2(na + Math.ceil((b.count * (1 + limit)) / stride)));
  const ar = new Float64Array(n),
    ai = new Float64Array(n);
  const br = new Float64Array(n),
    bi = new Float64Array(n);
  const left = Array.from({ length: dims }, (_, d) => {
    const re = new Float64Array(n),
      im = new Float64Array(n);
    for (let i = 0; i < na; i++) re[i] = a.data[i * stride * dims + d];
    fft(re, im);
    return { re, im };
  });
  const prefix = (f: Features, size: number, scale: number) => {
    const counts = new Uint32Array(size + 1);
    for (let i = 0; i < size; i++)
      counts[i + 1] = counts[i] + f.active[Math.min(f.count - 1, Math.floor((i * stride) / scale))];
    return counts;
  };
  const pa = prefix(a, na, 1);
  const steps = Math.min(12, Math.ceil(limit / 0.025));
  const seeds: Seed[] = [];
  for (let p = -steps; p <= steps; p++) {
    const scale = 1 + (p * limit) / (steps || 1);
    const nb = Math.ceil((b.count * scale) / stride),
      pb = prefix(b, nb, scale);
    ar.fill(0);
    ai.fill(0);
    for (let d = 0; d < dims; d++) {
      const { re, im } = left[d];
      br.fill(0);
      bi.fill(0);
      for (let i = 0; i < nb; i++) br[i] = b.data[Math.min(b.count - 1, Math.floor((i * stride) / scale)) * dims + d];
      fft(br, bi);
      for (let k = 0; k < n; k++) {
        ar[k] += re[k] * br[k] + im[k] * bi[k];
        ai[k] += re[k] * bi[k] - im[k] * br[k];
      }
    }
    inverseFft(ar, ai);
    const shorter = Math.min(na, nb);
    const min = Math.max(4, Math.floor((shorter * options.overlap) / 100));
    for (let lag = min - na; lag <= nb - min; lag++) {
      const seconds = lag / hz / (lag > 0 ? scale : 1);
      if (options.radius && Math.abs(seconds - options.center) > options.radius + 1 / hz) continue;
      const i = Math.max(0, -lag),
        j = Math.max(0, lag);
      const overlap = Math.min(na - i, nb - j);
      const weight = (pa[i + overlap] - pa[i] + pb[j + overlap] - pb[j]) / 2;
      if (weight < 3) continue;
      const score = (ar[(lag + n) % n] / weight) * Math.sqrt(overlap / shorter);
      if (score > 0.01) seeds.push({ seconds, scale, score });
    }
  }
  return ranked(seeds, 0.065, 8);
}

function similarity(a: Features, b: Features, i: number, j: number) {
  if (i < 0 || i >= a.count || j < 0 || j >= b.count) return -0.25;
  if (!a.active[i] || !b.active[j]) return a.active[i] === b.active[j] ? 0 : -0.25;
  let total = 0;
  for (let d = 0; d < dims; d++) total += a.data[i * dims + d] * b.data[j * dims + d];
  return total;
}

// Banded dynamic programming, in source-frame units. Each edge changes
// duration by at most the user's stretch allowance, including at the
// endpoints. A small deformation penalty favors a straight clock on ties.
function follow(a: Features, b: Features, seed: Seed, fps: number, duration: number, opt: Search): Offset | null {
  const start = Math.max(0, seed.seconds * fps),
    first = Math.max(0, -seed.seconds * fps);
  const end = Math.min(b.count, start + (a.count - first) / seed.scale);
  const count = Math.max(1, Math.round((end - start) / Math.max(4, (fps * opt.spacing) / 1000)));
  const hop = (end - start) / count;
  if (hop <= 0) return null;
  const change = (hop * opt.stretch) / 100;
  const jumps = change ? Math.min(12, Math.max(2, Math.ceil(change))) : 0;
  const q = change ? change / jumps : 1;
  const radius = Math.min(80, Math.ceil((fps * Math.min(1.2, 0.055 + opt.stretch * 0.022)) / q));
  const width = radius * 2 + 1;
  const path = new Uint16Array(width * (count + 1));
  const center = (k: number) => Math.round((k * hop * (seed.scale - 1)) / q);
  const at = (k: number, j: number) => first + k * hop + (j - radius + center(k)) * q;
  let prev = new Float32Array(width),
    next = new Float32Array(width);
  for (let k = 0; k <= count; k++) {
    const t = start + k * hop;
    const from = Math.ceil(Math.max(start, t - hop / 2)),
      to = Math.ceil(Math.min(end, t + hop / 2));
    const advance = center(k) - center(k - 1);
    next.fill(-Infinity);
    for (let j = 0; j < width; j++) {
      const y = at(k, j);
      if (!k && !inRange((start - y) / fps, opt)) continue;
      let score = 0;
      for (let m = from; m < to; m++) score += similarity(a, b, Math.round(y + (m - t) * seed.scale), m);
      let best = k ? -Infinity : 0;
      if (k)
        for (let step = -jumps; step <= jumps; step++) {
          const last = j + advance - step;
          if (last < 0 || last >= width) continue;
          const value = prev[last] - hop * 0.035 * (step / (jumps || 1)) ** 2;
          if (value > best) {
            best = value;
            path[k * width + j] = last;
          }
        }
      next[j] = best + score;
    }
    [prev, next] = [next, prev];
  }
  let state = prev.indexOf(Math.max(...prev));
  if (!Number.isFinite(prev[state])) return null;
  const anchors: Point[] = [];
  for (let k = count; k >= 0; k--) {
    anchors.push({ x: (start + k * hop) / fps, y: at(k, state) / fps });
    state = path[k * width + state];
  }
  anchors.reverse();
  const seconds = anchors[0].x - anchors[0].y;
  const map = anchors.map(({ x, y }, i) => ({
    x,
    y: seconds + y + (!i || i === count ? 0 : 0.13 * (anchors[i - 1].y + anchors[i + 1].y - 2 * y)),
  }));
  map[0].y = map[0].x;
  if (map[0].x > 0) map.unshift({ x: 0, y: 0 });
  const last = map.at(-1);
  if (duration - last.x > 1e-8) map.push({ x: duration, y: last.y + duration - last.x });
  let sum = 0,
    weight = 0,
    voices = 0;
  for (let j = 0; j < b.count; j++) {
    const i = Math.round((mapTime(map, j / fps) - seconds) * fps);
    if (i < 0 || i >= a.count) continue;

    if (!a.active[i] && !b.active[j]) continue;
    if (a.active[i] && b.active[j]) voices++;
    sum += similarity(a, b, i, j);
    weight++;
  }
  const full = map.at(-1).y;
  const shared = Math.min(a.count / fps, full - seconds) - Math.max(0, -seconds);
  const fraction = shared / Math.min(full, a.count / fps);
  if (voices < Math.max(4, 0.12 * fps) || fraction + 1e-7 < opt.overlap / 100 || !weight) return null;
  const score = Math.min(1, sum / weight);
  if (score < opt.fit / 100) return null;
  const stretched = map.some((p) => Math.abs(p.y - p.x) > 1e-6);
  return { seconds, score, overlap: shared, ...(stretched ? { map } : {}) };
}

// Mark runs with evidence from both takes. Coordinates are reference seconds.
// Keep short consonant gaps together, but leave rests and unrelated sections dim.
function passages(match: Offset, a: Features, b: Features, fps: number) {
  const spans: Passage[] = [];
  for (let j = 0; j < b.count; j++) {
    if (!b.active[j]) continue;
    const time = mapTime(match.map, j / fps) - match.seconds;
    const i = Math.round(time * fps);
    if (!a.active[i] || similarity(a, b, i, j) < 0.22) continue;
    const last = spans.at(-1);
    if (last && time - last.end < 0.13) last.end = time + 1 / fps;
    else spans.push({ start: time, end: time + 1 / fps });
  }
  return spans.filter((r) => r.end - r.start >= Math.min(0.05, 1.5 / fps));
}

export function findAlignments(ref: AudioSlice, other: AudioSlice, options: Search): Offset[] {
  const fixed = fixedOffsets(ref, other, options);
  const exact = !options.stretch && fixed[0]?.score > 0.85;
  const duration = other.x.length / other.rate;
  const longest = Math.max(duration, ref.x.length / ref.rate);
  if (Math.min(duration, ref.x.length / ref.rate) < 0.25) return fixed;
  const fps = Math.min(100, 24000 / longest);
  const high = Math.min(ref.rate, other.rate) * 0.48;
  const a = describe(ref, fps, high),
    b = describe(other, fps, high);
  const seeds = exact ? [] : candidates(a, b, fps, options);
  if (!exact && options.radius) seeds.push({ seconds: options.center, scale: 1, score: 0 });
  for (const seed of seeds) {
    const result = follow(a, b, seed, fps, duration, options);
    if (result) fixed.push(result);
  }
  const result = ranked(fixed, 0.1, 3);
  return result
    .filter((c) => c.score >= result[0].score - 0.25)
    .map((c) => ({ ...c, passages: passages(c, a, b, fps) }));
}
