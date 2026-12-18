import type { TrackKey } from './comparison';
import { MeterId, meterIds, WAVE_COLUMNS } from './catalog';
import { Frequency } from './frequency';
import { Loudness } from './loudness';
import { TruePeak } from './truePeak';
import type { PitchReading } from './pitch';
import { defaults, needsFreshSamples, type Settings } from './settings';

const db = (x: number) => x > 0 ? 20 * Math.log10(x) : -Infinity;

class Channel {
  private holdTime = 0;
  private peak = -Infinity;
  private hold = -Infinity;
  private rmsPower = 0;
  private volume = 0;
  private energy = 0;
  private levelSamples = 0;
  private rectified = 0;
  private vuSamples = 0;

  clearLevels() {
    this.levelSamples = this.energy = this.holdTime = this.rmsPower = 0;
    this.peak = this.hold = -Infinity;
  }

  clearVU() {
    this.vuSamples = this.rectified = this.volume = 0;
  }

  update(samples: Float32Array, vuSamples: Float32Array, power: number, seconds: number,
    levels: boolean, vu: boolean, settings: Settings) {
    const { rmsMs, hold, decay } = settings.levels;
    let peak = 0, rectified = 0;
    for (let i = 0; i < samples.length; i++) {
      if (levels) peak = Math.max(peak, Math.abs(samples[i]));
      if (vu) rectified += Math.abs(vuSamples[i]);
    }
    if (levels) {
      this.levelSamples += samples.length;
      this.energy += power * samples.length;
      this.peak = Math.max(db(peak), this.peak - decay * seconds);
      if (!hold || this.peak >= this.hold) {
        this.hold = this.peak;
        this.holdTime = hold;
      } else if (hold > 0 && (this.holdTime = Math.min(this.holdTime, hold) - seconds) <= 0) {
        this.hold = Math.max(this.peak, this.hold - 18 * seconds);
      }
      this.rmsPower += (power - this.rmsPower) * (1 - Math.exp(-seconds * 1000 / rmsMs));
    }
    if (vu) {
      // Average responding, 99% deflection in the selected response time.
      this.vuSamples += samples.length;
      this.rectified += rectified;
      const target = rectified * (Math.PI / 2) / samples.length;
      this.volume += (target - this.volume) * (1 - Math.exp(-seconds * 1000 * Math.log(100) / settings.vu.response));
    }
    // Keep reference offsets in the display so calibration also works on pause.
    return { peak: this.peak, hold: this.hold,
      meanRms: db(Math.sqrt(this.energy / this.levelSamples)),
      meanVu: db(this.rectified * (Math.PI / 2) / this.vuSamples) + 18, rms: db(Math.sqrt(this.rmsPower)), vu: db(this.volume) + 18 };
  }
}

class StereoPower {
  l = 0;
  r = 0;
  cross = 0;
  sumL = 0;
  sumR = 0;
  sumCross = 0;

  update(l: number, r: number, cross: number, seconds: number, response: number) {
    this.sumL += l * seconds;
    this.sumR += r * seconds;
    this.sumCross += cross * seconds;
    const a = 1 - Math.exp(-seconds * 1000 / response);
    this.l += (l - this.l) * a;
    this.r += (r - this.r) * a;
    this.cross += (cross - this.cross) * a;
  }
}

class Waveform {
  private values = new Float32Array(WAVE_COLUMNS * 4);
  private position = 0;
  private phase = 0;
  private partial = false;
  private windowSamples: number;

  constructor(rate: number, seconds: number) {
    this.windowSamples = rate * seconds;
  }

  push(left: Float32Array, right: Float32Array) {
    for (let i = 0; i < left.length; i++) {
      const j = 4 * this.position;
      if (!this.partial) {
        this.values[j] = this.values[j + 1] = left[i];
        this.values[j + 2] = this.values[j + 3] = right[i];
      } else {
        this.values[j] = Math.min(this.values[j], left[i]);
        this.values[j + 1] = Math.max(this.values[j + 1], left[i]);
        this.values[j + 2] = Math.min(this.values[j + 2], right[i]);
        this.values[j + 3] = Math.max(this.values[j + 3], right[i]);
      }
      // Carry the fractional column forward instead of accumulating timing
      // error at rates such as 44.1 kHz.
      this.phase += WAVE_COLUMNS;
      this.partial = this.phase < this.windowSamples;
      if (!this.partial) {
        this.phase -= this.windowSamples;
        this.position = (this.position + 1) % WAVE_COLUMNS;
      }
    }
    // A partial column belongs at the right edge, never at the oldest time.
    return { values: this.values, head: (this.position + (this.partial ? 1 : 0)) % WAVE_COLUMNS };
  }
}

class PeakPair {
  private left = new TruePeak();
  private right = new TruePeak();

  push(samples: Float32Array[], dt: number, end: boolean, decay: number) {
    const left = this.left.push(samples[0], dt, end, decay);
    const right = samples[1] ? this.right.push(samples[1], dt, end, decay) : undefined;
    return { left, right };
  }
}

