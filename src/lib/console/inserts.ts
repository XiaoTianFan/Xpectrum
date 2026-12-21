import { coefficients, type Band } from '../processors/eq';
import { dbToGain, newStrip, type Insert } from './model';

type Samples = Float64Array;

// Transposed direct form II in double precision, including the delay state.
class Filter {
  x = 0;
  y = 0;
  constructor(public values: number[]) {}
  apply(plane: Samples, count: number) {
    const a = this.values;
    let x = this.x,
      y = this.y;
    for (let i = 0; i < count; i++) {
      const input = plane[i],
        output = input * a[0] + x;
      x = input * a[1] - output * a[3] + y;
      y = input * a[2] - output * a[4];
      plane[i] = output;
    }
    this.x = Math.abs(x) > 1e-30 ? x : 0;
    this.y = Math.abs(y) > 1e-30 ? y : 0;
  }
}

// Short linear transitions for live controls only. A fresh render always
// starts at the requested setting, including the very first sample.
class Ramp {
  value = 0;
  target = 0;
  private delta = 0;
  private remaining = 0;
  set(value: number, frames: number) {
    if (!frames) {
      this.remaining = 0;
      this.target = this.value = value;
    } else if (value !== this.target) {
      this.target = value;
      this.delta = (value - this.value) / frames;
      this.remaining = frames;
    }
  }
  next() {
    if (this.remaining) this.value = --this.remaining ? this.value + this.delta : this.target;
    return this.value;
  }
}

class Echo {
  private left: Float32Array;
  private right: Float32Array;
  private pos = 0;
  private from = 0;
  private changing = 0;
  private transition = 0;
  constructor(
    rate: number,
    private delay: number,
  ) {
    // Reserve the maximum once when the delay is activated. Changing time
    // crossfades two taps in this ring without truncating the echo history.
    const size = Math.ceil(1.5 * rate);
    this.left = new Float32Array(size);
    this.right = new Float32Array(size);
  }
  move(delay: number, transition: number) {
    if (delay === this.delay) return;
    this.from = this.delay;
    this.changing = this.transition = transition;
    this.delay = delay;
  }
  apply(l: Samples, r: Samples, n: number, mix: Ramp, feedback: number) {
    const left = this.left,
      right = this.right;
    let p = this.pos;
    for (let i = 0; i < n; i++) {
      let a = p - this.delay;
      if (a < 0) a += left.length;
      let x = left[a],
        y = right[a];
      if (this.changing) {
        let b = p - this.from;
        if (b < 0) b += left.length;
        const prior = this.changing-- / this.transition;
        x += (left[b] - x) * prior;
        y += (right[b] - y) * prior;
      }
      left[p] = l[i] + x * feedback;
      right[p] = r[i] + y * feedback;
      const wet = mix.next();
      l[i] += (x - l[i]) * wet;
      r[i] += (y - r[i]) * wet;
      if (++p === left.length) p = 0;
    }
    this.pos = p;
  }
}

// Four non-coincident delays coupled through an orthogonal Hadamard
// matrix. The gain per delay gives a common low-frequency RT60. The
// damping pole absorbs high frequencies faster and keeps feedback stable.
class Room {
  readonly lines: Float32Array[];
  readonly positions = new Uint32Array(4);
  readonly lows = new Float64Array(4);
  readonly damping: number;
  readonly gains = new Float64Array(4);
  constructor(
    private rate: number,
    decay: number,
  ) {
    this.lines = [0.0297, 0.0371, 0.0411, 0.0437].map((s) => {
      const length = Math.round(s * rate) | 1;

      return new Float32Array(length);
    });
    this.setDecay(decay);
    this.damping = 1 - Math.exp((-2 * Math.PI * 5500) / rate);
  }
  setDecay(decay: number) {
    this.lines.forEach((line, i) => (this.gains[i] = 0.5 * 10 ** ((-3 * line.length) / this.rate / decay)));
  }
  apply(l: Samples, r: Samples, n: number, mix: Ramp) {
    const lines = this.lines,
      p = this.positions,
      x = this.lows,
      g = this.gains;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < 4; j++) x[j] += this.damping * (lines[j][p[j]] - x[j]);
      const a = x[0] + x[1],
        b = x[0] - x[1],
        c = x[2] + x[3],
        d = x[2] - x[3];
      lines[0][p[0]] = 0.5 * l[i] + g[0] * (a + c);
      lines[1][p[1]] = 0.5 * r[i] + g[1] * (b + d);
      lines[2][p[2]] = 0.5 * l[i] + g[2] * (a - c);
      lines[3][p[3]] = -0.5 * r[i] + g[3] * (b - d);
      for (let j = 0; j < 4; j++) if (++p[j] === lines[j].length) p[j] = 0;
      const wet = mix.next();
      l[i] += ((b + c) * 0.5 - l[i]) * wet;
      r[i] += ((a - d) * 0.5 - r[i]) * wet;
    }
  }
}

