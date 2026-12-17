import { MeterId, WAVE_COLUMNS } from './catalog';
import { Frequency } from './frequency';
import { Loudness } from './loudness';
import { TruePeak } from './truePeak';

const db = (x: number) => x > 0 ? 20 * Math.log10(x) : -Infinity;

class Channel {
  private holdTime = 0;
  private peak = -Infinity;
  private hold = -Infinity;
  private rmsPower = 0;
  private volume = 0;

  update(samples: Float32Array, power: number, seconds: number, levels: boolean, vu: boolean) {
    let peak = 0, rectified = 0;
    for (let i = 0; i < samples.length; i++) {
      const value = Math.abs(samples[i]);
      if (levels && value > peak) peak = value;
      if (vu) rectified += value;
    }
    if (levels) {
      this.peak = Math.max(db(peak), this.peak - 30 * seconds);
      if (this.peak >= this.hold) {
        this.hold = this.peak;
        this.holdTime = 1.5;
      } else if ((this.holdTime -= seconds) <= 0) {
        this.hold = Math.max(this.peak, this.hold - 18 * seconds);
      }
      this.rmsPower += (power - this.rmsPower) * (1 - Math.exp(-seconds / 0.3));
    }
    if (vu) {
      // Average responding, calibrated for a sine. Reach 99% in 300 ms.
      const target = rectified * (Math.PI / 2) / samples.length;
      this.volume += (target - this.volume) * (1 - Math.exp(-seconds * Math.log(100) / 0.3));
    }
    return { peak: this.peak, hold: this.hold, rms: db(Math.sqrt(this.rmsPower)), vu: db(this.volume) + 18 };
  }
}

class Waveform {
  private values = new Float32Array(WAVE_COLUMNS * 4);
  private position = 0;
  private samples = 0;
  private stride: number;

  constructor(rate: number) {
    this.stride = Math.round(rate * 3 / WAVE_COLUMNS);
  }

  push(left: Float32Array, right: Float32Array) {
    for (let i = 0; i < left.length; i++) {
      const j = 4 * this.position;
      if (this.samples === 0) {
        this.values[j] = this.values[j + 1] = left[i];
        this.values[j + 2] = this.values[j + 3] = right[i];
      } else {
        this.values[j] = Math.min(this.values[j], left[i]);
        this.values[j + 1] = Math.max(this.values[j + 1], left[i]);
        this.values[j + 2] = Math.min(this.values[j + 2], right[i]);
        this.values[j + 3] = Math.max(this.values[j + 3], right[i]);
      }
      if (++this.samples === this.stride) {
        this.samples = 0;
        this.position = (this.position + 1) % WAVE_COLUMNS;
      }
    }
    // A partial column belongs at the right edge, never at the oldest time.
    return { values: this.values, head: (this.position + (this.samples ? 1 : 0)) % WAVE_COLUMNS };
  }
}

export interface Readings {
  rate: number;
  mono: boolean;
  seconds: number;
  left?: ReturnType<Channel['update']>;
  right?: ReturnType<Channel['update']>;
  correlation?: number;
  balance?: number;
  truePeak?: { left: ReturnType<TruePeak['push']>; right?: ReturnType<TruePeak['push']> };
  dynamics?: { range?: number; crest?: number; plr?: number };
  loudness?: ReturnType<Loudness['snapshot']>;
  wave?: ReturnType<Waveform['push']>;
  scope?: Float32Array;
  spectrum?: Float32Array;
  hold?: Float32Array;
  spread?: Float32Array;
}

export class Analyzer {
  private left = new Channel();
  private right = new Channel();
  private l2 = 0;
  private r2 = 0;
  private lr = 0;
  private duration = 0;
  private loudness?: Loudness;
  private peakL?: TruePeak;
  private peakR?: TruePeak;
  private frequency?: Frequency;
  private wave?: Waveform;
  private scope = new Float32Array(1536);

  constructor(readonly rate: number) {}

  process(samples: Float32Array[], enabled: MeterId[], end = false): Readings {
    const [left, right = left] = samples;
    const n = left.length;
    const dt = n / this.rate;
    this.duration += dt;
    const frame: Readings = { rate: this.rate, mono: samples.length === 1, seconds: this.duration };
    const levels = enabled.includes('levels');
    const vu = enabled.includes('vu');
    const correlate = enabled.includes('correlation');
    const balance = enabled.includes('balance');
    const dynamics = enabled.includes('dynamics');
    let l2 = 0, r2 = 0, lr = 0;
    if (levels || correlate || balance) {
      for (let i = 0; i < n; i++) {
        l2 += left[i] * left[i];
        r2 += right[i] * right[i];
        if (correlate) lr += left[i] * right[i];
      }
    }
    if (levels || vu) {
      frame.left = this.left.update(left, l2 / n, dt, levels, vu);
      if (!frame.mono) frame.right = this.right.update(right, r2 / n, dt, levels, vu);
    }
    if (correlate || balance) {
      const alpha = 1 - Math.exp(-dt / 0.25);
      this.l2 += (l2 / n - this.l2) * alpha;
      this.r2 += (r2 / n - this.r2) * alpha;
      this.lr += (lr / n - this.lr) * alpha;
      const denom = Math.sqrt(this.l2 * this.r2);
      if (correlate && denom > 1e-12) frame.correlation = Math.max(-1, Math.min(1, this.lr / denom));
      const total = this.r2 + this.l2;
      if (balance && total > 1e-12) frame.balance = (this.r2 - this.l2) / total;
    }
    if (enabled.includes('image')) {
      const count = Math.min(this.scope.length / 2, n);
      for (let i = 0; i < count; i++) {
        const k = Math.floor(i * n / count);
        // Positive left-only samples tilt up to the left on the vectorscope.
        this.scope[2 * i] = (right[k] - left[k]) * 0.5;
        this.scope[2 * i + 1] = (left[k] + right[k]) * 0.5;
      }
      frame.scope = this.scope.subarray(0, count * 2);
    }
    if (enabled.includes('waveform')) {
      this.wave ??= new Waveform(this.rate);
      frame.wave = this.wave.push(left, right);
    } else this.wave = undefined;

    let maxPeak = -Infinity;
    const truePeak = enabled.includes('truePeak');
    if (truePeak || dynamics) {
      this.peakL ??= new TruePeak();
      if (!frame.mono) this.peakR ??= new TruePeak();
      const l = this.peakL.push(left, dt, end);
      const r = frame.mono ? undefined : this.peakR.push(right, dt, end);
      if (truePeak) frame.truePeak = { left: l, right: r };
      maxPeak = Math.max(l.hold, r?.hold ?? -Infinity);
    } else this.peakL = this.peakR = undefined;

    const history = enabled.includes('history');
    if (history || dynamics || enabled.includes('loudness')) {
      this.loudness ??= new Loudness(this.rate);
      this.loudness.push(left, samples[1], dynamics);
      frame.loudness = this.loudness.snapshot(history);
      if (dynamics) {
        const { range, crest } = this.loudness.dynamics;
        const difference = maxPeak - frame.loudness.integrated;
        frame.dynamics = { range, crest, plr: Number.isFinite(difference) ? difference : undefined };
      }
    } else this.loudness = undefined;

    const hold = enabled.includes('spectrum');
    const bins = hold || enabled.includes('waterfall');
    const spread = enabled.includes('spread');
    if (bins || spread) {
      this.frequency ??= new Frequency(this.rate);
      Object.assign(frame, this.frequency.push(left, right, dt, bins, spread, hold));
    } else this.frequency = undefined;
    return frame;
  }
}
