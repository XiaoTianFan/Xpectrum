import { coefficients, type Band } from '../processors/eq';
import { dbToGain, newStrip, type Insert } from './model';

type Samples = Float64Array;

// Transposed direct form II in double precision, including the delay state.
class Filter {
  x = 0;
  y = 0;
  constructor(public values: number[]) {}
  // Keep both independent delay chains in registers. Interleaving left
  // and right lets the CPU advance one channel during the other's feedback
  // dependency without changing the order of operations on either.
  apply(other: Filter, left: Samples, right: Samples, count: number) {
    const coeff = this.values,
      a = coeff[0],
      b = coeff[1],
      c = coeff[2],
      d = coeff[3],
      e = coeff[4];
    let x = this.x,
      y = this.y,
      u = other.x,
      v = other.y;
    for (let i = 0; i < count; i++) {
      const l = left[i],
        r = right[i];
      const lo = l * a + x,
        ro = r * a + u;
      x = l * b - lo * d + y;
      u = r * b - ro * d + v;
      y = l * c - lo * e;
      v = r * c - ro * e;
      left[i] = lo;
      right[i] = ro;
    }
    this.x = Math.abs(x) > 1e-30 ? x : 0;
    this.y = Math.abs(y) > 1e-30 ? y : 0;
    other.x = Math.abs(u) > 1e-30 ? u : 0;
    other.y = Math.abs(v) > 1e-30 ? v : 0;
  }
}

// Short linear transitions for live controls only. A fresh render always
// starts at the requested setting, including the very first sample.
class Ramp {
  value = 0;
  target = 0;
  private delta = 0;
  private remaining = 0;
  get moving() {
    return this.remaining > 0;
  }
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
  private valid = 0;
  private quiet = 0;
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
  reset(delay: number) {
    // Invalidate the old ring in constant time. A scrub can emit many
    // seeks in one callback, each with seconds of stereo delay per lane.
    this.pos = this.valid = this.changing = this.quiet = 0;
    this.delay = delay;
  }
  get ringing() {
    return this.changing || this.quiet < this.left.length;
  }
  apply(l: Samples, r: Samples, n: number, mix: Ramp, feedback: number, gap: boolean) {
    const left = this.left,
      right = this.right;
    let quiet = gap ? this.quiet : 0;
    let p = this.pos,
      valid = this.valid;
    for (let i = 0; i < n; i++) {
      let a = p - this.delay;
      if (a < 0) a += left.length;
      let x = valid >= this.delay ? left[a] : 0,
        y = valid >= this.delay ? right[a] : 0;
      if (this.changing) {
        let b = p - this.from;
        if (b < 0) b += left.length;
        const prior = this.changing-- / this.transition;
        x += ((valid >= this.from ? left[b] : 0) - x) * prior;
        y += ((valid >= this.from ? right[b] : 0) - y) * prior;
      }
      left[p] = l[i] + x * feedback;
      right[p] = r[i] + y * feedback;
      // A silent output block does not mean the ring is empty. Keep
      // history even for the longest selectable delay before idling.
      if (gap) quiet = Math.abs(left[p]) + Math.abs(right[p]) < 1e-30 ? quiet + 1 : 0;
      const wet = mix.next();
      l[i] += (x - l[i]) * wet;
      r[i] += (y - r[i]) * wet;
      if (++p === left.length) p = 0;
      valid++;
    }
    this.pos = p;
    this.quiet = quiet;
    this.valid = Math.min(valid, left.length);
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
  private quiet = 0;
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
  reset() {
    this.quiet = 0;
    this.positions.fill(0);
    this.lows.fill(0);
    for (let i = 0; i < 4; i++) this.lines[i].fill(0);
  }
  get ringing() {
    return this.quiet < this.lines[3].length;
  }
  apply(l: Samples, r: Samples, n: number, mix: Ramp, gap: boolean) {
    let quiet = gap ? this.quiet : 0;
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
      if (gap) {
        const state = Math.abs(a) + Math.abs(b) + Math.abs(c) + Math.abs(d);
        quiet = state + Math.abs(l[i]) + Math.abs(r[i]) < 1e-30 ? quiet + 1 : 0;
      }
      for (let j = 0; j < 4; j++) if (++p[j] === lines[j].length) p[j] = 0;
      const wet = mix.next();
      l[i] += ((b + c) * 0.5 - l[i]) * wet;
      r[i] += ((a - d) * 0.5 - r[i]) * wet;
    }
    this.quiet = quiet;
  }
}

const bypass = newStrip().fx;
export const hasInsert = (f: Insert) =>
  !!(f.enabled && (f.highpass || f.bass || f.mid || f.treble || f.ratio > 1 || f.makeup || f.room || f.echo));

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

  reset() {
    const fx = this.fx;
    this.morph = 0;
    this.reduction = 0;
    for (let i = 0; i < this.left.length; i++) {
      this.left[i].x = this.left[i].y = this.right[i].x = this.right[i].y = 0;
    }
    this.makeup.set(this.makeup.target, 0);
    this.echoMix.set(this.echoMix.target, 0);
    this.roomMix.set(this.roomMix.target, 0);
    if (fx.echo) this.echo.reset(Math.max(1, Math.round((this.rate * fx.delayMs) / 1000)));
    else this.echo = undefined;
    if (fx.room) this.room.reset();
    else this.room = undefined;
    return hasInsert(fx);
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
  // Called only during gaps in a lane. Sleep once all filters, controls
  // and delay lines have drained, never at an arbitrary timeout. The
  // residual cutoff matches the biquad's denormal guard (−600 dB).
  get ringing() {
    if (
      this.echo?.ringing ||
      this.room?.ringing ||
      this.morph ||
      this.makeup.moving ||
      this.echoMix.moving ||
      this.roomMix.moving ||
      this.reduction > 1e-30
    )
      return true;
    for (let i = 0; i < this.left.length; i++) {
      if (this.left[i].x || this.left[i].y || this.right[i].x || this.right[i].y) return true;
    }
    return false;
  }
  process(l: Samples, r: Samples, n: number, gap = false) {
    const f = this.fx;
    const transitioning = Math.min(n, this.morph);
    if (transitioning) {
      for (let j = 0; j < transitioning; j++) {
        this.a[j] = l[j];
        this.b[j] = r[j];
      }
      for (let j = 0; j < this.oldLeft.length; j++) {
        this.oldLeft[j].apply(this.oldRight[j], this.a, this.b, transitioning);
      }
    }
    for (let j = 0; j < this.left.length; j++) {
      this.left[j].apply(this.right[j], l, r, n);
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
      this.echo.apply(l, r, n, this.echoMix, f.feedback * 0.01, gap);
      if (!f.echo && !this.echoMix.value) this.echo = undefined;
    }
    if (this.room) {
      this.room.apply(l, r, n, this.roomMix, gap);
      if (!f.room && !this.roomMix.value) this.room = undefined;
    }
  }
}
