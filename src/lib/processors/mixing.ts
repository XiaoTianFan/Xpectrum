import type { Measurements } from './measurements';
import type { AppState } from '../../store';

// Channel delay appends samples without stretching any existing time.
// The transport runs over the full preview while edits stay in source time.
export function extendedMix(state: AppState) {
  const m = state.monitor;
  return !state.alignmentPreview && m?.kind === 'rendered' && m.listen && m.effect.kind === 'mixing' && m.effect.delay
    ? m.buffer
    : null;
}

export function editorDuration(state: AppState) {
  return extendedMix(state)?.duration ?? state.audioHistory[state.currentHistoryIndex]?.duration ?? 0;
}

export function mixTimeScale(state: AppState) {
  const output = extendedMix(state);
  return output ? state.audioHistory[state.currentHistoryIndex].audioBuffer.length / output.length : 1;
}

export type Mixing = {
  kind: 'mixing';
  left: number;
  right: number;
  invertLeft: boolean;
  invertRight: boolean;
  match: 'off' | 'track' | 'adaptive';
  mid: number;
  side: number;
  delay: number; // Signed samples. Positive delays the right channel.
};

export const defaultMixing: Mixing = {
  kind: 'mixing',
  left: 0,
  right: 0,
  invertLeft: false,
  invertRight: false,
  match: 'off',
  mid: 0,
  side: 0,
  delay: 0,
};

const gain = (db: number) => 10 ** (db / 20);

// Measure both inputs before user trims. Lower the louder side without
// amplifying noise or silencing the surviving channel of a one-sided take.
function correction(l: number, r: number, frames: number) {
  if (Math.min(l, r) <= frames * 1e-10) return 0;
  return Math.max(-18, Math.min(18, 10 * Math.log10(r / l)));
}

// Robust local regression on short-term RMS ratios. A fixed imbalance
// becomes a constant, and a slow pan a line. Use the median slope and
// residual to limit the influence of isolated one-sided hits.
function trend(level: Float64Array, valid: Uint8Array, index: number, half: number, values: Float64Array) {
  const start = Math.max(0, index - half),
    stop = Math.min(valid.length, index + half);
  // Insertion sort the small (at most 40 element) active prefix in place.
  function median(n: number) {
    if (!n) return 0;
    for (let i = 1; i < n; i++) {
      const x = values[i];
      let j = i;
      while (j > 0 && values[j - 1] > x) {
        values[j] = values[j - 1];
        j--;
      }
      values[j] = x;
    }
    return 0.5 * (values[n >> 1] + values[(n - 1) >> 1]);
  }
  const offset = Math.max(1, half >> 1);
  let count = 0;
  for (let j = start; j < stop - offset; j++)
    if (valid[j] === 1 && valid[j + offset] === 1) values[count++] = (level[j + offset] - level[j]) / offset;
  const slope = Math.min(0.75, Math.max(-0.75, median(count)));
  count = 0;
  for (let j = start; j < stop; j++) if (valid[j] === 1) values[count++] = level[j] - slope * (j - index + 0.5);
  if (!count) return NaN;
  const estimate = median(count);
  for (let i = 0; i < count; i++) values[i] = Math.abs(values[i] - estimate);
  const mad = median(count);
  const scale = Math.max(0.5, mad * 3.5);
  // A consistent drift merits tighter tracking than uncorrelated
  // stereo noise. Estimate local scatter after removing a linear pan.
  let rough = 0,
    pairs = 0;
  for (let j = start + 1; j < stop - 1; j++)
    if (valid[j - 1] === 1 && valid[j] === 1 && valid[j + 1] === 1) {
      const delta = level[j - 1] + level[j + 1] - 2 * level[j];
      rough += Math.min(1, delta * delta);
      pairs++;
    }
  const noise = pairs > 2 ? rough / (pairs * 0.17 + rough) : 1;
  const focus = 0.018 * (1 - noise) ** 3;

  let s = 0,
    sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0;
  for (let j = start; j < stop; j++)
    if (valid[j] === 1) {
      const x = j - index + 0.5,
        y = level[j];
      const d = (y - estimate - x * slope) / scale;
      const w = 1 / ((1 + d * d * d * d) * (1 + focus * x * x) ** 2);
      s += w;
      sx += w * x;
      sy += w * y;
      sxx += w * x * x;
      sxy += w * x * y;
    }
  // Shrink the slope in nearly empty windows to keep short tails stable.
  const denom = s * sxx - sx * sx;
  const fit = (s * sxy - sx * sy) / (denom + s * s * 2);
  let result = (sy - sx * fit) / s;
  const uncertainty = (noise * mad * mad * 4) / count;
  if (uncertainty > 0) result *= (result * result) / (result * result + uncertainty);

  return Math.max(-18, Math.min(18, result));
}