const bypass = newStrip().fx;
export class Rack {
  private left: Filter[] = [];
  private right: Filter[] = [];
  private echo?: Echo;
  private room?: Room;
  private fx: Insert;
  private reduction = 0;
  private attack = 0;
  private release = 0;
  private knee = 0;
  private makeup = new Ramp();
  private echoMix = new Ramp();
  private roomMix = new Ramp();
  private morph = 0;
  private oldLeft: Filter[] = [];
  private oldRight: Filter[] = [];
  private a?: Samples;
  private b?: Samples;
  private readonly transition: number;

  constructor(private rate: number) {
    this.transition = Math.round(rate * 0.008);
  }

  configure(input: Insert, reset = false) {
    const fx = input.enabled ? input : bypass;
    const duration = reset ? 0 : this.transition;
    this.fx = fx;
    const bands: Band[] = [
      { type: 'highpass', enabled: !!fx.highpass, hz: fx.highpass, gain: 0, q: Math.SQRT1_2 },
      { type: 'lowShelf', enabled: true, hz: 130, gain: fx.bass, q: Math.SQRT1_2 },
      { type: 'bell', enabled: true, hz: fx.midHz, gain: fx.mid, q: 1 },
      { type: 'highShelf', enabled: true, hz: 6500, gain: fx.treble, q: Math.SQRT1_2 },
    ];
    const filters = coefficients({ kind: 'eq', phase: 'low', amount: 100, bands }, this.rate);
    const changed =
      filters.length !== this.left.length ||
      filters.some((values, i) => values.some((v, j) => v !== this.left[i].values[j]));
    if (reset || changed) {
      if (duration) {
        this.oldLeft = this.left;
        this.oldRight = this.right;
        this.a ??= new Float64Array(duration);
        this.b ??= new Float64Array(duration);
      } else this.oldLeft = this.oldRight = [];
      this.morph = duration;
      this.left = filters.map((c) => new Filter(c));
      this.right = filters.map((c) => new Filter(c));
    }
    if (reset) this.reduction = 0;
    this.attack = 1 - Math.exp(-1000 / (this.rate * fx.attack));
    this.release = 1 - Math.exp(-1000 / (this.rate * fx.release));
    this.knee = dbToGain(fx.threshold);
    this.makeup.set(dbToGain(fx.makeup), duration);
    this.echoMix.set(fx.echo * 0.01, duration);
    this.roomMix.set(fx.room * 0.01, duration);
    const delay = Math.max(1, Math.round((this.rate * fx.delayMs) / 1000));
    if (reset) this.echo = this.room = undefined;
    if (fx.echo) {
      if (!this.echo) this.echo = new Echo(this.rate, delay);
      else this.echo.move(delay, duration);
    }
    if (fx.room) {
      if (!this.room) this.room = new Room(this.rate, fx.decay);
      else this.room.setDecay(fx.decay);
    }
  }
  process(l: Samples, r: Samples, n: number) {
    const f = this.fx;
    const transitioning = Math.min(n, this.morph);
    if (transitioning) {
      for (let j = 0; j < transitioning; j++) {
        this.a[j] = l[j];
        this.b[j] = r[j];
      }
      for (let j = 0; j < this.oldLeft.length; j++) {
        this.oldLeft[j].apply(this.a, transitioning);
        this.oldRight[j].apply(this.b, transitioning);
      }
    }
    for (let j = 0; j < this.left.length; j++) {
      this.left[j].apply(l, n);
      this.right[j].apply(r, n);
    }
    for (let j = 0; j < transitioning; j++) {
      const prior = this.morph-- / this.transition;
      l[j] += (this.a[j] - l[j]) * prior;
      r[j] += (this.b[j] - r[j]) * prior;
    }
    // Link the detector, so an off-centre transient cannot move the image.
    // Zero look-ahead keeps a parallel dry bus phase-aligned.
    if (f.ratio > 1 || this.reduction > 1e-8) {
      const slope = 1 - 1 / f.ratio;
      let reduction = this.reduction;
      for (let i = 0; i < n; i++) {
        const peak = Math.max(Math.abs(l[i]), Math.abs(r[i]));
        const target = peak > this.knee ? slope * Math.log(peak / this.knee) : 0;
        reduction += (target - reduction) * (target > reduction ? this.attack : this.release);
        const gain = Math.exp(-reduction) * this.makeup.next();
        l[i] *= gain;
        r[i] *= gain;
      }
      this.reduction = reduction;
    } else if (this.makeup.value !== 1 || this.makeup.target !== 1) {
      for (let i = 0; i < n; i++) {
        const gain = this.makeup.next();
        l[i] *= gain;
        r[i] *= gain;
      }
    }
    if (this.echo) {
      this.echo.apply(l, r, n, this.echoMix, f.feedback * 0.01);
      if (!f.echo && !this.echoMix.value) this.echo = undefined;
    }
    if (this.room) {
      this.room.apply(l, r, n, this.roomMix);
      if (!f.room && !this.roomMix.value) this.room = undefined;
    }
  }
}
