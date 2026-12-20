import { zeroPhaseHighpass } from './stereoWidth';
import type { Trace } from './dynamics';

export type Deplosive = { kind: 'deplosive'; sensitivity: number; stress: number; frequency: number };
export const defaultDeplosive: Deplosive = { kind: 'deplosive', sensitivity: 55, stress: 70, frequency: 150 };

const clamp = (v: number) => Math.min(1, Math.max(0, v));

// Detect short, low-heavy bursts against the louder of the two flanks.
// Looking both ways avoids treating the start or end of sustained bass
// as a pop. The high band is a reference only and passes through intact.
export function deplosive(planes: Float32Array[], rate: number, opt: Deplosive, progress: (n: number) => void) {
  const n = planes[0].length;
  const step = Math.max(1, Math.round(rate * 0.005)),
    frames = Math.ceil(n / step);
  const trace: Trace = {
    step,
    scale: 24,
    values: new Float32Array(frames),
    right: planes[1] && new Float32Array(frames),
  };
  if (!opt.stress) return { trace, note: 'No reduction at zero stress.' };
  // Never use the noise floor as a substitute for two missing flanks.
  // Shorten the lookaround for clips under 400 ms and require enough
  // context to compare at least one complete 25 ms reference window.
  if (frames < 15) return { trace, note: 'Too little audio to identify a plosive reliably.' };
  const gap = Math.min(20, Math.floor(frames / 4));
  const high = new Float32Array(n);
  const bass = new Float64Array(frames + 1),
    upper = new Float64Array(frames + 1);
  const sensitivity = opt.sensitivity / 100;
  const floor = 10 ** ((-40 - 32 * sensitivity) / 10);
  const threshold = 15 - 12 * sensitivity;
  const limit = opt.stress * 0.24;
  const energy = (sum: Float64Array, a: number, b: number) => {
    a = Math.max(0, a);
    b = Math.min(frames, b);
    return b <= a ? 0 : Math.max(0, sum[b] - sum[a]) / (Math.min(n, b * step) - a * step);
  };
  let peak = 0;
  for (const [channel, x] of planes.entries()) {
    const values = channel ? trace.right : trace.values;
    high.set(x);
    zeroPhaseHighpass(high, rate, Math.min(opt.frequency, rate * 0.45));
    progress((channel + 0.5) / planes.length);
    for (let j = 0; j < frames; j++) {
      let low = 0,
        rest = 0;
      for (let i = j * step, end = Math.min(i + step, n); i < end; i++) {
        low += (x[i] - high[i]) ** 2;
        rest += high[i] ** 2;
      }
      bass[j + 1] = bass[j] + low;
      upper[j + 1] = upper[j] + rest;
    }
    for (let j = 0; j < frames; j++) {
      const low = energy(bass, j - 2, j + 3);
      if (low <= floor) continue;
      const bed = Math.max(floor, energy(bass, j - 40, j - gap), energy(bass, j + gap + 1, j + 41));
      const contrast = 10 * Math.log10(low / bed);
      const balance = 10 * Math.log10(low / (energy(upper, j - 2, j + 3) + floor));
      const burst = clamp((contrast - threshold) / 9);
      const weight = clamp((balance + 18 * sensitivity - 3) / 9);
      values[j] = limit * burst * weight;
    }

    // Smooth a short lookahead and longer recovery in dB. Interpolate
    // gains per sample so a trigger never steps at a detector boundary.
    for (let j = frames - 2; j >= 0; j--) values[j] = Math.max(values[j], values[j + 1] * 0.58);
    for (let j = 1; j < frames; j++) values[j] = Math.max(values[j], values[j - 1] * 0.84);
    for (let j = 0; j < frames; j++) {
      const a = values[j],
        b = values[j + 1] ?? a;
      if (Math.max(a, b) < 0.01) {
        values[j] = 0;
        continue;
      }
      const g = 1 - 10 ** (-a / 20),
        delta = (1 - 10 ** (-b / 20) - g) / step;
      let removed = 0;
      for (let k = 0, i = j * step; k < step && i < n; k++, i++) {
        const change = (x[i] - high[i]) * (g + k * delta);
        x[i] -= change;
        removed = Math.max(removed, Math.abs(change));
      }
      values[j] = removed > 1e-6 ? Math.max(a, b) : 0;
      peak = Math.max(peak, values[j]);
    }
    progress((channel + 1) / planes.length);
  }
  const note = peak
    ? 'Maximum low-band reduction ' + peak.toFixed(1) + ' dB'
    : 'No plosives detected at this sensitivity.';
  return { trace, note };
}
