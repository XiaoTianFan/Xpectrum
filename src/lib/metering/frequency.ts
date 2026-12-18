import { fft } from '../fft';
import { PitchTracker } from './pitch';
import { maxHz, MIN_HZ, SPECTRUM_BINS } from './catalog';
import { defaults, type Settings } from './settings';

type Spectrum = Settings['spectrum'];
type Plot = 'spectrum' | 'waterfall' | 'spread' | 'correlation' | 'pitch';

// Use the same transform for analysis, axis tick placement and screen readers.
export function frequencyScale(rate: number, options: Spectrum = defaults.spectrum) {
  const high = Math.min(options.high || rate / 2, rate / 2);
  // A saved treble range can be above a newly opened file's Nyquist
  // frequency. The single-track view then shows its available bandwidth.
  const low = options.low < high ? options.low : MIN_HZ;
  const shift = options.axis === 'mel' ? 700 : 0;
  if (options.axis === 'linear') {
    return {
      low, high, position: (hz: number) => (hz - low) / (high - low),
      frequency: (ratio: number) => low + (high - low) * ratio,
    };
  }
  const base = low + shift, span = Math.log((high + shift) / base);
  return {
    low, high, position: (hz: number) => Math.log((hz + shift) / base) / span,
    frequency: (ratio: number) => base * Math.exp(ratio * span) - shift,
  };
}

const bin = (hz: number, n: number, rate: number) => Math.max(1, Math.min(n / 2 - 1, Math.round(hz * n / rate)));

class Trace {
  private start = new Uint16Array(SPECTRUM_BINS);
  private end = new Uint16Array(SPECTRUM_BINS);
  private mean = new Float64Array(SPECTRUM_BINS);
  private levels = new Float32Array(SPECTRUM_BINS);
  private holds = new Float32Array(SPECTRUM_BINS).fill(-120);
  private initialized = false;
  private elapsed = 0;
  private energy = new Float64Array(SPECTRUM_BINS);
  readonly cumulative = new Float32Array(SPECTRUM_BINS);

  constructor(rate: number, n: number, options: Spectrum) {
    const { frequency } = frequencyScale(rate, options);
    const half = options.smoothing ? 2 ** (0.5 / options.smoothing) : 1;
    for (let i = 0; i < SPECTRUM_BINS; i++) {
      const center = frequency((i + 0.5) / SPECTRUM_BINS);
      const start = options.smoothing ? center / half : frequency(i / SPECTRUM_BINS);
      const end = options.smoothing ? center * half : frequency((i + 1) / SPECTRUM_BINS);
      this.start[i] = bin(start, n, rate);
      this.end[i] = Math.max(this.start[i] + 1, bin(end, n, rate));
    }
  }

  push(power: Float32Array, sums: Float64Array | undefined, seconds: number, options: Spectrum, peak: boolean) {
    const retain = this.initialized && options.response > 0 ? Math.exp(-seconds * 1000 / options.response) : 0;
    this.elapsed += seconds;
    const fall = options.hold === 'max' ? 0 : 8 * seconds;
    for (let i = 0; i < SPECTRUM_BINS; i++) {
      const a = this.start[i], b = this.end[i];
      let energy = power[a];
      if (sums) energy = (sums[b] - sums[a]) / (b - a);
      else for (let k = a + 1; k < b; k++) energy = Math.max(energy, power[k]);
      this.mean[i] = retain * this.mean[i] + (1 - retain) * energy;
      const level = 10 * Math.log10(Math.max(1e-12, this.mean[i]));
      this.levels[i] = level;
      if (peak) {
        this.energy[i] += energy * seconds;
        this.cumulative[i] = 10 * Math.log10(Math.max(1e-12, this.energy[i] / this.elapsed));
        this.holds[i] = options.hold === 'off' ? level : Math.max(level, this.holds[i] - fall);
      }
    }
    this.initialized = true;
    return this.levels;
  }

  get hold() { return this.holds; }
}

