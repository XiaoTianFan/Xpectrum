import { foldChannel } from '../dsp/surround';
import { portableConvolution, type Convolution } from './convolution';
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

// Only extrapolate a repeating edge if whole cycles match in the
// neighboring audio. The left and right searches are independent.
function extension(x: Float32Array, rate: number, right: boolean, dc: number) {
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

// A longer, odd, Blackman-Harris tapered Hilbert transform covers four
// cycles at 20 Hz. Process independent channels as a complex pair.
function hilbert(rate: number, planner: Convolution) {
  const radius = Math.ceil(rate * 0.22);
  const n = 2 ** Math.ceil(Math.log2(3 * radius)),
    step = n - 2 * radius;
  const impulse = new Float64Array(n);
  for (let i = 1; i < radius; i += 2) {
    const t = (Math.PI * i) / radius;
    const v =
      (2 / (Math.PI * i)) * (0.35875 + 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) + 0.01168 * Math.cos(3 * t));
    impulse[i] = v;
    impulse[n - i] = -v;
  }
  const filter = planner(impulse, true),
    work = [filter.re, filter.im];
  return (data: Float32Array[], means: number[], progress: (n: number) => void) => {
    const out = data.map((x) => new Float32Array(x.length));
    const pad = data.map((x, j) => [extension(x, rate, false, means[j]), extension(x, rate, true, means[j])]);
    const length = data[0].length;
    for (let start = 0; start < length; start += step) {
      const a = start - radius,
        b = a + n;
      for (let j = 0; j < data.length; j++) {
        const x = data[j],
          dc = means[j],
          r = work[j];
        // A constant input has zero quadrature. Extending with its mean
        // is equivalent to centering before zero padding.
        if (a < 0 || b > length) r.fill(dc);
        r.set(x.subarray(Math.max(0, a), Math.min(length, b)), Math.max(0, -a));
        const [left, right] = pad[j];
        if (left) for (let k = 1; k <= -a; k++) r[-a - k] = x[left - 1 - ((k - 1) % left)];
        if (right) for (let k = 0; k < b - length; k++) r[length - a + k] = x[length - right + (k % right)];
      }
      if (data.length === 1) filter.im.fill(0);
      filter.run();
      for (let j = 0; j < data.length; j++)
        out[j].set(work[j].subarray(radius, radius + Math.min(length - start, step)), start);
      progress(Math.min(1, (start + step) / length));
    }
    return out;
  };
}

function mean(x: Float32Array) {
  let v = 0;
  for (let j = 0; j < x.length; j++) v += x[j];
  return v / x.length;
}

// Allow at most 0.1 dB of extra sample peak. Keep any original
// headroom inside full scale. This guard applies only in Auto.
const peakLimit = (peak: number) => Math.min(Math.max(1, peak), peak * 10 ** (0.1 / 20));

// Sort only the outermost analytic samples in fine angular sectors.
// Linear projections attain their extrema on the convex hull. Interior
// points therefore need no further work during the rotation search.
function hull(x: Float64Array, y: Float64Array, power: Float64Array) {
  const indices: number[] = [];
  for (let j = 0; j < power.length; j++) if (power[j] > 0) indices.push(j);
  indices.sort((i, j) => x[i] - x[j] || y[i] - y[j]);
  const corners: number[] = [];
  function append(i: number, base: number) {
    while (corners.length >= base + 2) {
      const a = corners[corners.length - 2],
        b = corners[corners.length - 1];
      if ((x[b] - x[a]) * (y[i] - y[a]) > (y[b] - y[a]) * (x[i] - x[a])) break;
      corners.pop();
    }
    corners.push(i);
  }
  for (const i of indices) append(i, 0);
  const base = corners.length - 1;
  for (let j = indices.length - 2; j >= 0; j--) append(indices[j], base);
  if (corners.length > 1) corners.pop();
  return { a: Float64Array.from(corners, (j) => x[j]), b: Float64Array.from(corners, (j) => y[j]) };
}

