import type { AudioHistoryState } from '../../store';
import { coefficients, magnitude, type Band } from './eq';
import { profile } from './eqProfile';
export { prepareEQ } from './eqProfile';

const clamp = (v: number, l: number, u: number) => Math.max(l, Math.min(v, u));

// Solve the damped normal equations for the small set of active bands.
function solve(matrix: Float64Array[], rhs: Float64Array) {
  for (let j = 0; j < rhs.length; j++) {
    for (let k = j + 1; k < rhs.length; k++) {
      const scale = matrix[k][j] / matrix[j][j];
      for (let p = j + 1; p < rhs.length; p++) matrix[k][p] -= scale * matrix[j][p];
      rhs[k] -= scale * rhs[j];
    }
  }
  for (let j = rhs.length - 1; j >= 0; j--) {
    for (let k = j + 1; k < rhs.length; k++) rhs[j] -= matrix[j][k] * rhs[k];
    rhs[j] /= matrix[j][j];
  }
  return rhs;
}

export function matchEQ(audio: AudioHistoryState, reference: AudioHistoryState) {
  const rate = audio.sampleRate,
    top = Math.min(18000, 0.43 * Math.min(rate, reference.sampleRate));
  const count = 128;
  const hz = Array.from({ length: count }, (_, j) => 36 * (top / 36) ** (j / (count - 1)));
  const src = profile(audio, hz),
    ref = profile(reference, hz);
  const shared = src.map((v, i) => Math.min(v, ref[i]));
  const w = shared.map((v) => clamp((v + 75) / 28, 0, 1));
  const total = w.reduce((s, v) => s + v, 0);
  if (total < 3 || shared.filter((v) => v > -38).length < 8)
    throw new Error('These recordings share too little audible spectrum to match.');
  const center = (a: Float64Array, amount = 1) => {
    let v = 0;
    for (let i = 0; i < count; i++) v += w[i] * a[i];
    for (let i = 0; i < count; i++) a[i] -= (amount * v) / total;
    return a;
  };
  const dot = (a: Float64Array, b: Float64Array) => {
    let v = 0;
    for (let i = 0; i < count; i++) v += a[i] * b[i] * w[i];
    return v;
  };
  const target = center(Float64Array.from(src, (v, i) => ref[i] - v));
  // A rapidly changing source/reference ratio usually describes
  // different notes or noise. Broaden those matches.
  let slope = 0;
  for (let i = 1; i < count; i++) slope += Math.min(w[i], w[i - 1]) * Math.min(64, (target[i] - target[i - 1]) ** 2);
  const roughness = clamp((Math.sqrt(slope / total) - 0.75) / 1.6, 0, 1);
  const maxQ = 4 - 2.4 * roughness;
  if (roughness) {
    const unfiltered = target.slice();
    for (let i = 0; i < count; i++) {
      let num = 0,
        den = 0;
      for (let j = Math.max(0, i - 9); j < Math.min(count, i + 10); j++) {
        const weight = w[j] * Math.exp(-0.5 * ((i - j) / (3 * roughness)) ** 2);
        num += weight * unfiltered[j];
        den += weight;
      }
      target[i] = den ? num / den : 0;
    }
  }
  for (let i = 0; i < count; i++) target[i] = clamp(target[i], -12, 12);
  center(target);
  const cos = hz.map((f) => Math.cos((2 * Math.PI * f) / rate)),
    sin = hz.map((f) => Math.sin((2 * Math.PI * f) / rate));
  const curve = (band: Band) => {
    const out = new Float64Array(count);
    if (!band.gain) return out;
    const [[b0, b1, b2, a1, a2]] = coefficients({ kind: 'eq', amount: 100, bands: [band], phase: 'low' }, rate);
    for (let i = 0; i < count; i++) {
      const r = b1 + (b0 + b2) * cos[i],
        u = (b0 - b2) * sin[i];
      const p = a1 + (1 + a2) * cos[i],
        q = (1 - a2) * sin[i];
      out[i] = 10 * Math.log10((r * r + u * u) / (p * p + q * q));
    }
    // Score the shape at full weight and mean gain at half weight.
    // This discourages a combination that merely lifts the entire mix.
    return center(out, 1 - Math.SQRT1_2);
  };
  const candidates: { band: Band; shape: Float64Array; norm: number }[] = [];
  // Fit a small dictionary of editable shapes. Penalize gain and
  // prefer leaving a band flat over chasing small ripples in the ratio.
  const lambda = 0.025;
  const difference = dot(target, target);
  for (let j = 0; j < count && difference > 0.64; j += 2) {
    if (w[j] < 0.1) continue;
    for (const width of [0.55, 1.25, 2.3, 3.7, null]) {
      if (width !== null && width > maxQ) continue;
      const type = width === null ? (j < count / 2 ? 'lowShelf' : 'highShelf') : 'bell';
      const band: Band = { type, hz: hz[j], q: width ?? 0.71, gain: 1, enabled: true };
      const shape = curve(band);
      candidates.push({ band, shape, norm: dot(shape, shape) + lambda });
    }
  }
  function residual(bands: Band[]) {
    const e = target.slice();
    let penalty = 0;
    for (const b of bands) {
      const m = curve(b);
      penalty += lambda * b.gain * b.gain;
      for (let j = 0; j < count; j++) e[j] -= m[j];
    }
    return { e, loss: dot(e, e) + penalty };
  }
  let bands: Band[] = [];
  let current = residual(bands);
  // Damped Gauss-Newton refinement jointly moves all selected bands.
  // Take derivatives in dB, log frequency and log Q so a given step
  // represents the same ratio in every octave.
  function refine(steps: number) {
    let damping = 0.08;
    for (let k = 0; k < steps && bands.length; k++) {
      const deriv = bands.flatMap((b) => {
        const before = curve(b);
        return [
          curve({ ...b, gain: b.gain + 0.02 }),
          curve({ ...b, hz: b.hz * Math.exp(0.02) }),
          curve({ ...b, q: b.q * Math.exp(0.02) }),
        ].map((y) => {
          for (let j = 0; j < count; j++) y[j] = (y[j] - before[j]) / 0.02;
          return y;
        });
      });
      const h = deriv.map(() => new Float64Array(deriv.length));
      for (let i = 0; i < deriv.length; i++) for (let j = 0; j <= i; j++) h[i][j] = h[j][i] = dot(deriv[i], deriv[j]);
      const rhs = Float64Array.from(deriv, (a, i) => dot(a, current.e));
      for (let i = 0; i < rhs.length; i++) {
        h[i][i] += damping * (h[i][i] + 0.1);
        if (i % 3 === 0) {
          h[i][i] += lambda;
          rhs[i] -= lambda * bands[i / 3].gain;
        }
      }
      const delta = solve(h, rhs);
      const next = bands.map((b, i) => ({
        ...b,
        gain: clamp(b.gain + delta[i * 3], -12, 12),
        hz: clamp(b.hz * Math.exp(clamp(delta[i * 3 + 1], -0.3, 0.3)), 30, top),
        q: clamp(
          b.q * Math.exp(clamp(delta[i * 3 + 2], -0.35, 0.35)),
          b.type === 'bell' ? 0.35 : 0.55,
          b.type === 'bell' ? maxQ : 0.9,
        ),
      }));
      const trial = residual(next);
      if (trial.loss < current.loss) {
        const improvement = current.loss - trial.loss;
        current = trial;
        bands = next;
        damping *= 0.5;
        if (improvement < 0.0001) break;
      } else damping *= 4;
    }
  }
  for (let j = 0; j < 8; j++) {
    let best: Band | undefined;
    let score = 0.64;
    for (const { band, shape, norm } of candidates) {
      if (
        bands.some((b) => band.type === b.type && (band.type !== 'bell' || Math.abs(Math.log(b.hz / band.hz)) < 0.28))
      )
        continue;
      const hit = dot(shape, current.e);
      const gain = clamp(hit / norm, -12, 12);
      const improvement = gain * (2 * hit - gain * norm);
      if (improvement > score) {
        score = improvement;
        best = { ...band, gain };
      }
    }
    if (!best) break;
    bands.push(best);
    current = residual(bands);
    refine(3);
  }
  refine(6);
  for (const b of bands) {
    b.gain = Math.round(b.gain * 10) / 10;
    b.q = Math.round(b.q * 100) / 100;
    b.hz = Math.round(b.hz);
  }
  bands = bands.filter((b) => Math.abs(b.gain) >= 0.15);
  // Overlapping sections can exceed the per-band limits together.
  for (let pass = 0; pass < 3; pass++) {
    const full = coefficients({ kind: 'eq', bands, amount: 100, phase: 'low' }, rate);
    const grid = [
      0,
      ...Array.from({ length: 512 }, (_, j) => 16 * (rate / 32) ** (j / 511)),
      ...bands.map((b) => b.hz),
    ];
    const peak = Math.max(...grid.map((f) => Math.abs(20 * Math.log10(magnitude(full, f, rate)))));
    if (peak <= 11.98) break;
    for (const b of bands) b.gain = Math.trunc((b.gain * 119) / peak) / 10;
  }
  while (bands.length < 8) {
    const edges = [32, ...bands.map((b) => b.hz), top].sort((a, b) => a - b);
    let index = 1;
    for (let j = 2; j < edges.length; j++) if (edges[j] / edges[j - 1] > edges[index] / edges[index - 1]) index = j;
    bands.push({
      type: 'bell',
      enabled: true,
      hz: Math.round(Math.sqrt(edges[index] * edges[index - 1])),
      gain: 0,
      q: 1,
    });
  }
  return bands.sort((a, b) => a.hz - b.hz);
}
