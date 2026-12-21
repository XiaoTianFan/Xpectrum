import type { Measurements } from './measurements';
import { peakTrace } from './peakRepair';
import type { Mark } from './changes';
import { applyWidths, type WidthBand } from './stereoWidth';
import type { SampleSpan } from '../dsp/audition';
import type { Point } from './warp';
import type { NoiseGate, GateTrace } from './gate';

export type DeEss = { kind: 'deess'; frequency: number; threshold: number; reduction: number; attack: number; release: number };
export { declip, type DeClip } from './peakRepair';
export { peakTrace };
export type Fade = {
  kind: 'fade';
  direction: 'in' | 'out';
  bend?: number;
  curve: 'linear' | 'power' | 'smooth' | 'slow';
};
export type Image = {
  kind: 'image';
  pan: number;
  width: number;
  advanced: boolean;
  bands: WidthBand[];
};
// Linked effects share one trace. Peak edits track each channel separately.
export type Trace = { values: Float32Array; right?: Float32Array; step: number; scale: number };
const db = (value: number) => 10 ** (value / 20);

// Map the poles of a third-order Butterworth prototype to a bandpass.
// Prewarp the lower edge and center separately to preserve the user's
// center frequency even near Nyquist. Both passes use the same three
// sections: unity at the center with zero phase and a flat passband.
function bandFilter(rate: number, hz: number) {
  const center = Math.PI * Math.min(hz / rate, 0.45);
  // Roughly 1.4 octaves in the unwarped limit.
  const k = Math.tan(center),
    lower = Math.tan(center * 0.61);
  const width = (k * k) / lower - lower;
  function section(damping: number, square: number) {
    const scale = 1 / (1 + damping + square);
    return { b: width * scale, a1: 2 * (square - 1) * scale, a2: (square + 1 - damping) * scale };
  }
  const a = section(width, k * k);
  // Complex conjugate poles each yield two roots of the band transform.
  const r = -width / 4,
    i = -Math.sqrt(3) * r;
  const dx = r * r - i * i - k * k,
    dy = 2 * r * i;
  const length = Math.hypot(dx, dy);
  const re = Math.sqrt((length + dx) / 2),
    im = -Math.sqrt((length - dx) / 2);
  const b = section(-2 * (r + re), (r + re) ** 2 + (i + im) ** 2);
  const c = section(-2 * (r - re), (r - re) ** 2 + (i - im) ** 2);
  function pass(
    input: Float32Array,
    y: Float32Array,
    start: number,
    direction: 1 | -1,
    state: Float64Array,
    slot: number,
    next = -1,
  ) {
    const first = direction > 0 ? 0 : y.length - 1,
      end = direction > 0 ? y.length : -1;
    let p = state[slot],
      q = state[slot + 1],
      u = state[slot + 2],
      v = state[slot + 3],
      s = state[slot + 4],
      t = state[slot + 5];
    for (let j = first; j !== end; j += direction) {
      // Stop recursive tails entering the subnormal range on silence.
      if (
        ((start + j) & 127) === 0 &&
        Math.abs(p) + Math.abs(q) + Math.abs(u) + Math.abs(v) + Math.abs(s) + Math.abs(t) < 1e-32
      ) {
        p = q = u = v = s = t = 0;
      }
      const w = input[j] * a.b,
        one = w + p;
      p = q - a.a1 * one;
      q = -w - a.a2 * one;
      const z = one * b.b,
        two = z + u;
      u = v - b.a1 * two;
      v = -z - b.a2 * two;
      const h = two * c.b,
        three = h + s;
      s = t - c.a1 * three;
      t = -h - c.a2 * three;
      y[j] = three;
    }
    if (next !== -1) {
      state[next] = p;
      state[next + 1] = q;
      state[next + 2] = u;
      state[next + 3] = v;
      state[next + 4] = s;
      state[next + 5] = t;
    }
  }
  return { pass, coefficient: a.b };
}

// A short clip fits in the preview cache. On longer takes retain just the
// energies and the six filter delays in each direction every 64 ms. This
// lets us recreate a block in isolation with exactly the same edge state.
const hops = 64;
function analyzeEss(x: Float32Array, rate: number, hz: number, step: number) {
  const n = x.length,
    span = step * hops;
  const count = Math.ceil(n / span),
    frames = Math.ceil(n / step);
  const state = new Float64Array(12 * (count + 1)),
    band = new Float32Array(n);
  const { pass, coefficient } = bandFilter(rate, hz);
  // Initialize the first biquad to its steady state for constant input.
  state[0] = state[1] = -(x[0] ?? 0) * coefficient;
  for (let j = 0; j < count; j++) {
    const start = j * span;
    pass(x.subarray(start, start + span), band.subarray(start, start + span), start, 1, state, 12 * j, 12 * (j + 1));
  }
  state[12 * count + 6] = state[12 * count + 7] = -(band[n - 1] ?? 0) * coefficient;
  for (let j = count - 1; j >= 0; j--) {
    const start = j * span,
      chunk = band.subarray(start, start + span);
    pass(chunk, chunk, start, -1, state, 12 * (j + 1) + 6, 12 * j + 6);
  }
  const power = new Float64Array(frames + 1),
    total = new Float64Array(frames + 1);
  for (let j = 0; j < frames; j++) {
    let bp = 0,
      tp = 0;
    for (let i = j * step, end = Math.min(n, i + step); i < end; i++) {
      bp += band[i] * band[i];
      tp += x[i] * x[i];
    }
    power[j + 1] = power[j] + bp;
    total[j + 1] = total[j] + tp;
  }
  return { band, power, total, state };
}