export interface Readings {
  comparison?: (TrackKey & { reading: Readings | null })[];
  rate: number;
  mono: boolean;
  seconds: number;
  left?: ReturnType<Channel['update']>;
  right?: ReturnType<Channel['update']>;
  meanRays?: Float32Array;
  meanCorrelation?: number;
  meanBalance?: number;
  meanSpectrum?: Float32Array;
  meanSpread?: Float32Array;
  meanBands?: Float32Array;
  correlation?: number;
  bandCorrelation?: Float32Array;
  balance?: number;
  truePeak?: ReturnType<PeakPair['push']>;
  dynamics?: { range?: number; crest?: number; plr?: number; blocks: number };
  loudness?: ReturnType<Loudness['snapshot']>;
  history?: ReturnType<Loudness['snapshot']>;
  wave?: ReturnType<Waveform['push']>;
  scope?: Float32Array;
  spectrum?: Float32Array;
  pitch?: PitchReading;
  hold?: Float32Array;
  waterfall?: Float32Array;
  spread?: Float32Array;
}

export class Analyzer {
  private left = new Channel();
  private right = new Channel();
  private correlation = new StereoPower();
  private balance = new StereoPower();
  private duration = 0;
  private loudness?: Loudness;
  private history?: Loudness;
  private dynamics?: Loudness;
  private peaks?: PeakPair;
  private dynamicsPeaks?: PeakPair;
  private frequency?: Frequency;
  private wave?: Waveform;
  // RMS radius for each angle, independent of the chosen scope projection.
  private rays = new Float64Array(144);
  private hits = new Float64Array(144);
  private meanRays = new Float32Array(144);
  private scope = new Float32Array(1536);
  private mid = new Float32Array(0);
  private side = new Float32Array(0);

  constructor(readonly rate: number, private settings: Settings = defaults) {}

  configure(settings?: Settings, resets?: MeterId[]) {
    if (settings) {
      for (const id of meterIds) {
        if (needsFreshSamples(id, this.settings, settings)) this.resetMeter(id);
      }
      this.settings = settings;
    }
    if (resets) for (const id of resets) this.resetMeter(id);
  }

  resetMeter(id: MeterId) {
    switch (id) {
      case 'levels': this.left.clearLevels(); this.right.clearLevels(); break;
      case 'vu': this.left.clearVU(); this.right.clearVU(); break;
      case 'loudness': this.loudness = undefined; break;
      case 'history': this.history = undefined; break;
      case 'dynamics': this.dynamics = this.dynamicsPeaks = undefined; break;
      case 'truePeak': this.peaks = undefined; break;
      case 'balance': this.balance = new StereoPower(); break;
      case 'correlation':
        this.correlation = new StereoPower();
        this.frequency?.reset(id);
        break;
      case 'spread': case 'spectrum': case 'waterfall': case 'pitch': this.frequency?.reset(id); break;
      case 'waveform': this.wave = undefined; break;
      case 'image': this.rays.fill(0); this.hits.fill(0); this.meanRays.fill(0); break;
    }
  }

