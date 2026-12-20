import { PeakProjection, spectralMargin } from './peakProjection';
import { WINDOW_SIZE, type Kernel } from '../dsp/kernel';
import type { Mark } from './changes';
import { GapPredictor } from './inpaint';
import type { Trace } from './dynamics';

export type DeClip = { kind: 'declip'; threshold: number; strength: number; maxMs: number };
export function peakTrace(planes: Float32Array[], rate: number): Trace {
  if (planes.some((x) => x.length !== planes[0].length))
    throw Error('Peak analysis needs channels of the same length.');
  const step = Math.max(1, Math.round(rate / 1000));
  const values = new Float32Array(Math.ceil(planes[0].length / step));
  return { step, values, right: planes[1] && new Float32Array(values.length), scale: 6 };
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
  if (cos <= 0 || yy - xy * cos > xx * 2e-9) return 0;

  // For bass, 1 - cos(w) can be smaller than one quantization step.
  // Refit cos(lag*w) over a wider baseline, keeping lag*w small enough
  // that the nearest intact half-cycle normally supplies both neighbours.
  let omega = cos < 1 ? Math.acos(cos) : 0;
  const span = end - start + 1;
  const lag = Math.floor(Math.min(128, span / 3, 0.3 / omega));
  if (lag >= 3) {
    let sum = 0,
      energy = 0,
      count = 0;
    for (let side = 0; side < 2; side++) {
      const direction = side ? 1 : -1;
      const first = side ? end : start - 1;
      for (let j = 0; j < 2 * lag; j += Math.max(1, lag >> 3)) {
        const at = first + direction * j;
        const far = at + direction * 2 * lag;
        if (far < 0 || far >= x.length) break;
        const l = x[at],
          v = x[at + direction * lag],
          r = x[far];
        if (Math.max(Math.abs(l), Math.abs(v), Math.abs(r)) >= peak * 0.999999) continue;
        sum += (v * (l + r)) / 2;
        energy += v * v;
        count++;
      }
    }
    if (count >= 4 && energy > peak * peak * 0.08 && sum < energy && sum > 0) omega = Math.acos(sum / energy) / lag;
  }

  // A few samples of a complex bass note can look perfectly sinusoidal
  // yet extrapolate to a much taller peak. Require the interpolant through
  // both endpoints to predict the observed flanks before trusting it.
  const angle = omega * span;
  if (!omega || angle >= 2.9) return 0;
  const a = x[start - 1],
    b = x[end],
    c = Math.cos(angle),
    d = Math.sin(angle);
  const before = (b - a * c) / d,
    after = (a - b * c) / d;
  const tolerance = 0.001 * peak;
  for (let j = 1; j <= Math.max(32, 4 * lag); j *= 2) {
    const l = start - 1 - j,
      r = end + j;
    if (l < 0 || r >= x.length || Math.max(Math.abs(x[l]), Math.abs(x[r])) >= peak * 0.999999) break;
    const cosJ = Math.cos(j * omega),
      sinJ = Math.sin(j * omega);
    if (Math.max(Math.abs(x[l] - a * cosJ + before * sinJ), Math.abs(x[r] - b * cosJ + after * sinJ)) > tolerance)
      return 0;
  }
  return omega;
}

// If the other microphone is an exceptionally close, quieter copy,
// an observed peak is a better constraint than extrapolation. Do not
// import unrelated stereo content or learn from already repaired samples.
function partnerGain(x: Float32Array, other: Float32Array, start: number, end: number, threshold: number) {
  const from = Math.max(0, start - 192),
    to = Math.min(x.length, end + 192);
  if (from > start - 6 || to < end + 6) return 0;
  for (let i = start - 1; i <= end; i++) {
    const b = other[i];
    if (Math.abs(b) >= threshold || b === other[i - 1]) return 0;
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
      b = other[i];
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
    if ((i === 1 || Math.abs(x[l]) < threshold) && Math.abs(x[l] - gain * other[l]) > 0.003 * threshold) return 0;
    if ((i === 1 || Math.abs(x[r]) < threshold) && Math.abs(x[r] - gain * other[r]) > 0.003 * threshold) return 0;
  }
  const sign = Math.sign(x[start]);
  for (let i = start; i < end; i++) {
    const estimate = sign * gain * other[i];
    if (estimate < sign * x[i] - 0.003 * threshold || estimate > 2.25 * sign * x[i]) return 0;
  }
  return gain;
}

