import type { PcmAudio } from '../dsp/pcm';
import type { Pitch, Stretch, Point } from './warp';
import type { TimeBlock as Job } from './retime';

// Spherical interpolation keeps the power steady for two versions of
// the same signal, from aligned through uncorrelated to opposing phase.
// All channels use one angle, so the fade doesn't move the stereo image.
export function joinSignals(wet: Float32Array[], dry: Float32Array[], fromDry: boolean) {
  const n = wet[0].length;
  const correlation = (a: Float32Array[], b: Float32Array[]) => {
    let aa = 0,
      bb = 0,
      ab = 0;
    for (let c = 0; c < a.length; c++)
      for (let i = 0; i < n; i++) {
        const x = a[c][i],
          y = b[c][i];
        aa += x * x;
        bb += y * y;
        ab += x * y;
      }
    return ab / Math.sqrt(aa * bb + 1e-36);
  };
  const rho = correlation(wet, dry);
  const angle = (v: number) => Math.acos(Math.max(-0.96, Math.min(0.999999, v)));
  // Near antipodes a direct blend can null the note, and the sphere's
  // shortest arc is ill-conditioned. Use a unit-gain allpass centered on
  // the measured one-sample correlation as an intermediate direction.
  let middle: Float32Array[];
  if (rho < -0.94) {
    let sum = 0,
      diff = 0;
    for (const x of wet)
      for (let i = 1; i < n; i++) {
        sum += (x[i] + x[i - 1]) ** 2;
        diff += (x[i] - x[i - 1]) ** 2;
      }
    const k = Math.max(
      -0.999,
      Math.min(0.999, (Math.sqrt(diff) - Math.sqrt(sum)) / (Math.sqrt(diff) + Math.sqrt(sum) + 1e-20)),
    );
    middle = wet.map((x) => {
      const y = new Float32Array(n);
      let z = x[0] * (1 - k);
      for (let i = 0; i < n; i++) {
        y[i] = k * x[i] + z;
        z = x[i] - k * y[i];
      }
      return y;
    });
  }
  const a = angle(middle ? correlation(wet, middle) : rho),
    b = middle ? angle(correlation(middle, dry)) : a;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const u = (fromDry ? 1 : 0) + (fromDry ? -1 : 1) * (t * t * (3 - 2 * t));
    const right = middle && u > 0.5;
    const f = middle ? 2 * u - (right ? 1 : 0) : u;
    const theta = right ? b : a;
    const l = right ? middle : wet,
      r = middle && !right ? middle : dry;
    const alpha = Math.sin(theta * (1 - f)) / Math.sin(theta),
      beta = Math.sin(theta * f) / Math.sin(theta);
    for (let c = 0; c < wet.length; c++) wet[c][i] = l[c][i] * alpha + r[c][i] * beta;
  }
}

// A spectral phase rotation can outlast an automated move. Hand back
// exact source samples on steady unity sections, including an offset
// section after a pin. Keep short crossfades only at the joins.
export function passThrough(
  src: PcmAudio,
  effect: Pitch | Stretch | undefined,
  map: Point[],
  size: number,
  render: (job: Job) => void,
) {
  const rate = src.sampleRate;
  const dry: { start: number; end: number; shift: number }[] = [];
  const keep = (a: number, b: number, shift: number) => {
    const start = Math.max(0, Math.round(a)),
      end = Math.min(size, Math.round(b));
    const tail = dry.at(-1);
    if (tail && tail.end === start && tail.shift === shift) tail.end = end;
    else if (end > start) dry.push({ start, end, shift });
  };
  if (effect?.kind === 'pitch') {
    const base = effect.semitones + effect.cents / 100;
    if (effect.automate)
      for (let i = 1; i < effect.line.length; i++) {
        const a = effect.line[i - 1],
          b = effect.line[i];
        if (Math.abs(base + a.y) < 1e-10 && Math.abs(base + b.y) < 1e-10) keep(a.x * size, b.x * size, 0);
      }
  } else
    for (let i = 1; i < map.length; i++) {
      const a = map[i - 1],
        b = map[i];
      const shift = Math.round((a.x - a.y) * rate);
      if (
        !a.logSpeedRatio &&
        Math.abs((a.x - a.y) * rate - shift) < 1e-6 &&
        Math.abs((b.x - b.y) * rate - shift) < 1e-6
      )
        keep(a.y * rate, b.y * rate, shift);
    }
  const runs = dry.filter((v) => v.end - v.start > rate * 0.04);
  if (!runs.length) return render;
  // Evaluate a complete transition once. Its correlation must be the
  // same whether a page boundary falls inside it or outside it.
  let cached: { at: number; data: Float32Array[] };
  let next = -1;
  return (job: Job) => {
    const { start, end, out, offset } = job;
    if (start !== next) cached = undefined;
    next = end;
    let cursor = start;
    let lo = 0,
      hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (runs[mid].end <= start) lo = mid + 1;
      else hi = mid;
    }
    const wet = (to: number) => {
      if (to > cursor) render({ ...job, start: cursor, end: to });
    };
    const fade = (at: number, n: number, shift: number, fromDry: boolean) => {
      const a = Math.max(at, start),
        b = Math.min(end, at + n);
      if (a >= b) return;
      if (cached?.at !== at) {
        const data = out.map(() => new Float32Array(n));
        render({ ...job, out: data, offset: at, start: at, end: at + n });
        const original = data.map((_, c) => src.read(c, at + shift, n));
        joinSignals(data, original, fromDry);
        cached = { at, data };
      }
      for (let c = 0; c < out.length; c++) out[c].set(cached.data[c].subarray(a - at, b - at), a - offset);
    };
    for (let j = lo; j < runs.length && runs[j].start < end; j++) {
      const { start: first, end: last, shift } = runs[j];
      const width = Math.round(Math.min(rate * 0.096, (last - first) / 3));
      const before = first ? width : 0,
        after = last < size ? width : 0;
      wet(first);
      fade(first, before, shift, false);
      const a = Math.max(start, first + before),
        b = Math.min(end, last - after);
      if (b > a) for (let c = 0; c < out.length; c++) src.copyTo(out[c], a - offset, c, a + shift, b - a);
      fade(last - after, after, shift, true);
      cursor = Math.min(end, last);
    }
    wet(end);
  };
}