type EssAnalysis = ReturnType<typeof analyzeEss>;
function compactEss({ power, total, state }: EssAnalysis): EssAnalysis {
  return { power, total, state, band: new Float32Array(0) };
}

function blockSamples(profiles: EssAnalysis[], planes: Float32Array[], rate: number, hz: number, step: number) {
  const span = hops * step;
  const samples = profiles.map((p) => (p.band.length ? p.band : new Float32Array(span)));
  const offsets = new Float64Array(profiles.length);
  const { pass } = bandFilter(rate, hz);
  // Re-filter before changing any sample in the block. The adjacent
  // blocks are irrelevant once both boundary states have been saved.
  function read(start: number) {
    const j = Math.floor(start / span),
      origin = j * span;
    for (let c = 0; c < profiles.length; c++) {
      const { band, state } = profiles[c];
      if (band.length) continue;
      const input = planes[c].subarray(origin, origin + span);
      const y = samples[c].subarray(0, input.length);
      pass(input, y, origin, 1, state, j * 12);
      pass(y, y, origin, -1, state, 12 * (j + 1) + 6);
      offsets[c] = origin;
    }
    return origin + span;
  }
  return { samples, offsets, read };
}

export function deess(planes: Float32Array[], rate: number, opt: DeEss, mark?: Mark, cache?: Measurements): Trace {
  const n = planes[0].length,
    step = Math.max(1, Math.round(rate / 1000));
  const values = new Float32Array(Math.ceil(n / step));
  const profiles = planes.map((x, c) =>
    cache
      ? cache.readCompact(c, analyzeEss, compactEss, x, rate, opt.frequency, step)
      : analyzeEss(x, rate, opt.frequency, step),
  );
  const release = Math.exp((-1000 * step) / (opt.release * rate));
  // Squared samples of high notes beat against Nyquist. Widen the
  // normal 2 ms window at low sample rates to average that ripple.
  const edge = rate / 2 - Math.min(opt.frequency, rate * 0.45);
  const radius = Math.max(1, Math.ceil(rate / (edge * step)));
  const guard = radius + 1;
  // Prefix energies serve RMS, 6 ms prominence and both
  // persistence checks without filtering the rest of the signal.
  for (const { power, total } of profiles) {
    const threshold = 10 ** (opt.threshold / 10);
    for (let j = 0; j < values.length; j++) {
      const a = Math.max(0, j - radius),
        b = Math.min(values.length, j + radius);
      const samples = Math.min(n, b * step) - a * step;
      const sum = power[b] - power[a];
      if (sum <= threshold * samples) continue;
      // A single click can be much louder than an ess. Require some
      // neighboring energy on either side, leaving room for attacks.
      const left = j - guard,
        right = j + guard;
      const before = left >= 3 ? (power[left] - power[left - 3]) / (3 * step) : 0;
      const after =
        right + 3 <= values.length
          ? (power[right + 3] - power[right]) / (Math.min(n, (right + 3) * step) - right * step)
          : 0;
      const meanSquare =
        values.length >= 2 * (guard + 3) ? Math.min(sum / samples, 2.4 * Math.max(before, after)) : sum / samples;
      if (meanSquare <= threshold) continue;
      const excess = 10 * Math.log10(meanSquare / threshold);
      const l = Math.max(0, j - 3),
        r = Math.min(values.length, j + 3);
      const prominence = Math.min(
        1,
        Math.max(0, ((power[r] - power[l]) / (total[r] - total[l] + 1e-20) - 0.075) / 0.17),
      );
      values[j] = Math.max(values[j], Math.min(opt.reduction, excess) * prominence);
    }
  }
  // Follow the linked *target* in dB. A short burst can release only the
  // amount it reached. Smoothing an already extended release instead would
  // let reduction keep rising into the vowel that follows the sibilant.
  // Zero keeps the original instantaneous response and short look-ahead.
  const attack = opt.attack > 0 ? Math.exp((-1000 * step) / (rate * opt.attack)) : 0;
  let prior = 0;
  for (let i = 0; i < values.length; i++) {
    const target = values[i];
    values[i] = target > prior ? target + (prior - target) * attack : Math.max(target, prior * release);
    prior = values[i];
  }
  for (let i = values.length - 2; i >= 0; i--) values[i] = Math.max(values[i], values[i + 1] * 0.6);
  const { read, samples, offsets } = blockSamples(profiles, planes, rate, opt.frequency, step);
  let until = profiles.every((profile) => profile.band.length) ? n : 0;
  const trace = peakTrace(planes, rate);
  trace.scale = opt.reduction;
  let next = values.length ? 1 - db(-values[0]) : 0;
  for (let j = 0; j < values.length; j++) {
    const g = next;
    next = 1 - db(-(values[j + 1] ?? values[j]));
    if (!g && !next) continue;
    const d = (next - g) / step,
      start = j * step,
      end = Math.min(n, start + step);
    if (start >= until) until = read(start);
    mark?.(start, end);
    for (let c = 0; c < planes.length; c++) {
      let removed = 0;
      const band = samples[c],
        offset = offsets[c],
        x = planes[c];
      for (let i = start; i < end; i++) {
        const change = band[i - offset] * (g + (i - start) * d);
        x[i] -= change;
        removed = Math.max(removed, Math.abs(change));
      }
      // Detection is stereo-linked. Do not paint the release onto silence.
      if (removed > 1e-6) (c === 0 ? trace.values : trace.right)[j] = Math.max(values[j], values[j + 1] ?? 0);
    }
  }
  return trace;
}