// A block's predictions depend on every eligible plateau in its context,
// plus the coherent stereo guides. Two settings that produce exactly the
// same inputs can reuse the fitted waveform at any restoration strength.
export type PeakPlan = {
  channel: number;
  base: number;
  left: number;
  length: number;
  starts: ArrayLike<number>;
  guides: ArrayLike<number>;
};
export type PeakMemo = {
  survey: ReturnType<typeof scanPeaks>[];
  lookup(plan: PeakPlan): Float32Array | undefined;
  store(plan: PeakPlan, proposed: Float32Array): void;
};

// For a new fit the samples have the full context. A cached fit packs
// only the estimated samples in the owned part of the block.
export function applyPeaks(
  planes: Float32Array[],
  trace: Trace,
  strength: number,
  plan: PeakPlan,
  fit: Float32Array,
  packed: boolean,
  mark?: Mark,
) {
  const { channel, base, left, length, starts } = plan;
  const samples = planes[channel],
    values = channel === 0 ? trace.values : trace.right;
  let count = 0,
    ptr = 0;
  for (let k = 0; k < starts.length; k += 2) {
    const start = starts[k],
      end = Math.min(starts[k + 1], left + length);
    let fixed = false;
    for (let i = Math.max(start, left); i < end; i++) {
      const index = base + i - left;
      const original = samples[index];
      const full = fit[packed ? ptr++ : i] - original;
      if (Math.abs(full) < Math.abs(original) * 1e-6) continue;
      samples[index] = original + (full * strength) / 100;
      mark?.(index);
      const bin = Math.floor(index / trace.step);
      values[bin] = Math.max(values[bin], 20 * Math.log10(samples[index] / original));
      fixed = true;
    }
    if (fixed && start >= left) count++;
  }
  return count;
}

// Retain possible plateau starts while finding the two extrema. A single
// clipped sample must be a repeated extreme. A longer plateau must have
// a neighbour within the dither tolerance. The index is a superset and
// never makes a repair decision. Dense inputs fall back to a linear scan.
export function scanPeaks(samples: Float32Array, capacity = 0, kernel?: Kernel) {
  let indices = capacity ? new Uint32Array(Math.min(capacity, samples.length)) : undefined;
  let n = 0;
  let top = 0,
    bottom = 0,
    positive = 0,
    negative = 0;
  if (kernel?.peakSurvey) {
    const { input, output, peakSurvey } = kernel;
    // Keep a real neighbour at each seam, plus room for the last
    // four-lane read. Extrema of a chunk can admit extra starts but
    // can never hide a global extreme. Counts use only the global pair.
    const block = input.length - 8;
    for (let i = 0; i < samples.length; i += block) {
      const end = Math.min(i + block, samples.length);
      input[0] = i ? samples[i - 1] : NaN;
      input.set(samples.subarray(i, end), 1);
      input[end - i + 1] = end < samples.length ? samples[end] : NaN;
      const count = peakSurvey(end - i, indices ? Math.max(1, indices.length - n) : 0);
      if (output[0] > top) {
        top = output[0];
        positive = 0;
      }
      if (output[1] < bottom) {
        bottom = output[1];
        negative = 0;
      }
      if (output[0] === top) positive += output[2];
      if (output[1] === bottom) negative += output[3];
      if (!indices) continue;
      if (n + count > indices.length) indices = undefined;
      else for (let j = 0; j < count; j++) indices[n++] = i + output[j + 4];
    }
    return { top, bottom, positive, negative, positions: indices?.slice(0, n) };
  }
  let previous = NaN;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (v >= top) {
      if (v > top) {
        top = v;
        positive = 0;
      } else if (v === previous) positive++;
    }
    if (v <= bottom) {
      if (v < bottom) {
        bottom = v;
        negative = 0;
      } else if (v === previous) negative++;
    }
    previous = v;
  }
  if (indices) {
    for (let i = 1; i < samples.length - 1; i++) {
      const v = samples[i],
        delta = Math.abs(samples[i + 1] - v),
        amp = Math.abs(v);
      if (delta > 3.25 / 32768 + amp * 1e-7 || delta > amp * 0.001) {
        if (v !== top && v !== bottom) continue;
      }
      if (v > 0 ? v > samples[i - 1] : v < 0 && v < samples[i - 1]) {
        if (n === indices.length) {
          indices = undefined;
          break;
        }
        indices[n++] = i;
      }
    }
  }

  return { top, bottom, positive, negative, positions: indices?.slice(0, n) };
}