class Bands {
  private edges: Uint16Array;
  private l: Float64Array;
  private r: Float64Array;
  private lr: Float64Array;
  private result: Float32Array;
  private sums: Float64Array;
  private elapsed = 0;
  readonly cumulative: Float32Array;

  constructor(rate: number, n: number, count: number) {
    const scale = frequencyScale(rate);
    this.edges = Uint16Array.from({ length: count + 1 }, (_, i) => bin(scale.frequency(i / count), n, rate));
    this.l = new Float64Array(count);
    this.r = new Float64Array(count);
    this.lr = new Float64Array(count);
    this.result = new Float32Array(count);
    this.sums = new Float64Array(3 * count);
    this.cumulative = new Float32Array(count);
  }

  push(left: Float32Array, right: Float32Array, cross: Float32Array, retain: number, correlation: boolean, seconds: number) {
    this.elapsed += seconds;
    let top = 0, sessionTop = 0;
    for (let i = 0; i < this.result.length; i++) {
      const start = this.edges[i], end = Math.max(start + 1, this.edges[i + 1]);
      let l = 0, r = 0, lr = 0;
      for (let k = start; k < end; k++) {
        l += left[k];
        r += right[k];
        lr += cross[k];
      }
      this.l[i] = retain * this.l[i] + (1 - retain) * l;
      this.r[i] = retain * this.r[i] + (1 - retain) * r;
      this.lr[i] = retain * this.lr[i] + (1 - retain) * lr;
      top = Math.max(top, this.l[i], this.r[i]);
      const j = i * 3;
      this.sums[j] += l * seconds;
      this.sums[j + 1] += r * seconds;
      this.sums[j + 2] += lr * seconds;
      sessionTop = Math.max(sessionTop, this.sums[j], this.sums[j + 1]);
    }
    // Leave quiet and one-sided correlation bands blank. Numerical leakage
    // from a loud neighbor should not appear as perfectly correlated audio.
    const floor = Math.max(1e-10, top * 1e-8);
    const sessionFloor = Math.max(1e-10 * this.elapsed, sessionTop * 1e-8);
    const measure = (l: number, r: number, lr: number, noise: number) => {
      if (correlation) return l <= noise || r <= noise ? NaN : Math.max(-1, Math.min(1, lr / Math.sqrt(l * r)));
      return l + r > noise ? Math.max(0, Math.min(1, 0.5 - lr / (l + r))) : 0;
    };
    for (let i = 0; i < this.result.length; i++) {
      const j = i * 3;
      this.result[i] = measure(this.l[i], this.r[i], this.lr[i], floor);
      this.cumulative[i] = measure(this.sums[j], this.sums[j + 1], this.sums[j + 2], sessionFloor);
    }
    return this.result;
  }
}

// Pack L and R into a single complex transform, then reuse the same powers
// and real cross-spectrum for every visible frequency-domain instrument.
export class Frequency {
  private size: number;
  private left: Float32Array;
  private right: Float32Array;
  private window: Float32Array;
  private real: Float32Array;
  private imag: Float32Array;
  private power: Float32Array;
  private leftPower: Float32Array;
  private rightPower: Float32Array;
  private cross: Float32Array;
  private sums?: Float64Array;
  private head = 0;
  private spectrum?: Trace;
  private waterfall?: Trace;
  private spread?: Bands;
  private correlation?: Bands;
  private pitch?: PitchTracker;
  private remaining: Partial<Record<Plot, number>> = {};

  constructor(private rate: number) {
    const n = this.size = rate > 48000 ? 16384 : rate > 24000 ? 8192 : 4096;
    this.left = new Float32Array(n);
    this.right = new Float32Array(n);
    this.real = new Float32Array(n);
    this.imag = new Float32Array(n);
    this.window = Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
    this.power = new Float32Array(n / 2);
    this.leftPower = new Float32Array(n / 2);
    this.rightPower = new Float32Array(n / 2);
    this.cross = new Float32Array(n / 2);
  }

