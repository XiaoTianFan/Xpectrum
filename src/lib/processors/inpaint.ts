import { burg } from './prediction';

// Local two-sided AR interpolation (Janssen-style prediction-error
// minimization). No prediction is trained across a missing interval.
// All scratch buffers are reused between events, including the Toeplitz solve.
export class GapPredictor {
  readonly order: number;
  private slope: boolean;
  readonly context: number;
  private forward: Float64Array;
  private backward: Float64Array;
  private filter: Float64Array;
  private corr: Float64Array;
  private reverse: Float64Array;
  readonly result: Float64Array;

  constructor(rate: number, maximum: number, options: { order?: number; penalty?: 'amplitude' | 'slope' } = {}) {
    this.slope = options.penalty === 'slope';
    this.order = options.order ?? Math.min(48, Math.max(12, Math.round(rate * 0.0005)));
    this.context = 6 * this.order;
    this.forward = new Float64Array(2 * this.context);
    this.backward = new Float64Array(this.forward.length);
    this.filter = new Float64Array(this.order + 1);
    this.corr = new Float64Array(this.order + 1);
    this.reverse = new Float64Array(maximum);
    this.result = new Float64Array(maximum);
  }

  // Burg reflection coefficients on disjoint left and right contexts.
  private fit(x: Float32Array, start: number, end: number, low: number, high: number) {
    const l = Math.min(start - low, this.context),
      r = Math.min(high - end, this.context);
    const p = Math.min(this.order, l, r);
    if (p < 2) return 0;
    const f = this.forward,
      b = this.backward,
      a = this.filter;
    let power = 0;
    for (let i = 0; i < l + r; i++) {
      const v = x[i < l ? start - l + i : end + i - l];
      f[i] = b[i] = v;
      power += v * v;
    }
    return burg(f, b, l, r, p, power, a);
  }

  // A rectangular pop still contains useful audio. Estimate the one
  // constant offset that minimizes prediction error, preserving the
  // changing waveform inside the interval.
  offset(x: Float32Array, start: number, end: number) {
    const p = this.fit(x, start, end, 0, x.length);
    if (!p) return 0;
    let cross = 0,
      power = 0;
    for (let i = start; i < end + p; i++) {
      let residual = 0,
        step = 0;
      for (let k = 0; k <= p; k++) {
        const a = this.filter[k];
        residual += a * x[i - k];
        if (i - k >= start && i - k < end) step += a;
      }
      cross += step * residual;
      power += step * step;
    }
    return power > 1e-15 ? cross / power : 0;
  }

  // Minimize ||A x||² for the unknown samples, retaining the observed
  // samples on both sides as equality constraints. AᵀA is symmetric
  // Toeplitz, so Levinson recursion needs no dense matrix or inverse.
  // A paired fit can supply the same full-order polynomial. The solve
  // below still uses this gap's own observed samples and width.
  predict(x: Float32Array, start: number, end: number, low = 0, high = x.length, polynomial?: Float64Array) {
    const n = end - start;
    if (n <= 0 || n > this.result.length) return null;
    const p = polynomial ? this.order : this.fit(x, start, end, low, high);
    if (!p) return null;
    const a = polynomial ?? this.filter,
      r = this.corr,
      z = this.result,
      b = this.reverse;
    for (let j = 0; j <= p; j++) {
      let v = 0;
      for (let i = 0; i <= p - j; i++) v += a[i] * a[i + j];
      r[j] = v;
    }
    // A missing peak must stay loud. Penalizing its level biases a
    // poorly conditioned fit toward a flat top. Penalize first differences
    // instead, including the joins, by adding the diagonals of DᵀD.
    if (this.slope) {
      const weight = 1e-9 * r[0];
      r[0] += 2 * weight;
      r[1] -= weight;
    }
    for (let i = 0; i < n; i++) {
      let rhs = 0;
      // Only the observed samples contribute to the right-hand side.
      for (let j = Math.min(i + 1, n - i); j <= p; j++) {
        if (i < j) rhs -= r[j] * x[start + i - j];
        if (i + j >= n) rhs -= r[j] * x[start + i + j];
      }
      z[i] = rhs;
    }
    return solveToeplitz(r, z, b, n, p, this.slope ? 1e-13 : 1e-10);
  }
}

// Solve the symmetric Toeplitz system in-place by Levinson recursion.
// Reflection coefficients, residual power and the solution stay in double
// precision even when narrow-band contexts are very ill-conditioned.
export function solveToeplitz(r: Float64Array, z: Float64Array, b: Float64Array, n: number, p: number, ridge: number) {
  let error = r[0] * (1 + ridge);
  if (!(error > 1e-14)) return null;
  b[0] = 1;
  for (let i = 0; i < n; i++) {
    let rhs = z[i],
      cross = 0;
    for (let j = 1; j <= Math.min(i, p); j++) {
      rhs -= r[j] * z[i - j];
      cross += r[j] * b[i - j];
    }
    if (i) {
      const alpha = -cross / error;
      error *= 1 - alpha * alpha;
      if (!(error > 1e-14)) return null;
      for (let j = 1; j <= i / 2; j++) {
        const temp = b[j];
        b[j] += alpha * b[i - j];
        if (j !== i - j) b[i - j] += alpha * temp;
      }
      b[i] = alpha;
    }
    const next = rhs / error;
    for (let j = 0; j < i; j++) z[j] += next * b[i - j];
    z[i] = next;
  }
  return z;
}
