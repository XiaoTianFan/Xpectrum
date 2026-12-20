import { foldChannel } from '../dsp/surround';
import { fft, inverseFft } from '../fft';
import { inspect, type Detector } from './trueCeiling';

export type Normalize = { kind: 'normalize'; target: number; truePeak: boolean };
export type Phase = { kind: 'phase'; source?: boolean; linked: boolean; auto: boolean; angles: number[] };

export function normalize(
  planes: Float32Array[],
  opt: Normalize,
  detector: Detector | undefined,
  progress: (n: number) => void,
  measured?: number,
) {
  let peak = measured ?? 0;
  if (measured === undefined) {
    const bins = opt.truePeak ? new Float32Array(Math.ceil(planes[0].length / 16)) : null;
    for (const [c, x] of planes.entries()) {
      if (opt.truePeak)
        peak = Math.max(
          peak,
          inspect(x, detector, bins, Infinity, (n) => progress((c + n) / planes.length)),
        );
      else for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    }
  }
  if (!peak) return { measured: 0, note: 'Silent recording · No gain applied.' };
  const db = 20 * Math.log10(peak);
  // One constant gain across channels. Allow a small rounding margin for
  // float32 sample quantization and intersample reconstruction.
  const gain = (10 ** (opt.target / 20) / peak) * (opt.truePeak ? 0.999998 : 0.99999994);
  for (const x of planes) for (let i = 0; i < x.length; i++) x[i] *= gain;
  return {
    measured: peak,
    note:
      'Peak ' +
      db.toFixed(2) +
      (opt.truePeak ? ' dBTP' : ' dBFS') +
      ' · Gain ' +
      (db < opt.target ? '+' : '') +
      (opt.target - db).toFixed(2) +
      ' dB',
  };
}

// Zero-centred, odd Hilbert FIR. Overlap-save discards the circular edges
// on both sides, keeping the quadrature signal sample-aligned without
// padding an entire recording to the next power of two.
function hilbert(rate: number) {
  const radius = 2 ** Math.ceil(Math.log2(rate * 0.09));
  const n = radius * 4,
    step = n - 2 * radius;
  const re = new Float64Array(n),
    im = new Float64Array(n);
  const response = new Float64Array(n);
  for (let i = 1; i < radius; i += 2) {
    const t = (Math.PI * i) / radius;
    const h = (2 / (Math.PI * i)) * (0.42 + 0.5 * Math.cos(t) + 0.08 * Math.cos(2 * t));
    re[i] = h;
    re[n - i] = -h;
  }
  fft(re, response);
  return (x: Float32Array, dc: number, progress: (n: number) => void) => {
    const y = new Float32Array(x.length);
    for (let start = 0; start < x.length; start += step) {
      re.fill(0);
      im.fill(0);
      const a = start - radius;
      for (let i = Math.max(0, -a), end = Math.min(n, x.length - a); i < end; i++) re[i] = x[a + i] - dc;
      fft(re, im);
      for (let i = 0; i < n; i++) {
        const r = re[i];
        re[i] = -im[i] * response[i];
        im[i] = r * response[i];
      }
      inverseFft(re, im);
      y.set(re.subarray(radius, radius + Math.min(step, x.length - start)), start);
      progress((start + step) / x.length);
    }
    return y;
  };
}

// Retain the outermost analytic sample in each quarter-degree sector.
// A candidate's positive and negative peaks are projections of this hull.
// Accumulate cubic moments too, so a lone outlier doesn't dictate the
// rotation of a long, otherwise symmetric passage.
function profile(x: Float32Array, y: Float32Array, dc: number) {
  const sectors = 1440;
  const a = new Float64Array(sectors),
    b = new Float64Array(sectors),
    power = new Float64Array(sectors);
  let xxx = 0,
    xxy = 0,
    xyy = 0,
    yyy = 0,
    energy = 0,
    peak = 0;
  for (let i = 0; i < x.length; i++) {
    const r = x[i] - dc,
      q = -y[i],
      p = r * r + q * q;
    peak = Math.max(peak, Math.abs(r));
    energy += p;
    xxx += r * r * r;
    xxy += r * r * q;
    xyy += r * q * q;
    yyy += q * q * q;
    const k = Math.round((Math.atan2(q, r) * sectors) / (2 * Math.PI) + sectors / 2) % sectors;
    if (p > power[k]) {
      power[k] = p;
      a[k] = r;
      b[k] = q;
    }
  }
  if (!peak || !energy) return null;
  return {
    energy,
    score(c: number, s: number) {
      let up = 0,
        down = 0;
      for (let i = 0; i < sectors; i++) {
        const v = c * a[i] + s * b[i];
        up = Math.max(up, v);
        down = Math.max(down, -v);
      }
      const skew = c * c * c * xxx + 3 * c * s * (c * xxy + s * xyy) + s * s * s * yyy;
      const balance = Math.abs(up - down) / peak;
      const rise = Math.max(0, Math.max(up, down) / peak - 1);
      return balance + (2 * Math.abs(skew)) / (energy * peak) + 2 * rise;
    },
  };
}