function fadeCurve(t: number, curve: Fade['curve'], warp: number) {
  if (curve === 'linear') return t;
  if (warp !== 1) t = t / (t + (1 - t) * warp);
  if (curve === 'smooth') return t * t * (3 - 2 * t);
  if (curve === 'power') return Math.sin((t * Math.PI) / 2);
  return t * t;
}

export function fadeGain(t: number, curve: Fade['curve'], bend = 0) {
  return fadeCurve(t, curve, 2 ** (-bend / 40));
}

export function fade(planes: Float32Array[], spans: SampleSpan[], opt: Fade) {
  // Precompute the bend once. Render in the same direction as the curve
  // so fade-out is exactly the time reversal of the matching fade-in.
  const warp = 2 ** (-(opt.bend ?? 0) / 40);
  const reverse = opt.direction === 'out';
  for (const { start, end } of spans) {
    const length = end - start,
      duration = Math.max(1, length - 1);
    for (let i = 0; i < length; i++) {
      const gain = fadeCurve(i / duration, opt.curve, warp);
      const j = reverse ? end - 1 - i : start + i;
      for (let c = 0; c < planes.length; c++) planes[c][j] *= gain;
    }
  }
}

// Width scales the side channel. Pan moves both virtual speakers toward
// the chosen side using equal-power laws, including a centered mono input.
export function image(planes: Float32Array[], rate: number, opt: Image, progress?: (n: number) => void) {
  const mono = planes.length === 1;
  const [l, r] = mono ? [planes[0], new Float32Array(planes[0].length)] : planes;
  const pan = opt.pan / 90;
  if (mono) {
    const angle = ((pan + 1) * Math.PI) / 4;
    const gl = pan === 1 ? 0 : Math.cos(angle),
      gr = Math.sin(angle);
    for (let i = 0; i < l.length; i++) {
      r[i] = l[i] * gr;
      l[i] *= gl;
    }
  } else if (pan) {
    // Equal-power crossfeed on the speaker moving toward the other.
    // Exact zero at the extremes also keeps silent channels silent.
    const from = pan > 0 ? l : r,
      to = pan > 0 ? r : l;
    const angle = (Math.abs(pan) * Math.PI) / 2;
    const keep = Math.abs(pan) === 1 ? 0 : Math.cos(angle),
      send = Math.sin(angle);
    for (let i = 0; i < from.length; i++) {
      to[i] += from[i] * send;
      from[i] *= keep;
    }
  }
  // Both controls refer to the same post-pan Side signal. Identical
  // band settings must give the same result as one broadband control.
  if (opt.advanced) applyWidths(l, r, rate, opt.bands, progress);
  else if (!mono && opt.width !== 100) applyWidths(l, r, rate, [{ hz: 0, initialHz: 0, width: opt.width }], progress);
  return [l, r];
}

// Map closed intervals to zero output time. Retain the gate's release,
// lookahead and attack ramps on the two sides of every splice.
export function trimGate(planes: Float32Array[], rate: number, trace: GateTrace, gate: NoiseGate) {
  const length = planes[0].length;
  const map: Point[] = [{ x: 0, y: 0 }];
  let head = 0,
    written = 0;
  const keep = (until: number) => {
    if (until <= head) return;
    for (const x of planes) x.copyWithin(written, head, until);
    written += until - head;
    map.push({ x: until / rate, y: written / rate });
  };
  // The rendered fades, the preview overlay and the time map all use
  // exactly the same cuts, even when they fall inside a detector bin.
  if (gate.trim)
    for (const { start, end } of trace.cuts) {
      keep(start);
      head = end;
      map.push({ x: end / rate, y: written / rate });
    }
  keep(length);
  if (!written) throw Error('The entire recording falls below the threshold. Lower it to keep audio.');
  return {
    planes: planes.map((x) => x.subarray(0, written)),
    map: written === length ? undefined : map,
    note: ((length - written) / rate).toFixed(2) + ' s trimmed',
  };
}
