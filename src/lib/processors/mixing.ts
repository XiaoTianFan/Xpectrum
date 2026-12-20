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

function matchLevels(left: Float32Array, right: Float32Array, rate: number, adaptive: boolean) {
  const n = left.length;
  const step = adaptive ? Math.round(rate * 0.05) : n;
  const count = Math.ceil(n / step);
  const l = new Float64Array(count + 1),
    r = new Float64Array(count + 1);
  for (let j = 0; j < count; j++) {
    const end = Math.min(n, (j + 1) * step);
    let a = 0,
      b = 0;
    for (let i = j * step; i < end; i++) {
      a += left[i] ** 2;
      b += right[i] ** 2;
    }
    l[j + 1] = l[j] + a;
    r[j + 1] = r[j] + b;
  }
  const db = correction(l[count], r[count], n);
  if (!adaptive) {
    if (!db) return 'No level correction needed or one channel is silent.';
    const x = db < 0 ? left : right;
    const factor = gain(-Math.abs(db));
    for (let i = 0; i < n; i++) x[i] *= factor;
    return (db < 0 ? 'Left' : 'Right') + ' correction −' + Math.abs(db).toFixed(2) + ' dB';
  }

  // A centered one-second RMS window and symmetric smoothing avoid
  // following individual beats. Hold the balance across quiet passages.
  const target = new Float64Array(count + 1);
  let last = db;
  for (let j = 0; j <= count; j++) {
    const a = Math.max(0, j - 10),
      b = Math.min(count, j + 10);
    const p = l[b] - l[a],
      q = r[b] - r[a],
      frames = Math.min(n, b * step) - a * step;
    if (Math.max(p, q) > frames * 1e-7 && Math.min(p, q) > Math.max(p, q) * 0.001) last = correction(p, q, frames);
    target[j] = last;
  }
  const smooth = 1 - Math.exp(-step / (rate * 0.22));
  for (let j = 1; j <= count; j++) target[j] = target[j - 1] + smooth * (target[j] - target[j - 1]);
  for (let j = count - 1; j >= 0; j--) target[j] = target[j + 1] + smooth * (target[j] - target[j + 1]);
  for (let j = 0; j < count; j++) {
    const a = gain(Math.min(0, target[j])),
      b = gain(Math.min(0, -target[j]));
    const da = (gain(Math.min(0, target[j + 1])) - a) / step;
    const db = (gain(Math.min(0, -target[j + 1])) - b) / step;
    const end = Math.min(step, n - j * step);
    for (let i = 0; i < end; i++) {
      left[j * step + i] *= a + da * i;
      right[j * step + i] *= b + db * i;
    }
  }
}

export function mixChannels(planes: Float32Array[], rate: number, opt: Mixing) {
  const stereo = planes.length === 2;
  const note =
    stereo && opt.match !== 'off' ? matchLevels(planes[0], planes[1], rate, opt.match === 'adaptive') : undefined;
  const delay = Math.round(Math.abs(opt.delay));
  // Match the source levels before adding silence. Place the original PCM
  // at its output offset, even when the delay exceeds the recording length.
  const length = planes[0].length + delay;
  const left = delay ? new Float32Array(length) : planes[0];
  const right = delay ? new Float32Array(length) : stereo ? planes[1] : left.slice();
  if (delay) {
    left.set(planes[0], opt.delay < 0 ? delay : 0);
    right.set(stereo ? planes[1] : planes[0], opt.delay > 0 ? delay : 0);
  }
  const gl = gain(opt.left) * (opt.invertLeft ? -1 : 1);
  const gr = gain(opt.right) * (opt.invertRight ? -1 : 1);
  if (stereo && (opt.mid || opt.side)) {
    const gm = gain(opt.mid) / 2,
      gs = gain(opt.side) / 2;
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