function best(profiles: ReturnType<typeof profile>[]) {
  const active = profiles.filter(Boolean);
  const total = active.reduce((sum, p) => sum + p.energy, 0);
  if (!total) return 0;
  let angle = 0,
    lowest = Infinity;
  const check = (degrees: number) => {
    const rad = (degrees * Math.PI) / 180;
    const score =
      active.reduce((sum, p) => sum + p.score(Math.cos(rad), Math.sin(rad)) * (p.energy / total), 0) +
      Math.abs(degrees) * 0.00015;
    if (score < lowest) {
      lowest = score;
      angle = degrees;
    }
  };
  check(0);
  for (let i = 1; i <= 90; i++) {
    check(i);
    check(-i);
  }
  const center = angle;
  for (let i = -9; i <= 9; i++) if (Math.abs(center + i / 10) <= 90) check(center + i / 10);
  return angle;
}

export function rotate(planes: Float32Array[], rate: number, opt: Phase, progress: (n: number) => void) {
  // Standard stereo downmix excludes the LFE. It must not influence a
  // linked search, even when its peaks exceed those of all other channels.
  const skip = (c: number) => planes.length >= 6 && c === 3;
  const transform = hilbert(rate);
  const angles = planes.map((_, c) => opt.angles[opt.linked ? 0 : c] ?? 0);
  const means = planes.map((x) => {
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i];
    return sum / x.length;
  });
  // For independent rotation we can consume the quadrature one channel
  // at a time. A linked search keeps a single stereo pair, even on 7.1.
  const quadrature: Float32Array[] = [];
  const profiles: ReturnType<typeof profile>[] = [];
  const mixFirst = opt.linked && planes.length > 2;
  const apply = (x: Float32Array, y: Float32Array, dc: number, angle: number) => {
    if (!angle) return;
    const theta = (angle * Math.PI) / 180,
      c = Math.cos(theta),
      s = Math.sin(theta);
    for (let i = 0; i < x.length; i++) x[i] = dc + (x[i] - dc) * c - y[i] * s;
  };
  let reference: number | undefined;
  for (const [j, x] of planes.entries()) {
    if (skip(j)) {
      angles[j] = 0;
      continue;
    }
    if (!opt.auto && (!angles[j] || mixFirst)) continue;
    const y = transform(x, means[j], (n) =>
      progress((0.94 * (j + Math.min(1, n))) / (planes.length + (mixFirst ? 2 : 0))),
    );
    const stats = opt.auto ? profile(x, y, means[j]) : null;
    if (opt.linked) {
      if (stats) profiles.push(stats);
      if (!mixFirst) quadrature[j] = y;
      continue;
    }
    if (opt.auto) {
      let angle = best([stats]);
      // Mirrored optima (+89° and -89°) can flip the stereo image.
      // A half-turn preserves asymmetry. Resolve that ambiguity relative
      // to the first audible channel instead of choosing opposite polarity.
      if (stats) {
        reference ??= angle;
        if (Math.abs(angle - reference) > 90) angle += angle > reference ? -180 : 180;
      }
      angles[j] = angle;
    }
    apply(x, y, means[j], angles[j]);
  }
  if (opt.linked) {
    const angle = opt.auto ? best(profiles) : angles[0];
    angles.forEach((_, i) => (angles[i] = skip(i) ? 0 : angle));
    if (mixFirst) {
      // The downmix, mean and quadrature are linear. Sum channels before
      // applying the common rotation, preserving relative channel phase.
      const pair = phaseMix(planes);

      if (angle)
        for (const [j, x] of pair.entries()) {
          let dc = 0;
          for (let i = 0; i < x.length; i++) dc += x[i];
          dc /= x.length;
          const y = transform(x, dc, (n) =>
            progress((0.94 * (angles.length + j + Math.min(1, n))) / (angles.length + 2)),
          );
          apply(x, y, dc, angle);
        }
      return { planes: pair, angles };
    } else planes.forEach((x, j) => apply(x, quadrature[j], means[j], angle));
  }
  return { planes: phaseMix(planes), angles };
}

function phaseMix(planes: Float32Array[]) {
  for (let c = 2; c < planes.length; c++) foldChannel(planes.length, c, planes[c], planes[0], planes[1]);
  return planes.slice(0, 2);
}
