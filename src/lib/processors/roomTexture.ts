// Learn a noise bed without retaining any waveform fragments or absolute
// phases. In each positive-frequency bin store left and right mean square,
// followed by the real and imaginary cross power of R times conjugate(L).
import { fft, inverseFft } from '../fft';
import { noBackground, textureSize, type RoomInput } from './ambienceMatch';

type Power = Float32Array;
type Frame = { at: number; power: Power; level: number };
type Tone = { hz: number; left: number; right: number; phase: number };
export type Texture = {
  fixed: Float32Array[];
  changing: Float32Array[];
  tones: Tone[];
  count: number;
  size: number;
  accepted: number;
  examined: number;
  seconds: number;
  rms: number;
  dynamicRms: number;
  profile: Float32Array;
  dynamicProfile: Float32Array;
};

function measure(input: RoomInput, index: number, window: Float32Array): Frame | undefined {
  const { planes, size, rate, threshold } = input;
  // Pack two real channels into one complex transform. Recover their
  // individual spectra by conjugate symmetry, including anti-phase stereo.
  // Keep the packed transform in double precision. Rounding before
  // the split can add uncorrelated noise to perfectly linked channels.
  const left = new Float64Array(size),
    right = new Float64Array(size);
  const step = Math.max(1, Math.round(rate * 0.02));
  const limit = 10 ** (threshold / 10);
  for (let c = 0; c < planes.length; c++) {
    const x = planes[c].subarray(index * size, (index + 1) * size);
    let dc = 0;
    for (let j = 0; j < size; j++) dc += x[j];
    dc /= size;
    const r = c ? right : left;
    for (let j = 0; j < size; ) {
      const end = size - j < 1.5 * step ? size : j + step;
      const start = j;
      let p = 0;
      for (; j < end; j++) {
        const v = x[j] - dc;
        p += v * v;
        r[j] = v * window[j];
      }
      if (p > (end - start) * limit) return;
    }
  }
  fft(left, right);
  const scale = 2 / (size * size * 0.375); // periodic Hann, one-sided power
  const power = new Float32Array(size * 2);
  let level = 0;
  for (let k = 1; k < size / 2; k++) {
    const j = k * 4,
      ar = (left[k] + left[size - k]) * 0.5,
      ai = (right[k] - right[size - k]) * 0.5,
      br = planes.length === 1 ? ar : (right[k] + right[size - k]) * 0.5,
      bi = planes.length === 1 ? ai : (left[size - k] - left[k]) * 0.5;
    power[j] = scale * (ar * ar + ai * ai);
    power[j + 1] = scale * (br * br + bi * bi);
    power[j + 2] = scale * (ar * br + ai * bi);
    power[j + 3] = scale * (ar * bi - ai * br);
    level += (power[j] + power[j + 1]) * 0.5;
  }
  if (level > 1e-13) return { power, level, at: input.offsets[index] };
}

// Robust covariance from the quiet population. Cap outliers jointly to
// preserve stereo phase and keep every covariance matrix positive semidefinite.
function background(frames: Frame[]) {
  const byLevel = frames.slice().sort((a, b) => a.level - b.level);
  const floor = byLevel[Math.floor(0.12 * frames.length)].level;
  const quiet = byLevel.filter((f, i) => i < 3 || f.level <= floor * 2);
  const n = quiet.length;
  const p = new Float32Array(quiet[0].power.length);
  const levels = new Float32Array(n);
  for (let k = 4; k < p.length; k += 4) {
    for (let j = 0; j < n; j++) {
      const a = quiet[j].power;
      levels[j] = a[k] + a[k + 1];
    }
    const cap = n >= 5 ? levels.sort()[n >> 1] * 6 : Infinity;
    for (const { power: a } of quiet) {
      const scale = Math.min(1, cap / Math.max(1e-30, a[k] + a[k + 1])) / n;
      for (let ch = 0; ch < 4; ch++) p[k + ch] += a[k + ch] * scale;
    }
  }
  return p;
}

const energy = (p: Power, k: number) => p[4 * k] + p[4 * k + 1];