// The threshold selects eligible peaks, not the width to reconstruct.
function findPeaks(
  x: Float32Array,
  info: ReturnType<typeof scanPeaks>,
  origin: number,
  threshold: number,
  limit: number,
  left: number,
  length: number,
  starts: number[],
) {
  let skipped = 0;
  const { top, bottom, positive, negative, positions } = info;
  let index = 0;
  if (positions) {
    let hi = positions.length;
    while (index < hi) {
      const mid = (index + hi) >>> 1;
      if (positions[mid] < origin + 2) index = mid + 1;
      else hi = mid;
    }
  }
  for (let j = 2; j < x.length - 2; ) {
    if (positions) {
      while (index < positions.length && positions[index] < origin + j) index++;
      if (index >= positions.length || positions[index] >= origin + x.length - 2) break;
      j = positions[index++] - origin;
    }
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
    if (Math.max(rise, fall) * (width + 1) < 0.0006 * peak) continue;
    starts.push(start, j);
  }

  return skipped;
}

function shoulders(x: Float32Array, y: Float32Array, starts: number[]) {
  y.set(x);
  for (let k = 0; k < starts.length; k += 2) {
    const start = starts[k],
      j = starts[k + 1],
      width = j - start;
    const sign = Math.sign(x[start]),
      peak = Math.abs(x[start]);
    const l = sign * x[start - 1],
      r = sign * x[j];
    const rise = Math.max(0, l - sign * x[start - 2]),
      fall = Math.max(0, r - sign * x[j + 1]);
    const span = width + 1;
    // The cubic establishes a conservative prior for the AR model.
    // Dispersive or noisy contexts can otherwise predict silence inside
    // a loud, clipped interval.
    for (let i = start; i < j; i++) {
      const t = (i - start + 1) / span,
        u = 1 - t;
      const h = (1 + 2 * t) * u * u * l + (1 + 2 * u) * t * t * r + t * u * span * (rise * u + fall * t);
      y[i] = sign * Math.max(peak, Math.min(h, 2 * peak));
    }
  }
}
export function declip(
  planes: Float32Array[],
  rate: number,
  opt: DeClip,
  progress?: (n: number) => void,
  mark?: Mark,
  kernel?: Kernel,
  memo?: PeakMemo,
) {
  const threshold = 10 ** (opt.threshold / 20),
    limit = Math.max(2, Math.round((rate * opt.maxMs) / 1000));
  const trace = peakTrace(planes, rate);
  if (!opt.strength) return { trace, note: '0 peaks restored' };
  const info = memo?.survey ?? planes.map((x) => scanPeaks(x, 0, kernel));
  if (info.every(({ top, bottom }) => Math.max(top, -bottom) < threshold)) return { trace, note: '0 peaks restored' };

  // Keep the STFT grid, overlap and predictor context continuous when
  // a plateau straddles a boundary, including the second pass over a
  // nearby repair. Keep the same grid throughout the 0.1–20 ms control.
  const margin = 2 * Math.max(limit, Math.ceil(rate * 0.02)) + 512 + spectralMargin;
  const pad = Math.ceil(margin / WINDOW_SIZE) * WINDOW_SIZE;
  const block = Math.max(65536, pad),
    totalLength = planes[0].length;
  const capacity = Math.min(totalLength, block + 2 * pad);
  const raw = planes.map(() => new Float32Array(capacity));
  const starts: number[] = [],
    guides: number[] = [],
    damaged: number[] = [];
  let count = 0,
    skipped = 0,
    previousLeft = 0;
  let predictor: GapPredictor, short: GapPredictor, prior: Float32Array, proposal: Float32Array, refine: PeakProjection;
  for (let base = 0; base < totalLength; base += block) {
    const left = Math.min(base, pad),
      length = Math.min(block, totalLength - base);
    const total = left + Math.min(block + pad, totalLength - base);
    // Snapshot both channels before writing either one. In particular,
    // an earlier correction must not affect the other channel's guide.
    const windows = raw.map((tmp, c) => {
      if (base) tmp.copyWithin(0, previousLeft + block - left, previousLeft + block);
      tmp.set(planes[c].subarray(base, base + total - left), left);
      return tmp.subarray(0, total);
    });
    previousLeft = left;
    for (let channel = 0; channel < planes.length; channel++) {
      progress?.((base + (channel * length) / planes.length) / totalLength);
      const bounds = info[channel];
      if (Math.max(bounds.top, -bounds.bottom) < threshold) continue;
      const x = windows[channel],
        partner = planes.length === 2 ? windows[1 - channel] : null;
      starts.length = 0;
      skipped += findPeaks(x, bounds, base - left, threshold, limit, left, length, starts);
      if (!starts.length) continue;
      guides.length = 0;
      if (partner)
        for (let k = 0; k < starts.length; k += 2) {
          const start = starts[k],
            end = starts[k + 1];
          guides.push(
            end <= left - spectralMargin || start >= left + length + spectralMargin
              ? 0
              : partnerGain(x, partner, start, end, threshold),
          );
        }
      const plan = { channel, base, left, length, starts, guides };
      const saved = memo?.lookup(plan);
      if (saved) {
        count += applyPeaks(planes, trace, opt.strength, plan, saved, true, mark);
        continue;
      }
      predictor ??= new GapPredictor(rate, Math.min(limit, 256), { penalty: 'slope' });
      short ??= new GapPredictor(rate, 6, { order: 12, penalty: 'slope' });
      prior ??= new Float32Array(capacity);
      proposal ??= new Float32Array(capacity);
      damaged.length = 0;
      const z = proposal.subarray(0, total),
        y = prior.subarray(0, total);
      shoulders(x, y, starts);
      z.set(x);
      // Full, same-order contexts can be fitted together. Pair only
      // neighbours. A partner or sinusoidal fit still takes precedence
      // when we reach the second peak. Nothing has been written to y.
      const pair = kernel && total <= kernel.input.length ? kernel.peakPair : undefined;
      let pairedAt = -1,
        copied = false;
      for (let k = 0; k < starts.length; k += 2) {
        const start = starts[k],
          end = starts[k + 1],
          width = end - start;
        if (end <= left - spectralMargin || start >= left + length + spectralMargin) continue;
        const sign = Math.sign(x[start]),
          peak = Math.abs(x[start]);
        const gain = guides[k / 2];
        if (gain && partner) {
          for (let i = start; i < end; i++) z[i] = sign * Math.max(sign * x[i], sign * gain * partner[i]);
          continue;
        }
        const omega = harmonic(x, start, end, peak);
        const model = width <= 6 ? short : predictor;
        let polynomial: Float64Array | undefined;
        if (!omega && pair && kernel) {
          if (k === pairedAt) polynomial = pair.second;
          else if (k + 3 < starts.length && width <= 256) {
            const a = starts[k + 2],
              b = starts[k + 3],
              side = model.context;
            if (b - a <= 256 && b - a <= 6 === width <= 6 && start >= side && b + side <= total) {
              if (!copied) kernel.input.set(y);
              copied = true;
              if (pair.fit(model.order, start, end, a, b)) {
                polynomial = pair.first;
                pairedAt = k + 2;
              }
            }
          }
        }
        const fitted = omega ? null : model.predict(y, start, end, 0, total, polynomial);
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

      if (damaged.length) {
        refine ??= new PeakProjection(capacity, kernel);
        refine.refine(x, z, damaged, y);
      }
      memo?.store(plan, z);
      count += applyPeaks(planes, trace, opt.strength, plan, z, false, mark);
    }
  }
  return { trace, note: count + ' peaks restored' + (skipped ? ' · ' + skipped + ' left unchanged' : '') };
}