function profile(x: Float32Array, y: Float32Array, dc: number) {
  const sectors = 4096;
  const xs = new Float64Array(sectors),
    ys = new Float64Array(sectors),
    power = new Float64Array(sectors);
  let xx = 0,
    xy = 0,
    yy = 0;
  let xxx = 0,
    xxy = 0,
    xyy = 0,
    yyy = 0,
    energy = 0,
    high = 0,
    low = 0;
  for (let i = 0; i < x.length; i++) {
    const r = x[i] - dc,
      q = -y[i],
      p = r * r + q * q;
    if (!p) continue;
    high = Math.max(high, r);
    low = Math.max(low, -r);
    energy += p;
    xx += r * r;
    xy += r * q;
    yy += q * q;
    xxx += r * r * r;
    xxy += r * r * q;
    xyy += r * q * q;
    yyy += q * q * q;
    // Slope on a diamond is monotone within a quadrant. Avoid one
    // trigonometric call for every input sample.
    const v = Math.abs(q) / (Math.abs(r) + Math.abs(q));
    const quadrant = r >= 0 ? (q >= 0 ? v : 4 - v) : q >= 0 ? 2 - v : 2 + v;
    const slot = Math.round((sectors / 4) * quadrant) & (sectors - 1);
    if (p > power[slot]) {
      power[slot] = p;
      xs[slot] = r;
      ys[slot] = q;
    }
  }
  const peak = Math.max(high, low);
  if (!peak || !energy) return null;
  const { a, b } = hull(xs, ys, power);
  // The search below moves monotonically from -90 to +90 degrees.
  // Each supporting vertex can only move forward around the polygon.
  let upper = 0,
    lower = 0;
  for (let j = 1; j < b.length; j++) {
    if (b[j] < b[upper]) upper = j;
    if (b[j] > b[lower]) lower = j;
  }
  function support(index: number, c: number, s: number) {
    let value = c * a[index] + s * b[index];
    for (;;) {
      const next = (index + 1) % a.length;
      const v = c * a[next] + s * b[next];
      if (!(v > value)) return index;
      index = next;
      value = v;
    }
  }
  const initial = Math.abs(high - low) / peak;
  const limit = peakLimit(Math.max(high + dc, low - dc));
  return {
    energy,
    initial,
    balance: initial,
    score(c: number, s: number) {
      upper = support(upper, c, s);
      lower = support(lower, -c, -s);
      const up = c * a[upper] + s * b[upper],
        down = -c * a[lower] - s * b[lower];
      const skew = c * c * c * xxx + 3 * c * s * (c * xxy + s * xyy) + s * s * s * yyy;
      this.balance = Math.abs(up - down) / Math.max(up, down, 1e-30);
      if (Math.max(up + dc, down - dc) > limit + 1e-9) return Infinity;
      const rise = Math.max(0, Math.max(up, down) / peak - 1);
      // A strong transient cut at the clip boundary can rotate energy
      // outside the file. Prefer angles that keep that energy in the clip.
      const edgeLoss = Math.max(0, Math.abs(1 - (xx * c * c + 2 * xy * c * s + yy * s * s) / xx) - 0.025);
      if (edgeLoss > 0.08) return Infinity;
      return this.balance + (1.15 * Math.abs(skew)) / (energy * peak) + 1.7 * rise + 0.5 * edgeLoss;
    },
  };
}