  reset(id: Plot) {
    switch (id) {
      case 'pitch': this.pitch = undefined; break;
      case 'spectrum': this.spectrum = undefined; break;
      case 'waterfall': this.waterfall = undefined; break;
      case 'correlation': this.correlation = undefined; break;
      case 'spread': this.spread = undefined; break;
    }
    // Do not clear the shared FFT ring. Wait for a fresh window for this
    // instrument only, so its new peak trace has no pre-reset samples.
    this.remaining[id] = this.size;
  }

  private ready(id: Plot, samples: number) {
    if (!this.remaining[id]) return true;
    this.remaining[id] = Math.max(0, this.remaining[id] - samples);
    return !this.remaining[id];
  }

  push(left: Float32Array, right: Float32Array, seconds: number, settings: Settings,
    { spectrum, waterfall, spread, correlation, pitch }: Record<Plot, boolean>) {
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
    const scale = 2 / (n * n);
    const options = settings.spectrum;
    const sums = spectrum && options.smoothing ? this.sums ??= new Float64Array(n / 2 + 1) : undefined;
    const fullRange = spectrum && !options.high;
    const last = sums || fullRange ? n / 2 - 1 : bin(maxHz(this.rate), n, this.rate);
    for (let i = sums ? 1 : bin(MIN_HZ, n, this.rate); i <= last; i++) {
      const lr = real[i] + real[n - i], li = imag[i] - imag[n - i];
      const rr = imag[i] + imag[n - i], ri = real[n - i] - real[i];
      const l = (lr * lr + li * li) * scale, r = (rr * rr + ri * ri) * scale;
      this.power[i] = l + r;
      if (sums) sums[i + 1] = sums[i] + l + r;
      if (pitch || spread || correlation) this.leftPower[i] = l;
      if (spread || correlation) {
        this.rightPower[i] = r;
        this.cross[i] = (lr * rr + li * ri) * scale;
      }
    }

    let levels: Float32Array, hold: Float32Array, columns: Float32Array;
    if (spectrum && this.ready('spectrum', left.length)) {
      this.spectrum ??= new Trace(this.rate, n, options);
      levels = this.spectrum.push(this.power, sums, seconds, options, true);
      if (options.hold !== 'off') hold = this.spectrum.hold;
    }
    if (waterfall && this.ready('waterfall', left.length)) {
      // Reuse the default unaveraged spectrum. Custom spectrum settings
      // never change the waterfall's logarithmic full-range frequency scale.
      if (levels && !options.response && !options.smoothing && options.axis === 'log' &&
          options.low === MIN_HZ && options.high >= maxHz(this.rate)) columns = levels;
      else {
        this.waterfall ??= new Trace(this.rate, n, defaults.spectrum);
        columns = this.waterfall.push(this.power, undefined, seconds, defaults.spectrum, false);
      }
    }
    let width: Float32Array, bandCorrelation: Float32Array;
    if (spread && this.ready('spread', left.length)) {
      this.spread ??= new Bands(this.rate, n, settings.spread.bands);
      width = this.spread.push(this.leftPower, this.rightPower, this.cross,
        Math.exp(-1000 * seconds / settings.spread.response), false, seconds);
    }
    if (correlation && this.ready('correlation', left.length)) {
      this.correlation ??= new Bands(this.rate, n, settings.correlation.bands);
      bandCorrelation = this.correlation.push(this.leftPower, this.rightPower, this.cross,
        Math.exp(-1000 * seconds / settings.correlation.response), true, seconds);
    }
    // Use the original FFT bins, independent of the spectrum's zoom and smoothing.
    // The FFT may stay active for other meters while Pitch is hidden.
    // Don't transcribe that old window into a newly opened staff.
    if (!pitch) this.reset('pitch');
    else if (this.ready('pitch', left.length)) this.pitch ??= new PitchTracker(this.rate / n);
    const notes = this.pitch?.push(this.power, seconds, settings.pitch, this.leftPower);
    return { spectrum: levels, hold, waterfall: columns, spread: width, bandCorrelation, pitch: notes,
      meanSpectrum: levels && this.spectrum.cumulative,
      meanSpread: width && this.spread.cumulative,
      meanBands: bandCorrelation && this.correlation.cumulative,
    };
  }
}
