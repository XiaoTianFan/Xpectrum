import { applyWidths, type WidthBand } from './stereoWidth';
import type { SampleSpan } from '../dsp/audition';
import type { Point } from './warp';
import type { NoiseGate, GateTrace } from './gate';

export type DeEss = { kind: 'deess'; frequency: number; threshold: number; reduction: number; release: number };
export type DeClip = { kind: 'declip'; threshold: number; strength: number; maxMs: number };
export type Fade = { kind: 'fade'; direction: 'in' | 'out'; bend?: number; curve: 'linear' | 'power' | 'smooth' | 'slow' };
export type Image = {
  kind: 'image';
  left: number;
  right: number;
  invertLeft: boolean;
  invertRight: boolean;
  pan: number;
  width: number;
  advanced: boolean;
  bands: WidthBand[];
};
// Linked effects share one trace. Peak edits track each channel separately.
export type Trace = { values: Float32Array; right?: Float32Array; step: number; scale: number };
export function peakTrace(planes: Float32Array[], rate: number): Trace {
  const step = Math.max(1, Math.round(rate / 1000));
  const values = new Float32Array(Math.ceil(planes[0].length / step));
  return { step, values, right: planes[1] && new Float32Array(values.length), scale: 6 };
}
const db = (value: number) => 10 ** (value / 20);

// Forward and reverse bandpasses form a zero-phase sibilance band. Subtract
// only its attenuated part so the rest of the signal stays time aligned.
function focus(x: Float32Array, rate: number, hz: number) {
  const w = (Math.PI * 2 * Math.min(hz, rate * 0.45)) / rate;
  const alpha = Math.sin(w) / 1.6;
  const b = alpha / (1 + alpha),
    a1 = (-2 * Math.cos(w)) / (1 + alpha),
    a2 = (1 - alpha) / (1 + alpha);
  const y = x.slice();
  for (const direction of [1, -1]) {
    let z1 = 0,
      z2 = 0;
    for (let i = direction === 1 ? 0 : x.length - 1; i >= 0 && i < x.length; i += direction) {
      const input = y[i],
        v = b * input + z1;
      z1 = z2 - a1 * v;
      z2 = -b * input - a2 * v;
      y[i] = v;
    }
  }
  return y;
}

export function deess(planes: Float32Array[], rate: number, opt: DeEss): Trace {
  const n = planes[0].length,
    step = Math.max(1, Math.round(rate / 1000));
  const values = new Float32Array(Math.ceil(n / step));
  const bands = planes.map((x) => focus(x, rate, opt.frequency));
  const release = Math.exp((-1000 * step) / (opt.release * rate));
  let env = 0;
  for (let j = 0; j < values.length; j++) {
    const start = j * step,
      end = Math.min(n, start + step);
    let reduction = 0;
    for (let c = 0; c < planes.length; c++) {
      let power = 0,
        total = 0;
      for (let i = start; i < end; i++) {
        power += bands[c][i] ** 2;
        total += planes[c][i] ** 2;
      }
      const excess = 10 * Math.log10(power / (end - start) + 1e-20) - opt.threshold;
      // Reject ordinary treble leakage in bass-heavy and voiced passages.
      const prominence = Math.min(1, Math.max(0, (power / (total + 1e-20) - 0.02) * 8));
      reduction = Math.max(reduction, Math.min(opt.reduction, excess * 0.85) * prominence);
    }
    env = Math.max(env * release, reduction);
    values[j] = env;
  }
  for (let i = values.length - 2; i >= 0; i--) values[i] = Math.max(values[i], values[i + 1] * 0.6);
  const trace = peakTrace(planes, rate);
  trace.scale = opt.reduction;
  for (let j = 0; j < values.length; j++) {
    const g = 1 - db(-values[j]),
      d = (1 - db(-(values[j + 1] ?? values[j])) - g) / step;
    if (!g && !d) continue;
    for (let c = 0; c < planes.length; c++) {
      let removed = 0;
      for (let i = 0; i < step && j * step + i < n; i++) {
        const change = bands[c][j * step + i] * (g + i * d);
        planes[c][j * step + i] -= change;
        removed = Math.max(removed, Math.abs(change));
      }
      // Detection is stereo-linked. Do not paint the release onto silence.
      if (removed > 1e-6) (c === 0 ? trace.values : trace.right)[j] = values[j];
    }
  }
  return trace;
}

