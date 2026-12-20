import { BINS as B, HOP_SIZE as H, WINDOW_SIZE as N } from '../dsp/kernel';
import { type Frames, batchSize, type Spectrum } from './frames';

// A prediction across uncorrelated room tone tends towards silence. Look
// for a stationary noise bed on *both* sides before synthesizing anything.
// Check the energy of both samples and differences. The second check catches
// consonants and attacks hidden beneath a more constant low-frequency sound.
const flank = N + 3 * H;
function stationary(x: Float32Array, start: number, end: number) {
  let sum = 0,
    squares = 0,
    peak = 0;
  let slope = 0,
    slopes = 0;
  let left = 0,
    leftSlope = 0;
  for (const at of [start - flank, end]) {
    for (let i = at; i < at + flank; i += H) {
      let p = 0,
        d = 0;
      for (let j = i; j < i + H; j++) {
        const v = x[j];
        p += v * v;
        if (j > i) d += (v - x[j - 1]) ** 2;
        peak = Math.max(peak, Math.abs(v));
      }
      sum += p;
      squares += p * p;
      slope += d;
      slopes += d * d;
    }
    if (at < start) {
      left = sum;
      leftSlope = slope;
    }
  }
  const blocks = (2 * flank) / H;
  if (!peak) return 0;
  if (sum < 1e-14 || !slope || peak * peak * 2 * flank > 28 * sum) return;
  if (squares * blocks > 1.12 * sum * sum || slopes * blocks > 1.12 * slope * slope) return;
  if (Math.abs(2 * left - sum) > 0.32 * sum || Math.abs(2 * leftSlope - slope) > 0.32 * slope) return;
  return sum / (2 * flank);
}

// A periodic buzz can have a noise-like spectrum. Compare 24 pairs
// on an intact flank, rejecting lags as soon as they disagree.
function repeating(x: Float32Array, at: number) {
  let power = 0;
  for (let i = 0; i < 24; i++) power += x[at + 41 * i] ** 2;
  const limit = 0.13 * power;
  for (let lag = 48; lag <= flank - 24 * 41; lag++) {
    let e = 0;
    for (let i = at; i < at + 24 * 41 && e < limit; i += 41) e += (x[i + lag] - x[i]) ** 2;
    if (e < limit) return true;
  }
  return false;
}

function templates(x: Float32Array, start: number, end: number, frames: Frames) {
  const src: Spectrum[] = [];
  for (const at of [start - flank, end]) {
    frames.read(x, at + B, 4);
    for (const j of [0, 3]) {
      const { r, i } = frames.bins[j];
      src.push({ r: r.slice(), i: i.slice() });
    }
  }
  let power = 0,
    squares = 0,
    peak = 0,
    l = 0,
    r = 0,
    variation = 0;
  const energy = (a: Spectrum, k: number) => a.r[k] ** 2 + a.i[k] ** 2;
  // Reject a pitched spectrum or a large change between flanks.
  // Use effective bin count (reciprocal power concentration) together
  // with the difference in energy integrated over 16-bin bands.
  const cumulative = new Float64Array(B + 2);
  for (let k = 0; k <= B; k++) {
    const left = energy(src[0], k) + energy(src[1], k);
    const right = energy(src[2], k) + energy(src[3], k);
    const p = left + right;
    power += p;
    cumulative[k + 1] = power;
    squares += p * p;
    peak = Math.max(peak, p);
    l += left;
    r += right;
    if (k % 16 === 15 || k === B) {
      variation += Math.abs(l - r);
      l = r = 0;
    }
  }
  if (squares * 32 > power * power || peak > 0.079 * power || variation > 0.34 * power) return;
  // A clearly audible narrow line can carry much less energy than
  // the surrounding hiss. Exclude the Hann main lobe when measuring
  // its local background, and ignore bins below -40 dB of total power.
  for (let k = 0; k <= B; k++) {
    const bin = cumulative[k + 1] - cumulative[k];
    if (bin < power * 1e-4) continue;
    const a = Math.max(0, k - 16),
      b = Math.max(0, k - 2);
    const c = Math.min(B + 1, k + 3),
      d = Math.min(B + 1, k + 17);
    const floor = cumulative[b] - cumulative[a] + cumulative[d] - cumulative[c];
    if (bin * (b - a + d - c) > 7 * floor) return;
  }
  if (repeating(x, start - flank) || repeating(x, end)) return;
  return src;
}

// Four possible rotations for each measured frame, frequency and
// output hop. The same rotations across channels retain complex covariance,
// including relative phase. With 75% overlap, four randomized Hann spectra
// supply the required energy after synthesis (sum of squares = 1.5).
function synthesize(
  y: Float32Array,
  start: number,
  end: number,
  frames: Frames,
  src: Spectrum[],
  target: number,
  progress: (done: number) => void,
) {
  y.fill(0, start, end);
  // Restart at the same seed on every channel. A local preview and
  // a full edit read the same four windows at different file offsets.
  let seed = 0x9e3779b9;
  for (let center = start - H; center < end + B; center += H * batchSize) {
    const count = Math.min(batchSize, Math.ceil((end + B - center) / H));
    for (let j = 0; j < count; j++) {
      const { r, i } = frames.bins[j];
      for (let k = 0; k <= B; k++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        let re = 0,
          im = 0;
        for (let a = 0; a < 4; a++) {
          const x = src[a].r[k],
            z = src[a].i[k];
          const bit = seed >>> (24 + 2 * a);
          const u = bit & 1 ? -1 : 1;
          const v = bit & 2 ? -1 : 1;
          re += u * x - v * z;
          im += v * x + u * z;
        }
        if (k === 0 || k === B) {
          r[k] = re;
          i[k] = 0;
        } else {
          r[k] = re * Math.SQRT1_2;
          i[k] = im * Math.SQRT1_2;
        }
      }
    }
    frames.add(y, center, count, start, end);
    progress(Math.min(1, (center + count * H - B - start) / (end - start)));
  }
  // Compensate the finite window estimate conservatively, leaving
  // small fluctuations inside the gap intact.
  let power = 0;
  for (let j = start; j < end; j++) power += y[j] * y[j];
  const scale = Math.min(1.25, Math.max(0.8, Math.sqrt((target * (end - start)) / Math.max(1e-30, power))));
  for (let j = start; j < end; j++) y[j] *= scale;
}

export function fillAmbience(
  planes: Float32Array[],
  out: Float32Array[],
  start: number,
  end: number,
  low: number,
  high: number,
  getFrames: () => Frames,
  report: (channel: number) => (fraction: number) => void,
) {
  if (end - start < 48 || Math.min(start - low, high - end) < flank) return false;
  // Approve every channel before changing even one. An all-zero
  // microphone stays silent when paired with a noisy channel.
  const profiles = [];
  for (const x of planes) {
    const mean = stationary(x, start, end);
    if (mean === undefined) return false;
    const src = mean ? templates(x, start, end, getFrames()) : null;
    if (mean && !src) return false;
    profiles.push({ src, mean });
  }
  for (let c = 0; c < planes.length; c++) {
    const { src, mean } = profiles[c];
    if (src) synthesize(out[c], start, end, getFrames(), src, mean, report(c));
    else out[c].fill(0, start, end);
  }
  return true;
}