function adaptiveMatch([left, right]: Float32Array[], rate: number) {
  const n = left.length;
  const step = Math.max(1, Math.round(rate * 0.025));
  const count = Math.ceil(n / step),
    half = 20;
  // 0 = too quiet to estimate, 1 = comparable levels, 2 = the
  // weaker channel is at least 30 dB down (one-sided signal).
  const level = new Float64Array(count),
    valid = new Uint8Array(count);
  let active = 0;
  for (let j = 0; j < count; j++) {
    const start = j * step,
      end = Math.min(n, start + step);
    let p = 0,
      q = 0;
    for (let i = start; i < end; i++) {
      p += left[i] * left[i];
      q += right[i] * right[i];
    }
    if (Math.max(p, q) < (end - start) * 1e-7) continue;
    if (Math.min(p, q) <= Math.max(p, q) * 0.001) {
      valid[j] = 2;
      continue;
    }
    valid[j] = 1;
    active++;
    level[j] = 10 * Math.log10(q / p);
  }
  if (!active) return null;
  // Exclude isolated one-sided transients from the estimator. A
  // sustained dropout should actually release any previous correction.
  for (let j = 0; j < count; ) {
    if (valid[j] !== 2) {
      j++;
      continue;
    }
    const start = j;
    while (valid[j] === 2) j++;
    if (j - start < 12) valid.fill(0, start, j);
  }
  const target = new Float64Array(count + 1),
    values = new Float64Array(2 * half);
  let previous = 0;
  for (let j = 0; j <= count; j++) {
    const current = valid[Math.min(j, count - 1)],
      last = valid[Math.max(0, j - 1)];
    let v = current === 2 && last === 2 ? 0 : trend(level, valid, j, half, values);
    if (!Number.isFinite(v)) v = current === 2 || last === 2 ? 0 : previous;
    target[j] = previous = v;
  }
  const smooth = 1 - Math.exp(-step / (rate * 0.075));
  for (let j = 1; j <= count; j++) target[j] = target[j - 1] + smooth * (target[j] - target[j - 1]);
  for (let j = count - 1; j >= 0; j--) target[j] = target[j + 1] + smooth * (target[j] - target[j + 1]);
  return { target, step };
}

function tangent(a: number, b: number) {
  return a * b > 0 ? (2 * a * b) / (a + b) : 0;
}

// A shape-preserving Hermite gain envelope. Finite differences evaluate
// each cubic using additions. Slopes are continuous through control points,
// and a gain ramp cannot overshoot either neighboring value.
function segment(v: Float64Array, j: number, step: number) {
  const begin = v[j],
    end = v[j + 1];
  const delta = end - begin;
  const l = j ? tangent(begin - v[j - 1], delta) : 0;
  const r = j + 2 < v.length ? tangent(delta, v[j + 2] - end) : 0;
  const square = (3 * delta - 2 * l - r) / (step * step);
  const cube = (l + r - 2 * delta) / (step * step * step);
  return { begin, first: l / step + square + cube, second: 2 * square + 6 * cube, third: 6 * cube };
}

// When both control points favour the same channel its trim is
// constant throughout the cubic. Only advance the other envelope.
function applyFixedTrim(
  fixed: Float32Array,
  moving: Float32Array,
  start: number,
  end: number,
  trim: number,
  movingGain: ReturnType<typeof segment>,
  mid: number,
  side: number,
) {
  let { begin, first: delta, second, third } = movingGain;
  if (mid === 0.5 && side === 0.5) {
    if (trim !== 1) for (let i = start; i < end; i++) fixed[i] *= trim;
    for (let i = start; i < end; i++) {
      moving[i] *= begin;
      begin += delta;
      delta += second;
      second += third;
    }
  } else {
    for (let i = start; i < end; i++) {
      const x = fixed[i] * trim,
        y = moving[i] * begin;
      const m = (x + y) * mid,
        s = (x - y) * side;
      fixed[i] = m + s;
      moving[i] = m - s;
      begin += delta;
      delta += second;
      second += third;
    }
  }
}