// Restore short same-polarity plateaus from both shoulders. Fit a cubic
// through the intact boundary samples with their incoming/outgoing slopes.
// Reject unbounded estimates on long plateaus or isolated transients.
export function declip(planes: Float32Array[], rate: number, opt: DeClip) {
  const threshold = db(opt.threshold),
    limit = Math.max(2, Math.round((rate * opt.maxMs) / 1000));
  const trace = peakTrace(planes, rate);
  let count = 0,
    skipped = 0;
  for (const [channel, x] of planes.entries()) {
    const values = channel === 0 ? trace.values : trace.right;
    for (let j = 0; j < x.length; ) {
      if (Math.abs(x[j]) < threshold) {
        j++;
        continue;
      }
      const sign = Math.sign(x[j]),
        start = j;
      while (j < x.length && x[j] * sign >= threshold) j++;
      const width = j - start;
      if (width < 2) continue;
      if (width > limit || start < 2 || j + 1 >= x.length) {
        skipped++;
        continue;
      }
      // A high, rounded maximum (including a healthy floating-point over)
      // is not evidence of lost samples. Look for consecutive flat samples near the top.
      let peak = 0,
        flat = 0,
        run = 0;
      for (let i = start; i < j; i++) {
        peak = Math.max(peak, Math.abs(x[i]));
        run = i > start && Math.abs(x[i] - x[i - 1]) < 0.0002 ? run + 1 : 0;
        if (run >= 2 || (run === 1 && Math.abs(Math.abs(x[i]) - 1) < 0.00005)) flat = Math.max(flat, Math.abs(x[i]));
      }
      if (flat < peak - 0.0004) continue;
      const l = sign * x[start - 1],
        r = sign * x[j];
      const rise = Math.max(0, l - sign * x[start - 2]),
        fall = Math.max(0, r - sign * x[j + 1]);
      if (!rise || !fall) {
        skipped++;
        continue;
      }
      let fixed = false;
      for (let i = start; i < j; i++) {
        const t = (i - start + 1) / (width + 1),
          u = 1 - t;
        const fit = (1 + 2 * t) * u * u * l + (1 + 2 * u) * t * t * r + t * u * (width + 1) * (rise * u + fall * t);
        const delta = (Math.max(0, Math.min(fit, threshold * 2) - sign * x[i]) * opt.strength) / 100;
        if (delta) {
          const original = x[i];
          x[i] += sign * delta;
          if (x[i] === original) continue;
          const bin = Math.floor(i / trace.step);
          values[bin] = Math.max(values[bin], 20 * Math.log10(x[i] / original));
          fixed = true;
        }
      }
      if (fixed) count++;
    }
  }
  return {
    trace,
    note: count + ' peaks restored' + (skipped ? ' · ' + skipped + ' left unchanged' : ''),
  };
}

export function fadeGain(t: number, curve: Fade['curve'], bend = 0) {
  // Warp progress monotonically, keeping both endpoints and the original
  // shape at zero. Linear stays invariant with any previous bend setting.
  if (curve !== 'linear' && bend) t = t / (t + (1-t) * 2 ** (-bend/40));
  if (curve === 'smooth') return t * t * (3 - 2*t);
  if (curve === 'power') return Math.sin((t * Math.PI) / 2);
  if (curve === 'slow') return t*t;
  return t;
}

export function fade(planes: Float32Array[], spans: SampleSpan[], opt: Fade) {
  for (const { start, end } of spans) {
    for (let i = start; i < end; i++) {
      const t = (opt.direction === 'in' ? i - start : end - 1 - i) / Math.max(1, end - start - 1);
      const gain = fadeGain(t, opt.curve,opt.bend);
      for (const x of planes) x[i] *= gain;
    }
  }
}

// Width scales the side channel. Pan moves both virtual speakers toward
// the chosen side using equal-power laws, including a centered mono input.
export function image(planes: Float32Array[], rate: number, opt: Image, progress?: (n: number) => void) {
  const mono = planes.length === 1;
  const [l, r] = mono ? [planes[0], new Float32Array(planes[0].length)] : planes;
  // Correct polarity before summing channels for width, panning or mono bass.
  const gl = db(opt.left) * (opt.invertLeft ? -1 : 1),
    gr = db(opt.right) * (opt.invertRight ? -1 : 1),
    width = opt.advanced ? 100 : opt.width,
    side = width / 200,
    pan = opt.pan / 90;
  if (mono) {
    const angle = ((pan + 1) * Math.PI) / 4;
    for (let i = 0; i < l.length; i++) {
      r[i] = l[i] * Math.sin(angle) * gr;
      l[i] *= Math.cos(angle) * gl;
    }
  } else if (width === 100 && pan === 0) {
    // Preserve every sample exactly for a polarity-only edit.
    if (gl !== 1) for (let i = 0; i < l.length; i++) l[i] *= gl;
    if (gr !== 1) for (let i = 0; i < r.length; i++) r[i] *= gr;
  } else {
    const a = (Math.max(0, pan) * Math.PI) / 2,
      b = (Math.min(0, pan) * Math.PI) / 2;
    const ll = Math.cos(a),
      lr = Math.sin(a),
      rl = -Math.sin(b),
      rr = Math.cos(b);
    for (let i = 0; i < l.length; i++) {
      const left = l[i] * gl,
        right = r[i] * gr,
        m = (left + right) * 0.5,
        s = (left - right) * side;
      l[i] = (m + s) * ll + (m - s) * rl;
      r[i] = (m + s) * lr + (m - s) * rr;
    }
  }
  if (opt.advanced) applyWidths(l, r, rate, opt.bands, progress);
  return [l, r];
}

// Map closed intervals to zero output time. Retain the gate's release,
// lookahead and attack ramps on the two sides of every splice.
export function trimGate(planes: Float32Array[], rate: number, trace: GateTrace, gate: NoiseGate) {
  const { step, gain } = trace,
    length = planes[0].length;
  const map: Point[] = [{ x: 0, y: 0 }];
  let head = 0,
    written = 0;
  const keep = (until: number) => {
    if (until <= head) return;
    for (const x of planes) x.copyWithin(written, head, until);
    written += until - head;
    map.push({ x: until / rate, y: written / rate });
  };
  for (let j = 0; j < gain.length; ) {
    if (gain[j] > 0) {
      j++;
      continue;
    }
    const start = j;
    while (j < gain.length && !gain[j]) j++;
    const end = Math.min(length, (j - (j < gain.length && gate.attack ? 1 : 0)) * step);
    if (end - start * step < Math.max(1, (rate * (gate.minGap ?? 80)) / 1000)) continue;
    keep(start * step);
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
