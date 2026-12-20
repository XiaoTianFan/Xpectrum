import { PeakProjection, spectralMargin } from './peakProjection';
import { WINDOW_SIZE, type Kernel } from '../dsp/kernel';
import type { Mark } from './changes';
import { GapPredictor } from './inpaint';
import { applyWidths, type WidthBand } from './stereoWidth';
import type { SampleSpan } from '../dsp/audition';
import type { Point } from './warp';
import type { NoiseGate, GateTrace } from './gate';

export type DeEss = { kind: 'deess'; frequency: number; threshold: number; reduction: number; release: number };
export type DeClip = { kind: 'declip'; threshold: number; strength: number; maxMs: number };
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
export function peakTrace(planes: Float32Array[], rate: number): Trace {
  const step = Math.max(1, Math.round(rate / 1000));
  const values = new Float32Array(Math.ceil(planes[0].length / step));
  return { step, values, right: planes[1] && new Float32Array(values.length), scale: 6 };
}
const db = (value: number) => 10 ** (value / 20);

// Map the poles of a third-order Butterworth prototype to a bandpass.
// Prewarp the lower edge and center separately to preserve the user's
// center frequency even near Nyquist. Both passes use the same three
// sections: unity at the center with zero phase and a flat passband.
function focus(x: Float32Array, rate: number, hz: number) {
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
  const y = new Float32Array(x.length);
  for (const direction of [1, -1]) {
    const first = direction > 0 ? 0 : x.length - 1,
      end = direction > 0 ? x.length : -1;
    const input = direction > 0 ? x : y;
    let p = -input[first] * a.b,
      q = p,
      u = 0,
      v = 0,
      s = 0,
      t = 0;
    for (let j = first; j !== end; j += direction) {
      // Stop recursive tails entering the subnormal range on silence.
      if (
        (j & 127) === 0 &&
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
  }
  return y;
}

export function deess(planes: Float32Array[], rate: number, opt: DeEss, mark?: Mark): Trace {
  const n = planes[0].length,
    step = Math.max(1, Math.round(rate / 1000));
  const values = new Float32Array(Math.ceil(n / step));
  const bands = planes.map((x) => focus(x, rate, opt.frequency));
  const release = Math.exp((-1000 * step) / (opt.release * rate));
  // Squared samples of high notes beat against Nyquist. Widen the
  // normal 2 ms window at low sample rates to average that ripple.
  const edge = rate / 2 - Math.min(opt.frequency, rate * 0.45);
  const radius = Math.max(1, Math.ceil(rate / (edge * step)));
  const guard = radius + 1;
  // Prefix energies serve RMS, 6 ms prominence and both
  // persistence checks without filtering the rest of the signal.
  const power = new Float64Array(values.length + 1),
    total = new Float64Array(values.length + 1);
  for (let c = 0; c < planes.length; c++) {
    const band = bands[c],
      x = planes[c];
    for (let j = 0; j < values.length; j++) {
      let bp = 0,
        tp = 0;
      for (let i = j * step, end = Math.min(n, i + step); i < end; i++) {
        bp += band[i] * band[i];
        tp += x[i] * x[i];
      }
      power[j + 1] = power[j] + bp;
      total[j + 1] = total[j] + tp;
    }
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
  for (let i = 1; i < values.length; i++) values[i] = Math.max(values[i], values[i - 1] * release);
  for (let i = values.length - 2; i >= 0; i--) values[i] = Math.max(values[i], values[i + 1] * 0.6);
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
    mark?.(start, end);
    for (let c = 0; c < planes.length; c++) {
      let removed = 0;
      const band = bands[c],
        x = planes[c];
      for (let i = start; i < end; i++) {
        const change = band[i] * (g + (i - start) * d);
        x[i] -= change;
        removed = Math.max(removed, Math.abs(change));
      }
      // Detection is stereo-linked. Do not paint the release onto silence.
      if (removed > 1e-6) (c === 0 ? trace.values : trace.right)[j] = Math.max(values[j], values[j + 1] ?? 0);
    }
  }
  return trace;
}

// A very coherent local sinusoid obeys (x[n-1]+x[n+1])/2 = cos(w)*x[n].
// Fit only intact triples and require the residual to be close to the
// quantization floor. This also covers notes with several nearby clips.
function harmonic(x: Float32Array, start: number, end: number, peak: number) {
  let xx = 0,
    xy = 0,
    yy = 0,
    good = 0;
  const left = Math.max(1, start - 40),
    right = Math.min(x.length - 1, end + 40);
  for (let i = left; i < right; i++) {
    if (i >= start - 1 && i <= end) continue;
    const v = x[i],
      l = x[i - 1],
      r = x[i + 1];
    if (Math.max(Math.abs(v), Math.abs(l), Math.abs(r)) >= peak * 0.999999) continue;
    const u = (l + r) * 0.5;
    xx += v * v;
    xy += v * u;
    yy += u * u;
    good++;
    // The least-squares residual can only grow on more observations.
    // At most 80 intact triples can contribute and |v| is below peak.
    if (good === 8 && yy * xx - xy * xy > 2.01e-9 * 80 * peak * peak * xx) return 0;
  }
  if (good < 6 || xx < peak * peak * 0.02) return 0;
  const cos = xy / xx;
  if (cos >= 1 || cos <= 0 || yy - xy * cos > xx * 2e-9) return 0;
  const omega = Math.acos(cos);
  return omega * (end - start + 1) < 2.9 ? omega : 0;
}

// If the other microphone is an exceptionally close, quieter copy,
// an observed peak is a better constraint than extrapolation. Do not
// import unrelated stereo content or learn from already repaired samples.
function partnerGain(
  x: Float32Array,
  other: Float32Array,
  delta: number,
  start: number,
  end: number,
  threshold: number,
) {
  const from = Math.max(0, start - 192),
    to = Math.min(x.length, end + 192);
  if (from > start - 6 || to < end + 6) return 0;
  for (let i = start - 1; i <= end; i++) {
    const b = other[i + delta];
    if (Math.abs(b) >= threshold || b === other[i + delta - 1]) return 0;
  }
  let xx = 0,
    yy = 0,
    xy = 0,
    n = 0,
    left = 0,
    right = 0;
  for (let i = from; i < to; i++) {
    if (i >= start && i < end) continue;
    const a = x[i],
      b = other[i + delta];
    if (Math.abs(a) >= threshold || Math.abs(b) >= threshold) continue;
    xx += a * a;
    yy += b * b;
    xy += a * b;
    n++;
    // Reject a mismatched pair as soon as the residual on just these
    // samples exceeds even the largest possible full-context allowance.
    // Every remaining intact sample contributes less than threshold².
    if (n === 12 && xx * yy - xy * xy > 1.001e-5 * (to - from - (end - start)) * threshold * threshold * yy) return 0;
    if (i < start) left++;
    else right++;
  }
  if (
    left < 8 ||
    right < 8 ||
    n < 48 ||
    xx < 0.1 * threshold * threshold ||
    yy < xx * 0.0001 ||
    xy * xy < 0.99999 * xx * yy
  )
    return 0;
  const gain = xy / yy;
  for (let i = 1; i <= 4; i++) {
    const l = start - i,
      r = end + i - 1;
    if ((i === 1 || Math.abs(x[l]) < threshold) && Math.abs(x[l] - gain * other[l + delta]) > 0.003 * threshold)
      return 0;
    if ((i === 1 || Math.abs(x[r]) < threshold) && Math.abs(x[r] - gain * other[r + delta]) > 0.003 * threshold)
      return 0;
  }
  const sign = Math.sign(x[start]);
  for (let i = start; i < end; i++) {
    const estimate = sign * gain * other[i + delta];
    if (estimate < sign * x[i] - 0.003 * threshold || estimate > 2.25 * sign * x[i]) return 0;
  }
  return gain;
}

// Find flat tops themselves. The threshold selects eligible peaks, not
// the width to reconstruct. Leave intact shoulders and floating overs alone.
export function declip(
  planes: Float32Array[],
  rate: number,
  opt: DeClip,
  progress?: (n: number) => void,
  mark?: Mark,
  kernel?: Kernel,
  save?: (channel: number, index: number, estimate: number) => void,
) {
  const threshold = db(opt.threshold),
    limit = Math.max(2, Math.round((rate * opt.maxMs) / 1000));
  const trace = peakTrace(planes, rate);
  let count = 0,
    skipped = 0;
  const predictor = new GapPredictor(rate, Math.min(limit, 256));
  const short = new GapPredictor(rate, 6, 12);
  // Keep the STFT grid and all predictor context continuous across
  // work blocks, including the second pass over an adjacent repair.
  const pad = Math.ceil((2 * limit + 300 + spectralMargin) / WINDOW_SIZE) * WINDOW_SIZE;
  const block = Math.max(65536, pad),
    capacity = Math.min(planes[0].length, block + 2 * pad);
  const raw = new Float32Array(capacity),
    prior = new Float32Array(capacity),
    proposal = new Float32Array(capacity);
  const refine = new PeakProjection(capacity, kernel);
  const damaged: number[] = [];
  for (const [channel, samples] of planes.entries()) {
    const values = channel === 0 ? trace.values : trace.right;
    let top = 0,
      bottom = 0,
      positive = 0,
      negative = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      if (v > top) {
        top = v;
        positive = 0;
      }
      if (v < bottom) {
        bottom = v;
        negative = 0;
      }
      if (v === top && samples[i - 1] === v) positive++;
      if (v === bottom && samples[i - 1] === v) negative++;
    }
    if (Math.max(top, -bottom) < threshold || !opt.strength) continue;
    const starts: number[] = [];
    // Retain a bounded, unmodified context. Predict every affected
    // interval from the same provisional fit regardless of traversal
    // order, including when a plateau straddles a block boundary.
    let previousLeft = 0;
    for (let base = 0; base < samples.length; base += block) {
      progress?.((channel + base / samples.length) / planes.length);
      const left = Math.min(base, pad),
        length = Math.min(block, samples.length - base);
      const total = left + Math.min(block + pad, samples.length - base);
      if (base) raw.copyWithin(0, previousLeft + block - left, previousLeft + block);
      previousLeft = left;
      raw.set(samples.subarray(base, base + total - left), left);
      const x = raw.subarray(0, total),
        y = prior.subarray(0, total);
      starts.length = 0;
      for (let j = 2; j < x.length - 2; ) {
        const start = j,
          value = x[j++],
          peak = Math.abs(value);
        if (peak < threshold) continue;
        const sign = Math.sign(value);
        if (sign * x[start - 1] >= peak) continue;
        while (j < x.length && Math.abs(x[j] - value) <= peak * 1e-7) j++;
        // Dithered files may have a few LSBs of jitter on a real plateau.
        // Require a clear edge on each side before accepting that wider band.
        if (j - start < 3 && positive < 3 && negative < 3 && peak - sign * x[start - 1] > 0.0002) {
          const tolerance = Math.min(peak * 0.001, 3.25 / 32768);
          let end = j;
          while (end < x.length && Math.abs(x[end] - value) <= tolerance) end++;
          if (end - start >= 3 && peak - sign * x[end] > 0.0002) j = end;
        }
        const width = j - start;
        if (j + 1 >= x.length || sign * x[j] >= peak) continue;
        const repeated = (value === top && positive >= 3) || (value === bottom && negative >= 3);
        if (width < 2 && !repeated) continue;
        if (width > limit) {
          if (start >= left && start < left + length) skipped++;
          continue;
        }
        const l = sign * x[start - 1],
          r = sign * x[j];
        const rise = Math.max(0, l - sign * x[start - 2]),
          fall = Math.max(0, r - sign * x[j + 1]);
        if (!rise && !fall) {
          if (start >= left && start < left + length) skipped++;
          continue;
        }
        const span = width + 1;
        if (Math.max(rise, fall) * span < 0.0006 * peak) continue;
        // The cubic establishes a conservative prior for the AR model.
        // Dispersive or noisy contexts can otherwise predict silence inside
        // a loud, clipped interval.
        if (!starts.length) y.set(x);
        for (let i = start; i < j; i++) {
          const t = (i - start + 1) / span,
            u = 1 - t;
          const h = (1 + 2 * t) * u * u * l + (1 + 2 * u) * t * t * r + t * u * span * (rise * u + fall * t);
          y[i] = sign * Math.max(peak, Math.min(h, 2 * peak));
        }
        starts.push(start, j);
      }
      if (!starts.length) continue;
      damaged.length = 0;
      const z = proposal.subarray(0, total);
      z.set(x);
      for (let k = 0; k < starts.length; k += 2) {
        const start = starts[k],
          end = starts[k + 1],
          width = end - start;
        if (end <= left - spectralMargin || start >= left + length + spectralMargin) continue;
        const sign = Math.sign(x[start]),
          peak = Math.abs(x[start]);
        const partner = planes.length === 2 ? planes[1 - channel] : null;
        const gain = partner ? partnerGain(x, partner, base - left, start, end, threshold) : 0;
        if (gain && partner) {
          for (let i = start; i < end; i++) z[i] = sign * Math.max(sign * x[i], sign * gain * partner[base - left + i]);
          continue;
        }
        const omega = harmonic(x, start, end, peak);
        const fitted = omega ? null : (width <= 6 ? short : predictor).predict(y, start, end);
        const scale = omega ? 1 / Math.sin(omega * (width + 1)) : 0;
        if (!omega) damaged.push(start, end);
        for (let i = start; i < end; i++) {
          const original = x[i];
          const guess = omega
            ? scale * (Math.sin((end - i) * omega) * x[start - 1] + Math.sin((i - start + 1) * omega) * x[end])
            : fitted
              ? sign * Math.max(sign * fitted[i - start], peak + 0.7 * (sign * y[i] - peak))
              : y[i];
          // Ease into a bounded shoulder on uncertain, severe damage rather
          // than introducing another flat top at the safety limit.
          const over = omega ? 0 : Math.max(0, (sign * guess) / peak - 1.75);
          const bounded = over ? peak * (1.75 + (0.5 * over) / (0.5 + over)) : sign * guess;
          z[i] = sign * Math.max(sign * original, Math.min(2.25 * peak, bounded));
        }
      }
      if (damaged.length) refine.refine(x, z, damaged, y);
      for (let k = 0; k < starts.length; k += 2) {
        const start = starts[k],
          end = starts[k + 1];
        if (end <= left || start >= left + length) continue;
        const peak = Math.abs(x[start]);
        let fixed = false;
        for (let i = Math.max(start, left); i < Math.min(end, left + length); i++) {
          const original = x[i];
          const index = base + i - left;
          const full = z[i] - original;
          if (Math.abs(full) < peak * 1e-6) continue;
          save?.(channel, index, z[i]);
          samples[index] = original + (full * opt.strength) / 100;
          mark?.(index);
          const bin = Math.floor(index / trace.step);
          values[bin] = Math.max(values[bin], 20 * Math.log10(samples[index] / original));
          fixed = true;
        }
        if (fixed && start >= left) count++;
      }
    }
  }
  return { trace, note: count + ' peaks restored' + (skipped ? ' · ' + skipped + ' left unchanged' : '') };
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
