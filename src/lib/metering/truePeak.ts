// Four times oversampled peak estimate. A symmetric 24-tap Blackman-windowed
// sinc interpolates the three points between adjacent source samples. Each
// phase has unit DC gain. The last phase is the reverse of the first.
const taps = 24;
const half = taps / 2;
function kernel(fraction: number) {
  const coefficients = Float64Array.from({ length: taps }, (_, i) => {
    const t = Math.PI * (i - (half - 1) - fraction);
    const window = 0.42 + 0.5 * Math.cos(t / half) + 0.08 * Math.cos(2 * t / half);
    return window * Math.sin(t) / t;
  });
  const sum = coefficients.reduce((a, b) => a + b, 0);
  return coefficients.map(x => x / sum);
}

const quarter = kernel(0.25);
const middle = kernel(0.5);
export const interpolation4x = { quarter, middle };

export class TruePeak {
  private ring = new Float32Array(2 * taps);
  private head = 0;
  private maximum = -Infinity;
  private display = -Infinity;

  push(samples: Float32Array, seconds: number, end: boolean, decay = 30, profile?: { step: number; peaks: Float32Array }) {
    const ring = this.ring;
    let head = this.head, peak = 0;
    const total = samples.length + (end ? half : 0);
    for (let i = 0; i < total; i++) {
      const sample = i < samples.length ? samples[i] : 0;
      ring[head] = ring[head + taps] = sample;
      if (++head === taps) head = 0;
      let a = 0, b = 0, c = 0;
      for (let j = 0; j < half; j++) {
        const lo = ring[head + j], hi = ring[head + taps - j - 1];
        a += lo * quarter[j] + hi * quarter[taps - j - 1];
        b += (lo + hi) * middle[j];
        c += hi * quarter[j] + lo * quarter[taps - j - 1];
      }
      const between = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
      peak = Math.max(peak, Math.abs(sample), between);
      // Offline processing collects full-track constraints. Compensate
      // for the interpolation kernel's half-window delay at block edges.
      if (profile) {
        const { peaks, step } = profile;
        const bin = Math.floor(Math.max(0, i - half) / step);
        peaks[bin] = Math.max(peaks[bin], between, Math.abs(ring[head + half - 1]));
      }
    }
    this.head = head;
    const db = 20 * Math.log10(peak);
    this.display = Math.max(db, this.display - decay * seconds);
    this.maximum = Math.max(this.maximum, db);
    return { peak: this.display, hold: this.maximum };
  }
}