  process(samples: Float32Array[], enabled: MeterId[], end = false): Readings {
    const [left, right = left] = samples;
    const n = left.length;
    const dt = n / this.rate;
    this.duration += dt;
    const frame: Readings = { rate: this.rate, mono: samples.length === 1, seconds: this.duration };
    const s = this.settings;
    const levels = enabled.includes('levels');
    const vu = enabled.includes('vu');
    const correlate = enabled.includes('correlation');
    const bands = correlate && s.correlation.mode === 'bands';
    const balance = enabled.includes('balance');
    const wave = enabled.includes('waveform');
    const msLevels = !frame.mono && levels && s.levels.channels === 'ms';
    const msVU = !frame.mono && vu && s.vu.channels === 'ms';
    const msWave = !frame.mono && wave && s.waveform.channels === 'ms';
    const ms = msLevels || msVU || msWave;
    if (ms && this.mid.length < n) {
      this.mid = new Float32Array(n);
      this.side = new Float32Array(n);
    }
    let l2 = 0, r2 = 0, lr = 0, m2 = 0, s2 = 0;
    if (levels || correlate || balance || ms) {
      for (let i = 0; i < n; i++) {
        const l = left[i], r = right[i];
        l2 += l * l;
        r2 += r * r;
        if (correlate) lr += l * r;
        if (ms) {
          const m = this.mid[i] = (l + r) / 2;
          const side = this.side[i] = (l - r) / 2;
          if (msLevels) { m2 += m * m; s2 += side * side; }
        }
      }
    }
    const mid = ms ? this.mid.subarray(0, n) : undefined;
    const side = ms ? this.side.subarray(0, n) : undefined;
    if (levels || vu) {
      frame.left = this.left.update(msLevels ? mid : left, msVU ? mid : left, (msLevels ? m2 : l2) / n, dt, levels, vu, s);
      if (!frame.mono) {
        frame.right = this.right.update(msLevels ? side : right, msVU ? side : right, (msLevels ? s2 : r2) / n, dt, levels, vu, s);
      }
    }
    if (correlate) {
      this.correlation.update(l2 / n, r2 / n, lr / n, dt, s.correlation.response);
      const { l, r, cross } = this.correlation;
      const { sumL, sumR, sumCross } = this.correlation;
      const total = Math.sqrt(sumL * sumR);
      if (total > 1e-12) frame.meanCorrelation = Math.max(-1, Math.min(1, sumCross / total));
      const denom = Math.sqrt(l * r);
      if (denom > 1e-12) frame.correlation = Math.max(-1, Math.min(1, cross / denom));
    }
    if (balance) {
      this.balance.update(l2 / n, r2 / n, 0, dt, s.balance.response);
      const { r, l, sumL, sumR } = this.balance;
      if (sumR + sumL > 1e-12) frame.meanBalance = (sumR - sumL) / (sumR + sumL);
      if (r + l > 1e-12) frame.balance = (r - l) / (r + l);
    }
    if (enabled.includes('image')) {
      const count = Math.min(this.scope.length / 2, n);
      for (let i = 0; i < count; i++) {
        const k = Math.floor(i * n / count);
        this.scope[2 * i] = (right[k] - left[k]) * 0.5;
        this.scope[2 * i + 1] = (left[k] + right[k]) * 0.5;
      }
      frame.scope = this.scope.subarray(0, count * 2);
      const bins = this.rays.length;
      for (let i = 0; i < frame.scope.length; i += 2) {
        const a = this.scope[i], b = this.scope[i + 1];
        const power = a * a + b * b;
        if (power < 1e-12) continue;
        const ray = Math.round(bins * (1 + Math.atan2(a, b) / (2 * Math.PI))) % bins;
        this.rays[ray] += power * n / count;
        this.hits[ray] += n / count;
      }
      for (let i = 0; i < bins; i++) this.meanRays[i] = Math.sqrt(this.rays[i] / (this.hits[i] || 1));
      frame.meanRays = this.meanRays;
    }
    if (wave) {
      this.wave ??= new Waveform(this.rate, s.waveform.seconds);
      frame.wave = this.wave.push(msWave ? mid : left, msWave ? side : right);
    } else this.wave = undefined;

    this.measureProgram(frame, samples, enabled, dt, end);
    const spectrum = enabled.includes('spectrum'), waterfall = enabled.includes('waterfall');
    const spread = enabled.includes('spread');
    const pitch = enabled.includes('pitch');
    if (spectrum || waterfall || spread || bands || pitch) {
      this.frequency ??= new Frequency(this.rate);
      Object.assign(frame, this.frequency.push(left, right, dt, s,
        { spectrum, waterfall, spread, correlation: bands, pitch }));
    } else this.frequency = undefined;
    return frame;
  }

  // Instruments started at the same sample share a single session. A local
  // reset detaches only that instrument, including the K-filter and true-peak
  // delay lines. A global reset brings all sessions back together.
  private measureProgram(frame: Readings, samples: Float32Array[], enabled: MeterId[], dt: number, end: boolean) {
    const dynamics = enabled.includes('dynamics');
    const decay = this.settings.truePeak.decay;
    const previousPair = this.peaks;
    if (enabled.includes('truePeak')) {
      this.peaks ??= new PeakPair();
      frame.truePeak = this.peaks.push(samples, dt, end, decay);
    } else this.peaks = undefined;
    let maxPeak = -Infinity;
    if (dynamics) {
      this.dynamicsPeaks ??= (!previousPair && this.peaks) || new PeakPair();
      const peaks = this.dynamicsPeaks === this.peaks ? frame.truePeak : this.dynamicsPeaks.push(samples, dt, end, decay);
      maxPeak = Math.max(peaks.left.hold, peaks.right?.hold ?? -Infinity);
    } else this.dynamicsPeaks = undefined;

    let fresh: Loudness;
    if (enabled.includes('loudness')) this.loudness ??= fresh ??= new Loudness(this.rate);
    else this.loudness = undefined;
    if (enabled.includes('history')) this.history ??= fresh ??= new Loudness(this.rate);
    else this.history = undefined;
    if (dynamics) this.dynamics ??= fresh ??= new Loudness(this.rate);
    else this.dynamics = undefined;

    const update = (session: Loudness) => session.push(samples[0], samples[1], session === this.dynamics,
      this.settings.dynamics.crestMs, this.settings.loudness.response);
    if (this.loudness) {
      update(this.loudness);
      frame.loudness = this.loudness.snapshot(false, true);
    }
    if (this.history) {
      if (this.history !== this.loudness) update(this.history);
      frame.history = this.history.snapshot(true);
    }
    if (this.dynamics) {
      if (this.dynamics !== this.loudness && this.dynamics !== this.history) update(this.dynamics);
      const { range, crest } = this.dynamics.dynamics;
      const { integrated, blocks } = this.dynamics.snapshot(false);
      const difference = maxPeak - integrated;
      frame.dynamics = { range, crest, blocks, plr: Number.isFinite(difference) ? difference : undefined };
    }
  }
}
