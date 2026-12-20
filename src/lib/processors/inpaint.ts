// Local two-sided AR interpolation (Janssen-style prediction-error
// minimization). No prediction is trained across a missing interval.
// All scratch buffers are reused between events, including the Toeplitz solve.
export class GapPredictor {
  private order: number;
  private context: number;
  private forward: Float64Array;
  private backward: Float64Array;
  private filter: Float64Array;
  private corr: Float64Array;
  private reverse: Float64Array;
  readonly result: Float64Array;

  constructor(rate: number, maximum: number, order?: number) {
    this.order = order ?? Math.min(48, Math.max(12, Math.round(rate * 0.0005)));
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
    if (!power) return 0;
    a.fill(0);
    a[0] = 1;
    let order = 0;
    for (let k = 1; k <= p; k++) {
      let cross = 0,
        energy = 0;
      for (let s = 0; s <= 1; s++) {
        const begin = s ? l + k : k,
          stop = s ? l + r : l;
        for (let j = begin; j < stop; j++) {
          const u = f[j],
            v = b[j - 1];
          cross += u * v;
          energy += u * u + v * v;
        }
      }
      if (energy < power * 1e-10) break;
      const alpha = (-2 * cross) / (energy + power * 1e-8);
      for (let j = 1; j <= k / 2; j++) {
        const t = a[j];
        a[j] += alpha * a[k - j];
        if (j !== k - j) a[k - j] += alpha * t;
      }
      a[k] = alpha;
      for (let s = 0; s <= 1; s++) {
        const begin = s ? l + k : k,
          stop = s ? l + r : l;
        for (let j = stop - 1; j >= begin; j--) {
          const u = f[j],
            v = b[j - 1];
          f[j] = u + alpha * v;
          b[j] = v + alpha * u;
        }
      }
      order = k;
    }
    return order;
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
  predict(x: Float32Array, start: number, end: number, low = 0, high = x.length) {
    const n = end - start;
    if (n <= 0 || n > this.result.length) return null;
    const p = this.fit(x, start, end, low, high);
    if (!p) return null;
    const a = this.filter,
      r = this.corr,
      z = this.result,
      b = this.reverse;
    for (let j = 0; j <= p; j++) {
      let v = 0;
      for (let i = 0; i <= p - j; i++) v += a[i] * a[i + j];
      r[j] = v;
    }
    let error = r[0] * (1 + 1e-10);
    b[0] = 1;
    for (let i = 0; i < n; i++) {
      let rhs = 0,
        cross = 0;
      for (let j = 1; j <= p; j++) {
        rhs -= r[j] * (i < j ? x[start + i - j] : z[i - j]);
        if (i + j >= n) rhs -= r[j] * x[start + i + j];
        if (i >= j) cross += r[j] * b[i - j];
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
}
