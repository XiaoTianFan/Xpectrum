import { BINS as B, WINDOW_SIZE as N } from '../dsp/kernel';
import type { Denoise } from './denoise';

export type NoiseReading = {
  profile: Float64Array;
  remaining: Float64Array;
  input: Float64Array;
  output: Float64Array;
};

export function noiseBands(rate: number) {
  return [31.25, 62.5, 125, 250, 500, 1000, 2000, 4000, 8000, 16000, 32000, 64000].filter(
    (hz) => hz <= rate / 2 && hz >= (rate / N) * 0.7,
  );
}

// Interpolate in octaves, with zero-slope joins at the control points.
// A flat override preserves the original subtraction exactly.
export function overrideAt(hz: number, first: number, eq: number[]) {
  if (!eq?.length) return 0;
  const position = Math.max(0, Math.min(eq.length - 1, Math.log2(Math.max(first, hz) / first)));
  const i = Math.floor(position);
  const t = (1 - Math.cos(Math.PI * (position - i))) / 2;
  return eq[i] + ((eq[i + 1] ?? eq[i]) - eq[i]) * t;
}

export function localPower(power: Float64Array, k: number, smooth: number) {
  let sum = power[k];
  for (let d = 1; d <= 2; d++) sum += smooth * (power[Math.max(0, k - d)] + power[Math.min(B, k + d)]);
  return sum;
}

// Shared by the editor and the audio worker. Thresholds and time-varying
// gains are power and amplitude respectively. Positive EQ adds reduction.
export function noisePlan(profile: Float64Array, opt: Denoise, rate: number) {
  const smooth = opt.smoothing / 100;
  const multiplier = 10 ** (opt.threshold / 10);
  const first = noiseBands(rate)[0];
  const threshold = new Float64Array(B + 1);
  const floor = new Float64Array(B + 1),
    strength = new Float64Array(B + 1);
  for (let k = 0; k <= B; k++) {
    const extra = overrideAt((k * rate) / N, first, opt.eq);
    const depth = Math.max(0, Math.min(60, opt.depth + extra));
    floor[k] = 10 ** (-depth / 20);
    strength[k] = opt.depth > 0 ? depth / opt.depth : 1;
    threshold[k] = multiplier * localPower(profile, k, smooth);
  }
  return { threshold, floor, strength, smooth };
}

export function reduction(k: number, power: Float64Array, plan: ReturnType<typeof noisePlan>) {
  const ratio = 1 - plan.threshold[k] / (localPower(power, k, plan.smooth) + 1e-20);
  if (ratio <= 0) return plan.floor[k];
  return Math.max(plan.floor[k], plan.strength[k] === 1 ? ratio : ratio ** plan.strength[k]);
}

export function noiseReading(profile: Float64Array): NoiseReading {
  return {
    profile,
    remaining: new Float64Array(B + 1),
    input: new Float64Array(B + 1),
    output: new Float64Array(B + 1),
  };
}

// Average stereo in power, not dB. Remaining is the learned profile passed
// through the actual gain envelope. Cut measures signal energy removed
// across all STFT frames. Before render, simulate a stationary noise frame.
export function noisePlot(opt: Denoise, rate: number, profiles: Float64Array[], readings?: NoiseReading[]) {
  const raw = new Float64Array(B + 1),
    threshold = new Float64Array(B + 1),
    residual = new Float64Array(B + 1),
    cut = new Float64Array(B + 1);
  const plans = profiles.map((p) => noisePlan(p, opt, rate));
  for (let k = 0; k <= B; k++) {
    let input = 0,
      output = 0;
    for (let c = 0; c < profiles.length; c++) {
      const profile = profiles[c],
        plan = plans[c];
      raw[k] += profile[k];
      threshold[k] += plan.threshold[k] / (1 + 4 * plan.smooth);
      if (readings) {
        residual[k] += readings[c].remaining[k];
        input += readings[c].input[k];
        output += readings[c].output[k];
      } else {
        const remaining = profile[k] * reduction(k, profile, plan) ** 2;
        residual[k] += remaining;
        input += profile[k];
        output += remaining;
      }
    }
    const normal = (k === 0 || k === B ? 2 : 4) / (N - 1);
    const db = (v: number) => 10 * Math.log10(Math.max(1e-16, (v / profiles.length) * normal * normal));
    raw[k] = db(raw[k]);
    threshold[k] = db(threshold[k]);
    residual[k] = db(residual[k]);
    cut[k] = input > 1e-20 ? -10 * Math.log10(Math.max(1e-6, output / input)) : 0;
  }
  return { raw, threshold, residual, cut };
}
