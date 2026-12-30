import { coefficients } from '../processors/eq';
import { dbToGain, type Insert, type Strip } from './model';
import { applied, eqFor, insertIds, isInsertParameter, resolveInsert, type ResolvedInsert } from './rack';
import type { RackProbe } from './rackMeter';
import { InsertAutomation } from './rackMotion';
import { Resonator } from './resonator';
import { MovingEQ } from './rackFilter';

type Samples = Float64Array;

// Transposed direct form II in double precision, including the delay state.
class Filter {
  x = 0;
  y = 0;
  constructor(public values: number[]) {}
  // Keep both independent delay chains in registers. Interleaving left
  // and right lets the CPU advance one channel during the other's feedback
  // dependency without changing the order of operations on either.
  apply(other: Filter, left: Samples, right: Samples, count: number, start = 0) {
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
    for (let i = start; i < count; i++) {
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
  between(value: number, target: number, frames: number) {
    this.value = value;
    this.target = target;
    this.remaining = target === value ? 0 : frames;
    this.delta = frames ? (target - value) / frames : 0;
  }
  automate(value: number, target: number, frames: number, fade: number) {
    if (fade > 0) this.between(this.value, target, fade);
    else this.between(value, target, frames);
  }
  next() {
    const current = this.value;
    if (this.remaining) this.value = --this.remaining ? this.value + this.delta : this.target;
    return current;
  }
}

// A shared stereo delay implementation serves both the echo and the
// reverb pre-delay. Continuous time automation interpolates fractional
// samples. Manual time changes instead crossfade two taps without a pitch
// sweep. No ring allocation, reindexing or filling during a seek.
// DC-normalized, Blackman-windowed sinc. Interpolating adjacent phases
// preserves sub-sample timing during sweeps without per-sample trig. The
// table is shared by every echo and room in this audio context.
const half = 16,
  taps = 2 * half,
  phases = 128;
const kernels = new Float64Array((phases + 1) * taps);
for (let k = 0; k <= phases; k++) {
  let sum = 0;
  const from = k * taps;
  for (let i = 0; i < taps; i++) {
    const x = half - i - k / phases;
    const w = (Math.PI * x) / half;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const coeff = sinc * (0.42 + 0.5 * Math.cos(w) + 0.08 * Math.cos(2 * w));
    sum += coeff;
    kernels[from + i] = coeff;
  }
  for (let i = 0; i < taps; i++) kernels[from + i] /= sum;
}
// Store the derivative alongside each table phase. During a sweep
// the worklet reads two adjacent spans without rewriting scratch buffers.
const slopes = new Float64Array(phases * taps);
for (let i = 0; i < slopes.length; i++) slopes[i] = kernels[i + taps] - kernels[i];
class Delay {
  private fraction = -1;
  private weights = new Float64Array(taps);
  private left: Float32Array;
  private right: Float32Array;
  private pos = 0;
  private valid = 0;
  private prior = 0;
  private changing = 0;
  private transition = 0;
  private delay = new Ramp();
  l = 0;
  r = 0;
  constructor(
    readonly size: number,
    frames: number,
  ) {
    this.left = new Float32Array(size);
    this.right = new Float32Array(size);
    this.delay.set(frames, 0);
  }
  move(frames: number, transition: number) {
    if (frames === this.delay.value) return;
    if (!this.changing || this.changing < this.transition) this.prior = this.delay.value;
    this.changing = this.transition = transition;
    this.delay.set(frames, 0);
  }
  between(from: number, to: number, frames: number, transition: number) {
    // A live edit can jump between distant taps. Crossfade once, letting
    // the incoming tap follow its curve even across earlier control ticks.
    if (transition && Math.abs(this.delay.value - from) > 1e-8) this.move(from, transition);
    this.delay.between(from, to, frames);
  }
  reset() {
    this.pos = this.valid = this.changing = 0;
    this.delay.set(this.delay.target, 0);
  }
  private interpolate(a: number, f: number) {
    // Read past data only. A newly opened or reset line may have no part
    // of this window yet. Skip both the history and coefficient reads.
    const first = Math.max(0, a + half - this.valid);
    if (first >= taps) {
      this.l = this.r = 0;
      return;
    }
    const size = this.size;
    let at = this.pos - (a + half) + first;
    if (at < 0) at += size;
    const stop = Math.min(taps, first + size - at);
    const full = !first && stop === taps;
    const left = this.left,
      right = this.right,
      weight = this.weights;
    let x = 0,
      y = 0;
    // Complete windows dominate both fixed and swept delays. Four taps
    // per iteration saves loop overhead while keeping accumulation order
    // identical across ring wrap, partial windows and both stereo paths.
    if (this.fraction !== f) {
      const phase = f * phases;
      const k = Math.floor(phase),
        u = phase - k;
      if (full && (this.delay.moving || this.changing)) {
        for (let j = k * taps, end = j + taps; j < end; j += 4, at += 4) {
          const w0 = kernels[j] + u * slopes[j];
          const w1 = kernels[j + 1] + u * slopes[j + 1];
          const w2 = kernels[j + 2] + u * slopes[j + 2];
          const w3 = kernels[j + 3] + u * slopes[j + 3];
          x += w0 * left[at];
          y += w0 * right[at];
          x += w1 * left[at + 1];
          y += w1 * right[at + 1];
          x += w2 * left[at + 2];
          y += w2 * right[at + 2];
          x += w3 * left[at + 3];
          y += w3 * right[at + 3];
        }
        this.l = x;
        this.r = y;
        return;
      }
      for (let i = 0, j = k * taps; i < taps; i++, j++) weight[i] = kernels[j] + u * slopes[j];
      this.fraction = f;
    }
    if (full) {
      for (let i = 0; i < taps; i += 4, at += 4) {
        x += weight[i] * left[at];
        y += weight[i] * right[at];
        x += weight[i + 1] * left[at + 1];
        y += weight[i + 1] * right[at + 1];
        x += weight[i + 2] * left[at + 2];
        y += weight[i + 2] * right[at + 2];
        x += weight[i + 3] * left[at + 3];
        y += weight[i + 3] * right[at + 3];
      }
    } else {
      for (let i = first; i < stop; i++, at++) {
        x += weight[i] * left[at];
        y += weight[i] * right[at];
      }
      for (let i = stop, j = 0; i < taps; i++, j++) {
        x += weight[i] * left[j];
        y += weight[i] * right[j];
      }
    }
    this.l = x;
    this.r = y;
  }
  private tap(position: number, l: number, r: number) {
    const a = Math.floor(position),
      f = position - a;
    if (f && a >= half) return this.interpolate(a, f);
    let j = this.pos - a;
    if (j < 0) j += this.size;
    let x = !a ? l : this.valid >= a ? this.left[j] : 0;
    let y = !a ? r : this.valid >= a ? this.right[j] : 0;
    if (f) {
      const k = j ? j - 1 : this.size - 1;
      const b = this.valid > a ? this.left[k] : 0;
      const c = this.valid > a ? this.right[k] : 0;
      if (a < 2) {
        // At almost zero pre-delay, a centered kernel would require
        // look-ahead. Keep those two samples causal.
        x += (b - x) * f;
        y += (c - y) * f;
      } else {
        // Fifth-order, six-tap Lagrange at offsets -2..3. Coefficients
        // shared by both channels. Integer delays still use a single read.
        // Reading an old sample after a seek must always yield silence.
        const size = this.size;
        const newer = j + 1 === size ? 0 : j + 1;
        const newest = newer + 1 === size ? 0 : newer + 1;
        const older = k ? k - 1 : size - 1;
        const oldest = older ? older - 1 : size - 1;
        const u = (1 - f) * (2 - f) * (3 - f),
          v = f * (f + 1) * (f + 2);
        const a2 = (u * f * (f + 1)) / 120,
          a1 = (-u * f * (f + 2)) / 24;
        const center = (u * (f + 1) * (f + 2)) / 12,
          next = (v * (2 - f) * (3 - f)) / 12;
        const b1 = (-v * (1 - f) * (3 - f)) / 24,
          b2 = (v * (1 - f) * (2 - f)) / 120;
        x = x * center + b * next;
        y = y * center + c * next;
        if (this.valid >= a - 2) {
          x += a2 * (a === 2 ? l : this.left[newest]);
          y += a2 * (a === 2 ? r : this.right[newest]);
        }
        if (this.valid >= a - 1) {
          x += a1 * this.left[newer];
          y += a1 * this.right[newer];
        }
        if (this.valid >= a + 2) {
          x += b1 * this.left[older];
          y += b1 * this.right[older];
        }
        if (this.valid >= a + 3) {
          x += b2 * this.left[oldest];
          y += b2 * this.right[oldest];
        }
      }
    }
    this.l = x;
    this.r = y;
  }
  read(l: number, r: number) {
    const position = this.delay.next();
    // Integer taps, including zero pre-delay, are common. Keep their
    // hot path small enough for the worklet JIT to inline in the rack.
    if (!this.changing && Number.isInteger(position)) {
      const pos = this.pos - position;
      const at = pos < 0 ? pos + this.size : pos;
      this.l = !position ? l : this.valid >= position ? this.left[at] : 0;
      this.r = !position ? r : this.valid >= position ? this.right[at] : 0;
      return;
    }
    this.tap(position, l, r);
    if (!this.changing) return;
    const x = this.l,
      y = this.r;
    const t = this.changing-- / this.transition;
    this.tap(this.prior, l, r);
    this.l = x + (this.l - x) * t;
    this.r = y + (this.r - y) * t;
  }
  push(l: number, r: number) {
    this.left[this.pos] = l;
    this.right[this.pos] = r;
    if (++this.pos === this.size) this.pos = 0;
    if (this.valid < this.size) this.valid++;
  }
}

class Echo {
  readonly line: Delay;
  private quiet = 0;
  private x = 0;
  private y = 0;
  constructor(
    private rate: number,
    delay: number,
  ) {
    this.line = new Delay(Math.ceil(1.5 * rate) + half, delay);
  }
  reset() {
    this.quiet = this.x = this.y = 0;
    this.line.reset();
  }
  get ringing() {
    return this.quiet < this.line.size;
  }
  apply(l: Samples, r: Samples, start: number, end: number, mix: Ramp, fx: ResolvedInsert, gap: boolean) {
    let quiet = gap ? this.quiet : 0;
    const feedback = fx.feedback * 0.01,
      cross = fx.pingPong * 0.01;
    const line = this.line;
    const pole = fx.echoTone ? 1 - Math.exp((-2 * Math.PI * fx.echoTone) / this.rate) : 1;
    let x = this.x,
      y = this.y;
    for (let i = start; i < end; i++) {
      line.read(l[i], r[i]);
      if (pole === 1) {
        x = line.l;
        y = line.r;
      } else {
        x += pole * (line.l - x);
        y += pole * (line.r - y);
      }
      // The feedback matrix has spectral radius <= 1 over the range of
      // the crossfeed control, even with mono or opposite-polarity input.
      const a = l[i] + (x + (y - x) * cross) * feedback;
      const b = r[i] + (y + (x - y) * cross) * feedback;
      line.push(a, b);
      if (gap) quiet = Math.abs(a) + Math.abs(b) + Math.abs(x) + Math.abs(y) < 1e-30 ? quiet + 1 : 0;
      const wet = mix.next();
      l[i] += (x - l[i]) * wet;
      r[i] += (y - r[i]) * wet;
    }
    this.x = x;
    this.y = y;
    this.quiet = quiet;
  }
}

// Four non-coincident delays coupled through an orthogonal Hadamard
// matrix. The gain per delay gives a common low-frequency RT60. The
// damping pole absorbs high frequencies faster and keeps feedback stable.
class Room {
  readonly lines: Float32Array[];
  readonly positions = new Uint32Array(4);
  readonly lows = new Float64Array(4);
  readonly gains = new Float64Array(4);
  private quiet = 0;
  private decay = 0;
  private predelay?: Delay;
  private width = new Ramp();
  constructor(
    private rate: number,
    fx: ResolvedInsert,
    automated: boolean,
  ) {
    this.lines = [0.0297, 0.0371, 0.0411, 0.0437].map((s) => new Float32Array(Math.round(s * rate) | 1));
    this.configure(fx, 0, automated);
  }
  configure(fx: ResolvedInsert, transition: number, automated: boolean, defer = false) {
    const n = (fx.predelay * this.rate) / 1000;
    if (!this.predelay && (n || automated))
      this.predelay = new Delay(Math.ceil(this.rate * 0.25) + half, transition ? 0 : n);
    if (defer) return;
    this.predelay?.move(n, transition);
    this.width.set((fx.roomWidth - 100) * 0.005, transition);
    this.setDecay(fx.decay);
  }
  between(f: ResolvedInsert, g: ResolvedInsert, n: number, transition: number, fade: number) {
    this.predelay?.between((this.rate * f.predelay) / 1000, (this.rate * g.predelay) / 1000, n, transition);
    this.width.automate((f.roomWidth - 100) * 0.005, (g.roomWidth - 100) * 0.005, n, fade);
    this.setDecay(f.decay);
  }
  private setDecay(decay: number) {
    if (decay === this.decay) return;
    this.decay = decay;
    for (let i = 0; i < 4; i++) this.gains[i] = 0.5 * 10 ** ((-3 * this.lines[i].length) / this.rate / decay);
  }
  reset() {
    this.quiet = 0;
    this.predelay?.reset();
    this.width.set(this.width.target, 0);
    this.positions.fill(0);
    this.lows.fill(0);
    for (let i = 0; i < 4; i++) this.lines[i].fill(0);
  }
  get ringing() {
    return this.quiet < Math.max(this.lines[3].length, this.predelay?.size ?? 0);
  }
  apply(l: Samples, r: Samples, start: number, end: number, mix: Ramp, fx: ResolvedInsert, gap: boolean) {
    let quiet = gap ? this.quiet : 0;
    const lines = this.lines,
      p = this.positions,
      x = this.lows,
      g = this.gains;
    const damping = 1 - Math.exp((-2 * Math.PI * fx.damping) / this.rate);
    const width = this.width;
    const pre = this.predelay;
    // Keep the four short, strongly coupled feedback paths in registers.
    // Array stores within this loop otherwise force a reload on each tap.
    const line0 = lines[0],
      line1 = lines[1],
      line2 = lines[2],
      line3 = lines[3];
    let i0 = p[0],
      i1 = p[1],
      i2 = p[2],
      i3 = p[3];
    let lo0 = x[0],
      lo1 = x[1],
      lo2 = x[2],
      lo3 = x[3];
    const g0 = g[0],
      g1 = g[1],
      g2 = g[2],
      g3 = g[3];
    for (let i = start; i < end; i++) {
      let L = l[i],
        R = r[i];
      if (pre) {
        pre.read(L, R);
        pre.push(L, R);
        L = pre.l;
        R = pre.r;
      }
      lo0 += damping * (line0[i0] - lo0);
      lo1 += damping * (line1[i1] - lo1);
      lo2 += damping * (line2[i2] - lo2);
      lo3 += damping * (line3[i3] - lo3);
      const a = lo0 + lo1,
        b = lo0 - lo1,
        c = lo2 + lo3,
        d = lo2 - lo3;
      line0[i0] = 0.5 * L + g0 * (a + c);
      line1[i1] = 0.5 * R + g1 * (b + d);
      line2[i2] = 0.5 * L + g2 * (a - c);
      line3[i3] = -0.5 * R + g3 * (b - d);
      if (gap) {
        const state = Math.abs(a) + Math.abs(b) + Math.abs(c) + Math.abs(d) + Math.abs(L) + Math.abs(R);
        quiet = state + Math.abs(l[i]) + Math.abs(r[i]) < 1e-30 ? quiet + 1 : 0;
      }
      if (++i0 === line0.length) i0 = 0;
      if (++i1 === line1.length) i1 = 0;
      if (++i2 === line2.length) i2 = 0;
      if (++i3 === line3.length) i3 = 0;
      const wet = mix.next(),
        u = (b + c) * 0.5,
        v = (a - d) * 0.5,
        side = (u - v) * width.next();
      l[i] += (u + side - l[i]) * wet;
      r[i] += (v - side - r[i]) * wet;
    }
    p[0] = i0;
    p[1] = i1;
    p[2] = i2;
    p[3] = i3;
    x[0] = lo0;
    x[1] = lo1;
    x[2] = lo2;
    x[3] = lo3;
    this.quiet = quiet;
  }
}

const dbUnit = Math.LN10 / 20;
const compMix = (f: ResolvedInsert) => (f.enabled && f.compressorOn ? f.blend * 0.01 : 0);
const echoMix = (f: ResolvedInsert) => (f.enabled && f.echoOn ? f.echo * 0.01 : 0);
const resonantMix = (f: ResolvedInsert) => (f.enabled && f.resonatorOn ? f.resonance * 0.01 : 0);
const roomMix = (f: ResolvedInsert) => (f.enabled && f.reverbOn ? f.room * 0.01 : 0);
const delayTime = (f: ResolvedInsert, rate: number) => Math.max(1, (f.delayMs * rate) / 1000);
export function hasInsert(f: Insert, curves?: Strip['curves']) {
  if (curves) for (const key in curves) if (curves[key]?.length && isInsertParameter(key)) return true;
  for (let i = 0; i < insertIds.length; i++) if (applied(f, insertIds[i])) return true;
  return false;
}

export class Rack {
  private left: Filter[] = [];
  private right: Filter[] = [];
  private echo?: Echo;
  private room?: Room;
  private resonator?: Resonator;
  private resonantMix = new Ramp();
  private fx: ResolvedInsert;
  private active = false;
  private reduction = 0;
  private attack = 0;
  private release = 0;
  private threshold = 0;
  private knee = 0;
  private engage = 0;
  private makeup = new Ramp();
  private blend = new Ramp();
  private echoMix = new Ramp();
  private roomMix = new Ramp();
  private morph = 0;
  private oldLeft: Filter[] = [];
  private oldRight: Filter[] = [];
  private a?: Samples;
  private b?: Samples;
  private readonly transition: number;
  private motion?: InsertAutomation;
  private movingEQ?: MovingEQ;
  private priorEQ?: MovingEQ;
  private handoff?: { fx: ResolvedInsert; moving: boolean; through?: number; fade?: InsertAutomation['fade'] };
  private goal?: ResolvedInsert;
  private next = -Infinity;
  probe?: RackProbe;
  get observing() {
    return !!this.probe;
  }

  constructor(readonly rate: number) {
    this.transition = Math.round(rate * 0.008);
  }

  reset() {
    this.handoff = undefined;
    this.priorEQ = undefined;
    this.morph = 0;
    this.next = -Infinity;
    this.reduction = 0;
    this.movingEQ?.reset();
    for (let i = 0; i < this.left.length; i++) {
      this.left[i].x = this.left[i].y = this.right[i].x = this.right[i].y = 0;
    }
    this.makeup.set(this.makeup.target, 0);
    this.blend.set(this.blend.target, 0);
    this.echoMix.set(this.echoMix.target, 0);
    this.roomMix.set(this.roomMix.target, 0);
    this.resonantMix.set(this.resonantMix.target, 0);
    if (!this.resonantMix.target && !this.motion?.resonator) this.resonator = undefined;
    this.resonator?.reset();
    if (!this.echoMix.target && !this.motion?.echo) this.echo = undefined;
    if (!this.roomMix.target && !this.motion?.reverb) this.room = undefined;
    this.echo?.reset();
    this.room?.reset();
    return this.active;
  }
  private configureEQ(f: ResolvedInsert, duration: number, curves?: Strip['curves']) {
    const moving = !!this.motion?.eq;
    if (moving && duration && this.morph === duration && this.priorEQ) {
      // A removal and undo in one quantum never played the interim bank.
      this.movingEQ = this.priorEQ;
      this.priorEQ = undefined;
      this.left = this.right = [];
      this.morph = 0;
    }
    if (moving && this.movingEQ && duration) {
      this.movingEQ.configure(curves);
      return;
    }
    const filters = !moving && applied(f, 'eq') ? coefficients(eqFor(f), this.rate) : [];
    const changed =
      moving ||
      !!this.movingEQ ||
      filters.length !== this.left.length ||
      filters.some((values, i) => values.some((v, j) => v !== this.left[i].values[j]));
    if (duration && !changed) return;
    // Entering or leaving automation changes the filter implementation.
    // Keep the outgoing bank audible until the incoming bank has warmed.
    if (duration && this.morph !== duration) {
      this.priorEQ = this.movingEQ;
      this.priorEQ?.hold();
      this.oldLeft = this.left;
      this.oldRight = this.right;
      this.a ??= new Float64Array(duration);
      this.b ??= new Float64Array(duration);
    } else if (!duration) {
      this.oldLeft = this.oldRight = [];
      this.priorEQ = undefined;
    }
    this.morph = duration;
    this.left = filters.map((c) => new Filter(c));
    this.right = filters.map((c) => new Filter(c));
    this.movingEQ = moving ? new MovingEQ() : undefined;
    this.movingEQ?.configure(curves);
    if (!moving) this.priorEQ?.transfer(f, this.rate, this.left, this.right, false);
  }
  private dynamics(f: ResolvedInsert) {
    this.attack = 1 - Math.exp(-1000 / (this.rate * f.attack));
    this.release = 1 - Math.exp(-1000 / (this.rate * f.release));
    this.threshold = dbToGain(f.threshold);
    this.knee = f.knee * dbUnit * 0.5;
    this.engage = this.threshold * Math.exp(-this.knee);
  }
  configure(input: Insert, reset = false, curves?: Strip['curves']) {
    const duration = reset ? 0 : this.transition;
    // Capture the outgoing controls at the end of the last processed
    // block. Several edits before the next callback share that origin.
    this.active = hasInsert(input, curves);
    const motion = curves && this.active ? new InsertAutomation(curves, this.rate) : undefined;
    if (reset) this.handoff = undefined;
    else if (this.fx && !this.handoff) {
      const through = this.motion?.through;
      if (this.motion && Number.isFinite(this.next)) this.motion.segment(this.next, this.fx, this.goal, true);
      this.handoff = { fx: this.fx, moving: !!this.movingEQ, through, fade: this.motion?.fade };
    }
    const f = resolveInsert(input);
    this.motion = motion?.active ? motion : undefined;
    this.goal = this.motion ? { ...f } : undefined;
    this.next = -Infinity;
    this.configureEQ(f, duration, curves);
    this.fx = f;
    if (reset) {
      this.reduction = 0;
      this.movingEQ?.reset();
      this.echo = this.room = this.resonator = undefined;
    }
    this.dynamics(f);
    this.makeup.set(dbToGain(f.makeup), duration);
    this.blend.set(compMix(f), duration);
    this.echoMix.set(echoMix(f), duration);
    this.roomMix.set(roomMix(f), duration);
    this.resonantMix.set(resonantMix(f), duration);
    if (this.resonantMix.target || this.motion?.wetResonator || (this.motion?.resonator && f.resonance)) {
      const opening = !this.resonator;
      this.resonator ??= new Resonator(this.rate);
      if (opening || !this.motion?.resonator || !this.handoff) this.resonator.configure(f, opening ? 0 : duration);
    }
    if (this.echoMix.target || this.motion?.wetDelay || (this.motion?.echo && f.echo)) {
      const delay = delayTime(f, this.rate);
      if (!this.echo) this.echo = new Echo(this.rate, delay);
      else if (!this.motion?.echo || !this.handoff) this.echo.line.move(delay, duration);
    }
    if (this.roomMix.target || this.motion?.wetRoom || (this.motion?.reverb && f.room)) {
      const preDelayMoves = !!curves?.['fx.predelay']?.length;
      if (!this.room) this.room = new Room(this.rate, f, preDelayMoves);
      else this.room.configure(f, duration, preDelayMoves, !!this.motion?.reverb && !!this.handoff);
    }
  }

  // Called only during gaps in a lane. Sleep once all filters, controls
  // and delay lines have drained, never at an arbitrary timeout.
  get ringing() {
    if (
      this.echo?.ringing ||
      this.room?.ringing ||
      this.resonator?.ringing ||
      this.resonantMix.moving ||
      this.movingEQ?.ringing ||
      this.morph ||
      this.makeup.moving ||
      this.blend.moving ||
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
  private filter(l: Samples, r: Samples, start: number, end: number) {
    const transitioning = Math.min(end - start, this.morph);
    if (transitioning) {
      for (let j = 0; j < transitioning; j++) {
        this.a[j] = l[start + j];
        this.b[j] = r[start + j];
      }
      if (this.priorEQ) this.priorEQ.apply(this.a, this.b, 0, transitioning);
      else
        for (let j = 0; j < this.oldLeft.length; j++)
          this.oldLeft[j].apply(this.oldRight[j], this.a, this.b, transitioning);
    }
    if (this.movingEQ) this.movingEQ.apply(l, r, start, end);
    else for (let j = 0; j < this.left.length; j++) this.left[j].apply(this.right[j], l, r, end, start);
    for (let j = 0; j < transitioning; j++) {
      const prior = this.morph-- / this.transition;
      l[start + j] += (this.a[j] - l[start + j]) * prior;
      r[start + j] += (this.b[j] - r[start + j]) * prior;
    }
    if (transitioning && !this.morph) this.priorEQ = undefined;
  }

  // A stereo-linked, feed-forward detector. Use natural log gain in the
  // envelope. A quadratic knee joins the two straight dB slopes with a
  // continuous first derivative. No look-ahead or delay on parallel paths.
  private compress(l: Samples, r: Samples, start: number, end: number) {
    const f = this.fx;
    const makeup = this.makeup,
      blend = this.blend;
    if (!blend.target && !blend.value) {
      this.reduction = 0;
      makeup.set(makeup.target, 0);
      return;
    }
    if (f.ratio > 1 || this.reduction > 1e-8) {
      const slope = 1 - 1 / f.ratio;
      let reduction = this.reduction;
      const knee = this.knee;
      const full = blend.value === 1 && !blend.moving;
      for (let i = start; i < end; i++) {
        const peak = Math.max(Math.abs(l[i]), Math.abs(r[i]));
        let target = 0;
        if (peak > this.engage) {
          const x = Math.log(peak / this.threshold);
          target = slope * (knee && x < knee ? ((x + knee) * (x + knee)) / (4 * knee) : x);
        }
        reduction += (target - reduction) * (target > reduction ? this.attack : this.release);
        const gain = Math.exp(-reduction) * makeup.next();
        const amount = full ? gain : 1 + (gain - 1) * blend.next();
        l[i] *= amount;
        r[i] *= amount;
      }
      this.reduction = reduction;
    } else {
      this.reduction = 0;
      if (makeup.value !== 1 || makeup.target !== 1 || blend.moving) {
        for (let i = start; i < end; i++) {
          const gain = makeup.next(),
            wet = blend.next();
          const value = wet === 1 ? gain : 1 + (gain - 1) * wet;
          l[i] *= value;
          r[i] *= value;
        }
      }
    }
  }

  private run(l: Samples, r: Samples, start: number, end: number, gap: boolean) {
    const probe = this.probe,
      order = this.fx.order;
    for (let k = 0; k < order.length; k++) {
      const id = order[k],
        watch = probe?.target.insert === id;
      if (watch) probe.capture(l, r, start, end, false);
      switch (id) {
        case 'eq':
          this.filter(l, r, start, end);
          break;
        case 'compressor':
          this.compress(l, r, start, end);
          break;
        case 'echo':
          if (this.echo) {
            this.echo.apply(l, r, start, end, this.echoMix, this.fx, gap);
            if (!this.echoMix.target && !this.echoMix.value && !this.motion?.echo) this.echo = undefined;
          }
          break;
        case 'resonator':
          if (this.resonator) {
            this.resonator.apply(l, r, start, end, this.resonantMix);
            if (!this.resonantMix.target && !this.resonantMix.value && !this.motion?.resonator)
              this.resonator = undefined;
          }
          break;
        case 'reverb':
          if (this.room) {
            this.room.apply(l, r, start, end, this.roomMix, this.fx, gap);
            if (!this.roomMix.target && !this.roomMix.value && !this.motion?.reverb) this.room = undefined;
          }
          break;
      }
      if (watch)
        probe.capture(
          l,
          r,
          start,
          end,
          true,
          id === 'compressor' ? this.reduction / dbUnit : 0,
          this.motion ? this.fx : undefined,
        );
    }
  }
  private move(frame: number) {
    const f = this.fx,
      to = this.goal,
      m = this.motion;
    const live = this.handoff;
    if (live) {
      this.handoff = undefined;
      m.retarget(frame, live.fx, f, to);
      if (live.fade) for (const id of insertIds) m.fade[id] = Math.max(m.fade[id], live.fade[id]);
      // A new filter bank already crossfades from the outgoing one.
      if (!live.moving) m.fade.eq = 0;
    }
    const n = m.segment(frame, f, to, !!live || this.next === frame);
    // A new revision can arrive partway through a 32-frame ramp. When
    // the next knot is unchanged, finish interpolating the coefficients
    // from the rendered values instead of redesigning them mid-sweep.
    const remainder = live?.through === m.through ? n : 0;
    const eqFade = m.fade.eq > frame ? m.fade.eq - frame : live?.moving ? remainder : 0;
    this.movingEQ?.segment(f, to, this.rate, n, eqFade, this.next === frame);
    if (live && !live.moving && this.movingEQ && this.morph === this.transition)
      this.movingEQ.transfer(live.fx, this.rate, this.oldLeft, this.oldRight, true);
    if (m.compressor) {
      this.dynamics(f);
      this.makeup.automate(
        dbToGain(f.makeup),
        dbToGain(to.makeup),
        n,
        m.fade.compressor > frame ? m.fade.compressor - frame : remainder,
      );
      this.blend.automate(compMix(f), compMix(to), n, m.fade.compressor - frame);
    }
    if (m.echo && this.echo) {
      this.echoMix.automate(echoMix(f), echoMix(to), n, m.fade.echo - frame);
      this.echo.line.between(
        (f.delayMs * this.rate) / 1000,
        (to.delayMs * this.rate) / 1000,
        n,
        live ? this.transition : 0,
      );
    }
    if (m.resonator && this.resonator) {
      const fade = m.fade.resonator - frame;
      this.resonantMix.automate(resonantMix(f), resonantMix(to), n, fade);
      // At a seek the initial frequency must be exact. On a live edit,
      // always depart from the actual pole reached in the previous block.
      if (fade <= 0 && !remainder) this.resonator.configure(f, 0);
      this.resonator.configure(to, fade > 0 ? fade : n);
    }
    if (m.reverb && this.room) {
      this.roomMix.automate(roomMix(f), roomMix(to), n, m.fade.reverb - frame);
      this.room.between(f, to, n, live ? this.transition : 0, m.fade.reverb - frame);
    }
  }
  process(l: Samples, r: Samples, n: number, gap = false, time = 0) {
    if (!this.motion) {
      this.handoff = undefined;
      this.run(l, r, 0, n, gap);
      return;
    }
    let frame = time;
    const stop = time + n;
    while (frame < stop) {
      if (this.next !== frame || frame >= this.motion.through) this.move(frame);
      this.next = Math.min(stop, this.motion.through);
      this.run(l, r, frame - time, this.next - time, gap);
      frame = this.next;
    }
  }
}