// Stable narrow lines (e.g. ventilation or electrical hum) need continuous
// phase. Estimate frequency between bins and reserve their coherent energy
// for oscillators, leaving the residual to the random-phase generator.
function extractTones(p: Power, frames: Frame[], input: RoomInput) {
  const { rate, targetRate, size } = input;
  const width = rate / size;
  const tones: Tone[] = [];
  let total = 0;
  const peaks: number[] = [];
  for (let k = 1; k < size / 2; k++) {
    total += energy(p, k);
    if (k >= 3 && k < size / 2 - 4 && energy(p, k) > energy(p, k - 1) && energy(p, k) >= energy(p, k + 1))
      peaks.push(k);
  }
  const spectra = [p, ...frames.map((f) => f.power)];
  peaks.sort((a, b) => energy(p, b) - energy(p, a));
  for (const k of peaks) {
    const mid = energy(p, k);
    if (mid < 0.003 * total || tones.length === 6) break;
    const below = energy(p, k - 1),
      above = energy(p, k + 1);
    const floor = (energy(p, k - 3) + energy(p, k + 3) + energy(p, k + 4)) / 3;
    if (mid < floor * 24 || below + above < 0.25 * mid || below + above > 1.4 * mid) continue;
    // Three-bin interpolation for a periodic Hann. The relative side
    // amplitudes of a sinusoid displaced by d bins are (1±d)/(2∓d).
    const a = Math.sqrt(above),
      b = Math.sqrt(below);
    const delta = (2 * (a - b)) / (a + b + 2 * Math.sqrt(mid));
    const hz = (k + delta) * width;
    if (!Number.isFinite(hz) || hz < 18 || hz >= targetRate * 0.495) continue;
    let stable = 0;
    for (const { power: f } of frames) {
      const v = energy(f, k);
      if (v > mid * 0.32 && v < mid * 3.5 && v > 6 * (energy(f, k - 3) + energy(f, k + 3))) stable++;
    }
    if (stable < frames.length * 0.65) continue;
    let left = 0,
      right = 0;
    const phase = Math.atan2(p[k * 4 + 3], p[k * 4 + 2]);
    for (let j = k - 2; j <= k + 2; j++) {
      const remove = 1 - Math.min(1, floor / Math.max(1e-30, energy(p, j)));
      left += p[4 * j] * remove;
      right += p[4 * j + 1] * remove;
      for (const bin of spectra) {
        const keep = Math.min(1, floor / Math.max(1e-30, energy(bin, j)));
        for (let ch = 0; ch < 4; ch++) bin[4 * j + ch] *= keep;
      }
    }
    tones.push({ hz, left: Math.sqrt(2 * left), right: Math.sqrt(2 * right), phase });
  }
  return tones;
}

// Smooth isolated bins on a fractional-octave scale, then integrate power
// by Hz overlap. Sample-rate changes neither fold energy above Nyquist back
// into the result nor invent noise above the source bandwidth.
function mapPower(p: Power, input: RoomInput, size: number, amount: number) {
  const width = input.rate / input.size;
  const step = input.targetRate / size;
  const sums = new Float64Array(p.length + 4);
  for (let j = 4; j < p.length; j++) sums[j + 4] = sums[j] + p[j];
  const out = new Float32Array(2 * size);
  for (let i = 1; i < input.size / 2; i++) {
    const hz = i * width;
    const lower = hz - width * 0.5,
      upper = hz + width * 0.5;
    if (lower >= input.targetRate / 2) break;
    const radius = Math.min(i - 1, Math.round(i * amount));
    const from = i - radius,
      to = Math.min(i + radius + 1, input.size / 2);
    for (let j = Math.max(1, Math.floor(lower / step + 0.5)); j < size / 2 && (j - 0.5) * step < upper; j++) {
      const weight = (Math.min(upper, (j + 0.5) * step) - Math.max(lower, (j - 0.5) * step)) / (width * (to - from));
      for (let ch = 0; ch < 4; ch++) out[4 * j + ch] += weight * (sums[4 * to + ch] - sums[4 * from + ch]);
    }
  }
  return out;
}

// Factor the 2x2 complex covariance. Independent phase draws generate new
// sound while reproducing the learned interchannel level and delay cues.
const phase = Float32Array.from({ length: 8192 }, (_, j) => Math.sin((j * Math.PI) / 4096) * Math.SQRT1_2);

