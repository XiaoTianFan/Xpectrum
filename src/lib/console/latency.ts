// Optional physical line-output → line-input latency measurement. The
// audio thread schedules and samples both bursts in the same frame domain.
// Neither message delivery time nor wall-clock timers enter the estimate.
import { fft, inverseFft } from '../fft';

export type Probe = { signal: Float32Array; lead: number; period: number; frames: number };
export function probe(rate: number): Probe {
  const signal = new Float32Array(Math.round(rate * 0.06));
  let seed = 9997;
  let prev = 0;
  for (let i = 0; i < signal.length; i++) {
    // A deterministic, quiet broadband sequence, tapered at both ends.
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const value = seed / 2147483648 - 1;
    const window = Math.min(1, Math.min(i, signal.length - i - 1) / (0.004 * rate));
    signal[i] = 0.015 * (prev + value) * window;
    prev = value;
  }
  const lead = Math.round(rate * 0.15);
  const period = Math.round(rate * 0.62);
  return { signal, lead, period, frames: lead + 2 * period };
}

// High-pass both sides of the measurement identically so DC offset and
// mains hum cannot mask a quiet line return. The probe has a short fade
// and starts at zero. A nonzero input may already have a steady DC bias.
function filter(x: Float32Array, out: Float64Array, pole: number) {
  let y = 0,
    before = x[0];
  for (let j = 0; j < x.length; j++) {
    const value = x[j];
    out[j] = y = value - before + pole * y;
    before = value;
  }
}

function delayedEnergy(x: Float64Array, count: number, limit: number) {
  const energy = new Float64Array(limit + 1);
  let sum = 0;
  for (let j = 0; j < count; j++) sum += x[j] * x[j];
  energy[0] = sum;
  for (let k = 1; k <= limit; k++) {
    const add = x[k + count - 1],
      sub = x[k - 1];
    energy[k] = sum += add * add - sub * sub;
  }
  return energy;
}

function estimate(
  correlation: Float64Array,
  energy: Float64Array,
  reference: number,
  count: number,
  tolerance: number,
) {
  let best = 0,
    lag = 0;
  for (let k = 0; k < energy.length; k++) {
    const score = energy[k] > count * 1e-10 ? Math.abs(correlation[k]) / Math.sqrt(energy[k] * reference) : 0;
    correlation[k] = score;
    if (score > best) {
      best = score;
      lag = k;
    }
  }
  // Two similarly strong paths make a single offset unreliable.
  for (let k = 0; k < energy.length; k++) {
    if (Math.abs(k - lag) > tolerance && correlation[k] > best * 0.85) return { score: 0, lag };
  }
  return { score: best, lag };
}

export function roundTrip(rate: number, recorded: Float32Array) {
  const { frames, signal, period, lead } = probe(rate);
  if (recorded.length !== frames) throw new Error('The loopback test was interrupted.');
  const limit = Math.round(rate * 0.5),
    size = limit + signal.length,
    n = 2 ** Math.ceil(Math.log2(size));
  // Correlation with the real probe is linear. Pack both captures into
  // one complex FFT and use a single inverse to recover their separate
  // correlations. Search only offsets where the entire signal fits.
  const a = new Float64Array(n),
    b = new Float64Array(n);
  const r = new Float64Array(n),
    i = new Float64Array(n);
  const pole = Math.exp((-2 * Math.PI * 250) / rate);
  filter(signal, r, pole);
  filter(recorded.subarray(lead, lead + size), a, pole);
  filter(recorded.subarray(lead + period, lead + period + size), b, pole);
  const reference = delayedEnergy(r, signal.length, 0)[0];
  const first = delayedEnergy(a, signal.length, limit),
    second = delayedEnergy(b, signal.length, limit);
  fft(a, b);
  fft(r, i);
  for (let j = 0; j < n; j++) {
    const re = a[j] * r[j] + b[j] * i[j];
    b[j] = b[j] * r[j] - a[j] * i[j];
    a[j] = re;
  }
  inverseFft(a, b);
  const tolerance = Math.max(3, rate * 0.00075);
  const x = estimate(a, first, reference, signal.length, tolerance),
    y = estimate(b, second, reference, signal.length, tolerance);
  if (Math.min(x.score, y.score) < 0.42)
    throw new Error('No clear loopback. Check the cable, input level and channel, then try again.');
  if (Math.abs(x.lag - y.lag) > tolerance)
    throw new Error('Inconsistent loopback timing. Check the route and repeat the test.');
  return Math.round((x.lag + y.lag) * 0.5);
}