function applyMatch(
  left: Float32Array,
  right: Float32Array,
  automation: { target: Float64Array; step: number },
  gl: number,
  gr: number,
  gm: number,
  gs: number,
) {
  const { target, step } = automation;
  const a = new Float64Array(target.length),
    b = new Float64Array(target.length);
  for (let j = 0; j < target.length; j++) {
    a[j] = gl * gain(Math.min(0, target[j]));
    b[j] = gr * gain(Math.min(0, -target[j]));
  }
  for (let j = 0; j < target.length - 1; j++) {
    const start = j * step,
      end = Math.min(left.length, start + step);
    const lGain = segment(a, j, step),
      rGain = segment(b, j, step);
    let { begin: l, first: dl, second: ddl, third: dddl } = lGain;
    let { begin: r, first: dr, second: ddr, third: dddr } = rGain;
    if (dl === 0 && ddl === 0 && dddl === 0) {
      applyFixedTrim(left, right, start, end, l, rGain, gm, gs);
      continue;
    }
    if (dr === 0 && ddr === 0 && dddr === 0) {
      applyFixedTrim(right, left, start, end, r, lGain, gm, gs);
      continue;
    }
    if (gm === 0.5 && gs === 0.5) {
      for (let i = start; i < end; i++) {
        left[i] *= l;
        right[i] *= r;
        l += dl;
        dl += ddl;
        ddl += dddl;
        r += dr;
        dr += ddr;
        ddr += dddr;
      }
    } else
      for (let i = start; i < end; i++) {
        const x = left[i] * l,
          y = right[i] * r;
        const mid = (x + y) * gm,
          side = (x - y) * gs;
        left[i] = mid + side;
        right[i] = mid - side;
        l += dl;
        dl += ddl;
        ddl += dddl;
        r += dr;
        dr += ddr;
        ddr += dddr;
      }
  }
}

export function mixChannels(planes: Float32Array[], rate: number, opt: Mixing, cache?: Measurements) {
  const stereo = planes.length === 2;
  const delay = Math.round(Math.abs(opt.delay));
  let note: string | undefined;
  let gl = gain(opt.left) * (opt.invertLeft ? -1 : 1);
  let gr = gain(opt.right) * (opt.invertRight ? -1 : 1);
  const gm = stereo ? gain(opt.mid) / 2 : 0.5,
    gs = stereo ? gain(opt.side) / 2 : 0.5;
  if (stereo && opt.match === 'track') {
    const [left, right] = planes;
    let p = 0,
      q = 0;
    for (let j = 0; j < left.length; j++) {
      p += left[j] * left[j];
      q += right[j] * right[j];
    }
    const db = correction(p, q, left.length);
    gl *= gain(Math.min(0, db));
    gr *= gain(Math.min(0, -db));
    note = db
      ? (db < 0 ? 'Left' : 'Right') + ' correction −' + Math.abs(db).toFixed(2) + ' dB'
      : 'No level correction needed or one channel is silent.';
  }
  if (stereo && opt.match === 'adaptive') {
    const envelope = cache ? cache.read(0, adaptiveMatch, planes, rate) : adaptiveMatch(planes, rate);
    if (envelope) {
      // Delay belongs before M/S. Otherwise fuse trims, matching and M/S
      // so that the channels are rounded only once.
      applyMatch(planes[0], planes[1], envelope, gl, gr, delay ? 0.5 : gm, delay ? 0.5 : gs);
      if (!delay) return { planes, note };
      gl = gr = 1;
    } else note = 'No shared channel signal to match.';
  }
  // Match the source levels before adding silence. Place the original PCM
  // at its output offset, even when the delay exceeds the recording length.
  const length = planes[0].length + delay;
  const left = delay ? new Float32Array(length) : planes[0];
  const right = delay ? new Float32Array(length) : stereo ? planes[1] : left.slice();
  if (delay) {
    left.set(planes[0], opt.delay < 0 ? delay : 0);
    right.set(stereo ? planes[1] : planes[0], opt.delay > 0 ? delay : 0);
  }
  if (stereo && (opt.mid || opt.side)) {
    for (let i = 0; i < left.length; i++) {
      const a = left[i] * gl,
        b = right[i] * gr;
      const mid = (a + b) * gm,
        side = (a - b) * gs;
      left[i] = mid + side;
      right[i] = mid - side;
    }
  } else {
    if (gl !== 1) for (let i = 0; i < left.length; i++) left[i] *= gl;
    if (gr !== 1) for (let i = 0; i < right.length; i++) right[i] *= gr;
  }
  return { planes: [left, right], note };
}
