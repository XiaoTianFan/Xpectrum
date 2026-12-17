import { fft } from '../fft';
import { maxHz, MIN_HZ, SPECTRUM_BINS, SPREAD_BANDS } from './catalog';

// Left and right are the real and imaginary inputs of a single transform.
// Unpack their positive bins once for spectrum, width and waterfall.
export class Frequency {
  private size: number;
  private left: Float32Array;
  private right: Float32Array;
  private window: Float32Array;
  private real: Float32Array;
  private imag: Float32Array;
  private power: Float32Array;
  private side: Float32Array;
  private bins: Uint16Array;
  private bands: Uint16Array;
  private head = 0;
  private levels = new Float32Array(SPECTRUM_BINS).fill(-120);
  private holds = this.levels.slice();
  private spread = new Float32Array(SPREAD_BANDS);
  private spreadPower = new Float32Array(SPREAD_BANDS);
  private spreadSide = new Float32Array(SPREAD_BANDS);

  constructor(rate: number) {
    const n = this.size = rate > 48000 ? 16384 : rate > 24000 ? 8192 : 4096;
    this.left = new Float32Array(n);
    this.right = new Float32Array(n);
    this.real = new Float32Array(n);
    this.imag = new Float32Array(n);
    this.window = Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
    this.power = new Float32Array(n / 2);
    this.side = new Float32Array(n / 2);
    const limits = (count: number) => Uint16Array.from({ length: count + 1 }, (_, i) =>
      Math.min(n / 2 - 1, Math.max(1, Math.round(MIN_HZ * (maxHz(rate) / MIN_HZ) ** (i / count) * n / rate))));
    this.bins = limits(SPECTRUM_BINS);
    this.bands = limits(SPREAD_BANDS);
  }

  push(left: Float32Array, right: Float32Array, seconds: number, spectrum: boolean, width: boolean, hold: boolean) {
    const n = this.size;
    for (let i = 0; i < left.length; i++) {
      this.left[this.head] = left[i];
      this.right[this.head] = right[i];
      this.head = (this.head + 1) & (n - 1);
    }
    const { real, imag } = this;
    for (let i = 0; i < n; i++) {
      const j = (this.head + i) & (n - 1);
      real[i] = this.left[j] * this.window[i];
      imag[i] = this.right[j] * this.window[i];
    }
    fft(real, imag);
    // Each unpacked component has a factor 1/2. The Hann coherent gain is 1/2.
    const scale = 2 / (n * n);
    for (let i = this.bins[0]; i <= this.bins[SPECTRUM_BINS]; i++) {
      const lr = real[i] + real[n - i], li = imag[i] - imag[n - i];
      const rr = imag[i] + imag[n - i], ri = real[n - i] - real[i];
      this.power[i] = (lr * lr + li * li + rr * rr + ri * ri) * scale;
      if (width) this.side[i] = ((lr - rr) ** 2 + (li - ri) ** 2) * 0.5 * scale;
    }
    if (spectrum) {
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        const start = this.bins[i], end = Math.max(start + 1, this.bins[i + 1]);
        let power = this.power[start];
        for (let k = start + 1; k < end; k++) power = Math.max(power, this.power[k]);
        const level = 10 * Math.log10(Math.max(1e-12, power));
        this.levels[i] = level;
        if (hold) this.holds[i] = Math.max(level, this.holds[i] - 8 * seconds);
      }
    }
    if (width) {
      const decay = Math.exp(-seconds / 0.16);
      for (let i = 0; i < SPREAD_BANDS; i++) {
        const start = this.bands[i], end = Math.max(start + 1, this.bands[i + 1]);
        let total = 0, side = 0;
        for (let k = start; k < end; k++) {
          total += this.power[k];
          side += this.side[k];
        }
        total = this.spreadPower[i] = decay * this.spreadPower[i] + (1 - decay) * total;
        side = this.spreadSide[i] = decay * this.spreadSide[i] + (1 - decay) * side;
        this.spread[i] = total > 1e-10 ? Math.min(1, side / total) : 0;
      }
    }
    return {
      spectrum: spectrum ? this.levels : undefined,
      hold: hold ? this.holds : undefined,
      spread: width ? this.spread : undefined,
    };
  }
}
