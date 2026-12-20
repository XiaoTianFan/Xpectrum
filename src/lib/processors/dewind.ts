import type { Trace } from './dynamics';
import type { Progress } from './repair';
import { zeroPhaseHighpass } from './stereoWidth';

export type Dewind = { kind: 'dewind'; reduction: number; frequency: number; sensitivity: number; protection: number };
export const defaultDewind: Dewind = { kind: 'dewind', reduction: 18, frequency: 280, sensitivity: 55, protection: 85 };
const unit = (v: number) => Math.max(0, Math.min(1, v));

// Highest normalized autocorrelation over plausible bass/voice periods.
// The detector runs on a low-passed, decimated copy only. Look for a real
// secondary peak, not the high correlation of adjacent samples in rumble.
function periodicity(x: Float32Array, a: number, b: number, rate: number) {
  let best = 0,
    previous = 1,
    rising = false;
  const limit = Math.min(Math.floor((b - a) / 2), Math.round(rate / 32));
  for (let lag = 1; lag <= limit; lag++) {
    let aa = 0,
      bb = 0,
      ab = 0;
    for (let j = a + lag; j < b; j++) {
      aa += x[j] * x[j];
      bb += x[j - lag] * x[j - lag];
      ab += x[j] * x[j - lag];
    }
    const r = ab / (Math.sqrt(aa * bb) + 1e-18);
    if (r > previous) rising = true;
    if (rising && r > best) best = r;
    previous = r;
  }
  return best;
}

// Detect both sustained turbulence and short gusts. Stereo incoherence
// strengthens the evidence but isn't required for mono or dual-mono files.
// Measure and attenuate each side independently for one exposed capsule.
export function dewind(planes: Float32Array[], rate: number, opt: Dewind, progress: Progress) {
  const length = planes[0].length;
  const step = Math.max(1, Math.round(rate / 100));
  const frames = Math.ceil(length / step);
  const trace: Trace = {
    step,
    values: new Float32Array(frames),
    scale: Math.max(1, opt.reduction),
    right: planes[1] && new Float32Array(frames),
  };
  if (!opt.reduction || frames < 3) return { trace };
  const stride = Math.max(1, Math.floor(rate / 2400));
  const sensitivity = opt.sensitivity / 100;
  const floor = 10 ** ((-38 - sensitivity * 38) / 10);
  const channels = planes.map((x) => {
    const high = x.slice();
    zeroPhaseHighpass(high, rate, Math.min(opt.frequency, rate * 0.43));
    const low = new Float32Array(Math.ceil(length / stride));
    const noise = new Float64Array(frames + 1),
      rest = new Float64Array(frames + 1);
    for (let j = 0; j < frames; j++) {
      let lo = 0,
        hi = 0;
      for (let i = j * step; i < Math.min(length, (j + 1) * step); i++) {
        const d = x[i] - high[i];
        lo += d * d;
        hi += high[i] * high[i];
        if (!(i % stride)) low[i / stride] = d;
      }
      noise[j + 1] = noise[j] + lo;
      rest[j + 1] = rest[j] + hi;
    }
    return { high, low, noise, rest };
  });
  progress(0.25);
  let maxCut = 0;
  for (let c = 0; c < channels.length; c++) {
    const { low, noise, rest, high } = channels[c];
    const other = channels[1 - c]?.low;
    const x = planes[c],
      values = c ? trace.right : trace.values;
    for (let j = 0; j < frames; j++) {
      if (!(j % 128)) progress(0.25 + (0.75 * (c + (0.85 * j) / frames)) / channels.length);
      const start = Math.max(0, j - 2),
        end = Math.min(j + 3, frames);
      const samples = Math.min(length, end * step) - start * step;
      const bass = (noise[end] - noise[start]) / samples;
      const upper = (rest[end] - rest[start]) / samples;
      if (bass <= floor) continue;
      const a = Math.max(0, Math.floor(((j - 4) * step) / stride));
      const b = Math.min(low.length, Math.ceil(((j + 4) * step) / stride));
      let cross = 0,
        left = 0,
        right = 0,
        diff = 0;
      for (let i = a + 1; i < b; i++) {
        left += low[i] ** 2;
        diff += (low[i] - low[i - 1]) ** 2;
        if (other) {
          right += other[i] ** 2;
          cross += low[i] * other[i];
        }
      }
      const incoherence = other ? 1 - unit(Math.abs(cross) / (Math.sqrt(left * right) + 1e-16)) : 0;
      // The first difference gives a low-cost estimate of RMS frequency.
      const rmsHz = (rate / stride / (2 * Math.PI)) * Math.sqrt(diff / (left + 1e-16));
      const rumble = unit((210 - rmsHz) / 140);
      const ratio = 10 * Math.log10(bass / (Math.max(0, upper) + floor));
      const evidence = unit((ratio + 15 * sensitivity + 6 * incoherence + 9 * rumble - 7) / 12);
      if (!evidence) continue;
      const tone = unit((periodicity(low, a, b, rate / stride) - 0.48) / 0.43);
      const protect = unit((tone * opt.protection) / 80);
      values[j] = opt.reduction * evidence * (1 - protect) * unit(Math.log10(bass / floor));
    }
    // Short lookahead and longer release. Interpolate the gain for every
    // sample, leaving the complementary high band and dry regions alone.
    for (let j = frames - 2; j >= 0; j--) values[j] = Math.max(values[j], 0.56 * values[j + 1]);
    for (let j = 1; j < frames; j++) values[j] = Math.max(values[j], 0.86 * values[j - 1]);
    for (let j = 0; j < frames; j++) {
      const current = values[j],
        next = values[j + 1] ?? current;
      if (Math.max(current, next) < 0.05) {
        values[j] = 0;
        continue;
      }
      const g = 10 ** (-current / 20),
        delta = (10 ** (-next / 20) - g) / step;
      let peak = 0;
      for (let k = 0, i = j * step; k < step && i < length; k++, i++) {
        const removed = (x[i] - high[i]) * (1 - g - delta * k);
        x[i] -= removed;
        peak = Math.max(peak, Math.abs(removed));
      }
      if (peak < 1e-6) values[j] = 0;
      maxCut = Math.max(maxCut, values[j]);
    }
    progress(0.25 + (0.75 * (c + 1)) / channels.length);
  }
  const note = maxCut
    ? 'Up to ' + maxCut.toFixed(1) + ' dB of wind reduction'
    : 'No wind detected at this sensitivity.';
  return { trace, note };
}
