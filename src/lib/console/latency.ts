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

// Normalized cross-correlation via FFT. Searching only the lags for which
// the full probe fits avoids circular overlap, even at the largest offset.
function estimate(reference: Float32Array, input: Float32Array, limit: number) {
  const n = 2 ** Math.ceil(Math.log2(input.length));
  const r = new Float64Array(n),
    i = new Float64Array(n);
  const s = new Float64Array(n),
    q = new Float64Array(n);
  let refEnergy = 0,
    inputEnergy = 0;
  for (let j = 0; j < reference.length; j++) {
    refEnergy += reference[j] ** 2;
    inputEnergy += input[j] ** 2;
  }
  r.set(input);
  s.set(reference);
  fft(r, i);
  fft(s, q);
  for (let j = 0; j < n; j++) {
    const real = r[j] * s[j] + i[j] * q[j];
    i[j] = i[j] * s[j] - r[j] * q[j];
    r[j] = real;
  }
  inverseFft(r, i);
  let best = 0,
    lag = 0;
  for (let k = 0; k <= limit; k++) {
    if (k) inputEnergy += input[k + reference.length - 1] ** 2 - input[k - 1] ** 2;
    const score = inputEnergy > reference.length * 1e-10 ? Math.abs(r[k]) / Math.sqrt(refEnergy * inputEnergy) : 0;
    if (score > best) {
      best = score;
      lag = k;
    }
  }
  return { score: best, lag };
}

export function roundTrip(rate: number, recorded: Float32Array) {
  const { frames, signal, period, lead } = probe(rate);
  if (recorded.length !== frames) throw new Error('The loopback test was interrupted.');
  const a = estimate(signal, recorded.subarray(lead, lead + period), Math.round(rate * 0.5));
  const b = estimate(signal, recorded.subarray(lead + period), Math.round(rate * 0.5));
  if (Math.min(a.score, b.score) < 0.42)
    throw new Error('No clear loopback. Check the cable, input level and channel, then try again.');
  if (Math.abs(a.lag - b.lag) > Math.max(3, rate * 0.00075))
    throw new Error('Inconsistent loopback timing. Check the route and repeat the test.');
  return Math.round((a.lag + b.lag) * 0.5);
}