function best(profiles: ReturnType<typeof profile>[]) {
  const active = profiles.filter(Boolean);
  const total = active.reduce((s, v) => s + v.energy, 0);
  if (!total) return 0;
  const initial = active.reduce((sum, p) => sum + p.energy * p.initial, 0);
  let angle = 0,
    lowest = Infinity;
  for (let j = -900; j <= 900; j++) {
    const degrees = j / 10,
      rad = (degrees * Math.PI) / 180;
    const c = Math.cos(rad),
      s = Math.sin(rad);
    let score = 0,
      balance = 0;
    for (const p of active) {
      score += p.energy * p.score(c, s);
      balance += p.energy * p.balance;
    }
    if (balance > initial + 1e-7 * total) continue;
    score = score / total + Math.abs(degrees) * 0.00015;
    if (score < lowest - 1e-10 || (Math.abs(score - lowest) < 1e-10 && Math.abs(degrees) <= Math.abs(angle))) {
      lowest = score;
      angle = degrees || 0;
    }
  }
  return angle;
}

// At a hard cut some quadrature energy sits outside the recording.
// Limit a correction to the edge windows, preserving the requested
// rotation everywhere else. Never amplify a nearly silent quadrature.
// For linked pairs solve one gain from the combined energy. Do not
// compensate subsonic attenuation on sustained recordings.
function compensate(xs: Float32Array[], ys: Float32Array[], means: number[], rate: number) {
  let e = 0,
    v = 0;
  for (let c = 0; c < xs.length; c++) {
    const x = xs[c],
      y = ys[c],
      dc = means[c];
    for (let j = 0; j < x.length; j++) {
      e += (x[j] - dc) * (x[j] - dc);
      v += y[j] * y[j];
    }
  }
  if (v > e * 0.4 && v < e * 0.985) {
    const last = ys[0].length - 1,
      length = Math.ceil(rate * 0.12),
      count = Math.min(length, Math.ceil((last + 1) / 2));
    let a = 0,
      b = 0;
    const window = (i: number) => 1 - i / length;
    for (const y of ys)
      for (let i = 0; i < count; i++) {
        const j = last - i,
          p = y[i] * y[i] + (i === j ? 0 : y[j] * y[j]),
          w = window(i);
        a += w * w * p;
        b += w * p;
      }
    if (b < 0.3 * e) return;
    // Solve a*k^2 + 2*b*k = missing energy for gain 1 + k*window.
    const k = a > 0 ? Math.min(0.18, (e - v) / (b + Math.sqrt(b * b + a * (e - v)))) : 0;
    if (k)
      for (const y of ys)
        for (let i = 0; i < count; i++) {
          const j = last - i,
            w = 1 + k * window(i);
          y[i] *= w;
          if (j !== i) y[j] *= w;
        }
  }
}

// Exactly proportional channels (including inverted dual mono) should
// cancel sample-for-sample after a linked edit. Use a single transform.
function ratio(a: Float32Array, b: Float32Array) {
  let value = 0;
  for (let i = 0; i < a.length; i++) {
    if (!value && a[i]) {
      value = b[i] / a[i];
      if (!value) return 0;
    }
    if (b[i] !== a[i] * value) return 0;
  }
  return value;
}