function generate(p: Power, tiles: Float32Array[], offset: number, random: () => number) {
  const n = p.length / 2,
    stereo = tiles.length === 2;
  const r = tiles[0].subarray(offset, offset + n);
  const i = stereo ? tiles[1].subarray(offset, offset + n) : new Float32Array(n);
  for (let k = 1; k < n / 2; k++) {
    const j = k * 4;
    const amp = Math.sqrt(stereo ? p[j] : (p[j] + p[j + 1]) * 0.5);
    const u = random();
    const x = phase[(u + 2048) & 8191] * n,
      y = phase[u] * n;
    let re = 0,
      im = 0;
    if (stereo) {
      const a = amp ? p[j + 2] / amp : 0,
        b = amp ? p[j + 3] / amp : 0;
      const extra = Math.sqrt(Math.max(0, p[j + 1] - a * a - b * b)) * n;
      const v = random();
      re = x * a - y * b + extra * phase[(v + 2048) & 8191];
      im = y * a + x * b + extra * phase[v];
    }
    // Inverse of L + iR gives both real channels in one pass.
    r[k] = amp * x - im;
    r[n - k] = amp * x + im;
    i[k] = amp * y + re;
    i[n - k] = re - amp * y;
  }
  inverseFft(r, i);
}

// Summarize power in the same log-frequency display bins for both modes.
function summarize(p: Power, tones: Tone[], rate: number) {
  const profile = new Float32Array(72);
  let total = 0;
  function add(hz: number, value: number) {
    const i = Math.floor((profile.length * Math.log(hz / 20)) / Math.log(rate / 40));
    if (i >= 0 && i < profile.length) profile[i] += value;
    total += value;
  }
  for (let k = 1; k < p.length / 4; k++) add((k * rate) / (p.length / 2), energy(p, k) / 2);
  for (const t of tones) add(t.hz, (t.left * t.left + t.right * t.right) / 4);
  return { profile, rms: Math.sqrt(total) };
}

export function learnTexture(input: RoomInput, progress: (p: number) => void = () => {}): Texture {
  const { rate, offsets, targetRate, targetChannels } = input;
  const window = Float32Array.from(
    { length: input.size },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / input.size),
  );
  const frames: Frame[] = [];
  let used = 0;
  for (let i = 0; i < offsets.length; i++) {
    const frame = measure(input, i, window);
    if (frame) {
      used += Math.min(input.size, frame.at - (frames.at(-1)?.at ?? -input.size));
      frames.push(frame);
    }
    if (!(i % 4)) progress((0.3 * i) / offsets.length);
  }
  if (!frames.length) throw Error(noBackground);
  const size = textureSize(targetRate);
  const p = background(frames);
  const tones = extractTones(p, frames, input);
  const base = mapPower(p, input, size, 0.015);
  const { profile, rms } = summarize(base, tones, targetRate);
  if (rms < 1e-7) throw Error('No audible room sound in the destination frequency range.');
  progress(0.4);
  const count = Math.min(32, Math.floor(393216 / size));
  const channels = Math.min(2, input.planes.length, targetChannels);
  const bank = () => Array.from({ length: channels }, () => new Float32Array(count * size));
  const fixed = bank(),
    changing = bank();
  let seed = 1986063;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) >>> 19;
  const average = new Float32Array(2 * size);
  const local = new Float32Array(p.length);
  // Preserve the order of locally varying textures but discard phase and
  // smear each local spectrum more broadly than the stationary estimate.
  for (let i = 0; i < count; i++) {
    generate(base, fixed, i * size, random);
    const start = Math.floor((i * frames.length) / count);
    const end = Math.max(start + 1, Math.floor(((i + 1) * frames.length) / count));
    local.fill(0);
    for (let j = start; j < end; j++) {
      const src = frames[j].power;
      for (let k = 4; k < src.length; k++) local[k] += src[k] / (end - start);
    }
    const scene = mapPower(local, input, size, 0.05);
    generate(scene, changing, i * size, random);
    for (let k = 4; k < scene.length; k++) average[k] += scene[k] / count;
    progress(0.4 + (0.6 * (i + 1)) / count);
  }
  const dynamic = summarize(average, tones, targetRate);
  return {
    fixed,
    changing,
    tones,
    count,
    size,
    accepted: frames.length,
    examined: offsets.length,
    seconds: used / rate,
    rms,
    profile,
    dynamicRms: dynamic.rms,
    dynamicProfile: dynamic.profile,
  };
}