export function rotate(
  planes: Float32Array[],
  rate: number,
  opt: Phase,
  progress: (n: number) => void,
  planner: Convolution = portableConvolution,
) {
  const skip = (j: number) => planes.length >= 6 && j === 3;
  const angles = planes.map((_, j) => (skip(j) || opt.auto ? 0 : (opt.angles[opt.linked ? 0 : j] ?? 0)));
  const foldStereo = opt.linked && planes.length > 2;
  let inputs = planes;
  const todo: number[] = [];
  const activity: number[] = [];
  const means = inputs.map((x, j) => {
    if (skip(j) || (!opt.auto && !angles[j])) return 0;
    const dc = mean(x);
    if (x.some((v) => v !== dc)) {
      todo.push(j);
      if (opt.auto && !opt.linked && inputs.length > 1) {
        let energy = 0;
        for (let i = 0; i < x.length; i++) energy += (x[i] - dc) * (x[i] - dc);
        activity[j] = energy;
      }
    }
    return dc;
  });
  if (activity.length) todo.sort((a, b) => activity[b] - activity[a]);
  if (!todo.length) return { planes: phaseMix(planes), angles };
  const transform = hilbert(rate, planner);
  const stats: ReturnType<typeof profile>[] = [];
  const pair: Float32Array[] = [];
  if (foldStereo) for (let i = 0; i < 2; i++) if (!todo.includes(i)) pair[i] = new Float32Array(inputs[0].length);
  // Recheck the actual rounded samples, including DC and any surround
  // sum. Reuse the quadrature buffer to avoid another full-size copy.
  const render = (x: Float32Array, y: Float32Array, dc: number, angle: number) => {
    if (!angle) return true;
    const theta = (angle * Math.PI) / 180,
      c = Math.cos(theta),
      s = Math.sin(theta);
    let before = 0,
      after = 0;
    for (let i = 0; i < x.length; i++) {
      y[i] = dc + (x[i] - dc) * c - y[i] * s;
      before = Math.max(before, Math.abs(x[i]));
      after = Math.max(after, Math.abs(y[i]));
    }
    return !opt.auto || after <= peakLimit(before) + 1e-8;
  };
  // Keep half-turn equivalent solutions in the same hemisphere.
  // Otherwise +89° and -89° can accidentally reverse one channel.
  let reference: number | undefined;
  for (let p = 0; p < todo.length; p += 2) {
    const ids = todo.slice(p, p + 2);
    const scale = ids.length === 2 ? ratio(inputs[ids[0]], inputs[ids[1]]) : 0;
    const columns = scale ? [ids[0]] : ids;
    const sources = columns.map((j) => inputs[j]),
      offsets = columns.map((j) => means[j]);
    const result = transform(sources, offsets, (fraction) =>
      progress((0.94 * (p + ids.length * fraction)) / todo.length),
    );
    if (opt.linked) {
      if (todo.length <= 2) compensate(sources, result, offsets, rate);
    } else for (let j = 0; j < sources.length; j++) compensate([sources[j]], [result[j]], [offsets[j]], rate);
    for (const y of result) {
      const offset = mean(y);
      if (offset) for (let k = 0; k < y.length; k++) y[k] -= offset;
    }
    if (scale) {
      const y = result[0],
        z = new Float32Array(y.length);
      for (let j = 0; j < y.length; j++) z[j] = y[j] * scale;
      result.push(z);
    }
    for (const [index, j] of ids.entries()) {
      const x = inputs[j],
        y = result[index],
        dc = means[j];
      const info = opt.auto ? profile(x, y, dc) : null;
      if (opt.linked) {
        if (info) stats.push(info);
        if (j < 2) pair[j] = y;
        else foldChannel(inputs.length, j, y, pair[0], pair[1]);
        continue;
      }
      if (opt.auto) {
        let angle = best([info]);
        if (info) {
          reference ??= angle;
          if (Math.abs(angle - reference) > 90) angle += angle > reference ? -180 : 180;
        }
        angles[j] = angle;
      }
      if (angles[j]) {
        if (render(x, y, dc, angles[j])) x.set(y);
        else angles[j] = 0;
      }
    }
  }
  // Fold the quadrature pair in exactly the same order in Auto and
  // Manual so fine-tuning an automatic result starts with the same audio.
  if (opt.linked) {
    const angle = opt.auto ? best(stats) : angles[0];
    angles.forEach((_, i) => (angles[i] = skip(i) ? 0 : angle));
    if (foldStereo) inputs = phaseMix(planes);
    if (angle) {
      const safe = inputs.every((x, j) => !pair[j] || render(x, pair[j], foldStereo ? mean(x) : means[j], angle));
      if (safe)
        inputs.forEach((x, j) => {
          if (pair[j]) x.set(pair[j]);
        });
      else angles.fill(0);
    }
  }
  return { planes: phaseMix(inputs), angles };
}

function phaseMix(planes: Float32Array[]) {
  for (let c = 2; c < planes.length; c++) foldChannel(planes.length, c, planes[c], planes[0], planes[1]);
  return planes.slice(0, 2);
}
