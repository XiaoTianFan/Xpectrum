import type { Expression, MidiGesture } from './instrument';
import { clamp } from './model';
import { noteRange, playbackStep, type SampleSource, type SamplerPatch } from './sampler';
import { SampleReader } from './sampleReader';
import { tick, travel, type SampleMotion } from './samplerTravel';

export type Zone = ReturnType<typeof noteRange>;

const tau = 2 * Math.PI;
// A sampler voice traverses its own half-open region. In reverse it
// traverses the same logical coordinates with a mirrored read pointer.
export class SamplerVoice {
  active = false;
  id = '';
  live = false;
  channel?: number;
  pitch = 0;
  group = 0;
  age = 0;
  hold = 0;
  tailL = 0;
  tailR = 0;
  private zone: Zone;
  private snapshot = {} as Zone;
  private gated = false;
  onset = 0;
  get cut() {
    return this.zone.index;
  }
  private reader = new SampleReader();
  private velocity = 0;
  private pos = 0;
  private speed = 1;
  private lo = 0;
  private hi = 0;
  private loop = 0;
  private fade = 0;
  private dir = 1;
  private expr?: Expression[];
  private nextExpr = 0;
  private bend = 0;
  private modulation = 0;
  private glide = 0;
  private origin = 0;
  private gain = 0;
  private slope = 0;
  private balanceL = 1;
  private balanceR = 1;
  private balanceStepL = 0;
  private balanceStepR = 0;
  private width = 0.5;
  private widthStep = 0;
  private filter: SamplerPatch['filter'] = 'off';
  private blend = 0;
  private dry = 1;
  private lp = 0;
  private bp = 0;
  private dryStep = 0;
  private lpStep = 0;
  private bpStep = 0;
  private drive = 1;
  private phase = 0;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private k = 0;
  private s1 = 0;
  private s2 = 0;
  private t1 = 0;
  private t2 = 0;
  private countdown = 0;
  constructor(private rate: number) {}
  position() {
    const z = this.zone;
    const frame = Math.floor(this.pos);
    return z.reverse ? z.end - 1 - frame : z.start + frame;
  }
  stop() {
    this.active = false;
    this.expr = undefined;
    this.tailL = this.tailR = 0;
  }
  control(event: MidiGesture) {
    this.bend = event.bend ?? 0;
    this.modulation = (event.modulation ?? 0) / 127;
    this.countdown = 0;
  }
  off() {
    if (this.gated && this.age < this.hold) {
      this.hold = this.age;
      this.countdown = 0;
    }
  }
  // A new key in the same choke group or a stolen voice releases over
  // the mixer's short residual ramp. Never restart from a nonzero edge.
  priority() {
    return this.age + (this.age >= this.hold ? 1e10 : 0);
  }
  begin(
    s: SampleSource,
    p: SamplerPatch,
    zone: Zone,
    id: string,
    pitch: number,
    velocity: number,
    hold: number,
    age: number,
    previous: number,
    start: number,
    expr?: Expression[],
    live?: MidiGesture,
    motion?: SampleMotion,
  ) {
    this.active = true;
    this.onset = start;
    this.live = !!live;
    this.id = id;
    this.pitch = pitch;
    this.channel = live?.channel;
    this.velocity = velocity / 127;
    this.age = age;
    this.hold = p.trigger === 'gate' ? hold : Infinity;
    this.origin = hold;
    this.bend = live?.bend ?? 0;
    this.modulation = (live?.modulation ?? 0) / 127;
    this.expr = expr;
    this.nextExpr = 0;
    const frame = age > 0 ? Math.round(start * this.rate + 1e-5) : 0;
    const initial = age > 0 && motion?.active ? motion.at(frame, this.rate) : p;
    this.glide =
      p.mode !== 'slices' && initial.glide && p.voices === 1 && previous >= 0
        ? (previous - pitch) * initial.tracking * 0.01
        : 0;
    this.phase = ((age * p.rate) / this.rate) % 1;
    this.dir = 1;
    this.tailL = this.tailR = this.s1 = this.s2 = this.t1 = this.t2 = 0;
    this.pos = 0;
    this.map(p, zone);
    const length = zone.end - zone.start;
    let fraction = initial.startMod * 0.01;
    if (initial.scatter) {
      // Stable across an offline render, reload and printing to MIDI.
      let seed = (Math.round(start * 1000) ^ Math.imul(velocity * 131 + pitch, 0x21f0aaad)) >>> 0;
      seed = Math.imul(seed ^ (seed >>> 16), 0x735a2d97);
      fraction += ((seed >>> 0) / 4294967296) * initial.scatter * 0.01;
    }
    this.pos = Math.min(fraction, 0.99) * Math.max(0, (this.loop ? this.hi : length) - 1);
    this.gain = 0;
    this.speed = 0;
    if (age > 0 && (expr?.length || p.vibrato || this.glide || motion?.active)) {
      const { frames, since } = travel(
        p,
        zone,
        pitch,
        this.rate,
        age,
        this.hold,
        hold,
        this.glide,
        expr,
        motion,
        frame,
      );
      this.age = age - since;
      const atTick = motion?.active ? motion.at(frame + this.age, this.rate) : p;
      this.prepare(s, atTick, true);
      this.age = age;
      this.countdown = Math.max(0, this.countdown - since);
      this.gain += since * this.slope;
      this.pos += (frames * s.rate) / this.rate;
    } else {
      this.prepare(s, p, true);
      if (age > 0) this.pos += age * this.speed;
    }
    if (age > 0) {
      if (this.loop) this.wrap();
      if (this.pos >= length || age >= this.hold + p.release * 0.001 * this.rate) this.stop();
    }
  }
  map(p: SamplerPatch, z: Zone) {
    // The mapping can be scratch storage reused by the very next note.
    this.zone = Object.assign(this.snapshot, z);
    this.gated = p.trigger === 'gate';
    this.group = z.region?.group ?? 0;
    const length = z.end - z.start;
    const loopIn = z.region ? 0 : p.loopIn - z.start,
      loopOut = z.region ? length : p.loopOut - z.start;
    this.lo = z.reverse ? length - loopOut : loopIn;
    this.hi = z.reverse ? length - loopIn : loopOut;
    const span = this.hi - this.lo;
    this.loop = p.trigger === 'gate' && span >= 2 ? (p.loop === 'forward' ? 1 : p.loop === 'bounce' ? 2 : 0) : 0;
    this.countdown = 0;
    if (this.loop !== 2 || this.pos < this.lo) this.dir = 1;
    if (this.loop && this.pos >= this.hi) {
      this.fade = 0;
      this.wrap();
    }
    if (this.pos >= length) this.stop();
  }
  private wrap() {
    if (this.loop === 1) {
      if (this.pos >= this.hi) {
        const begin = this.lo + this.fade;
        this.pos = begin + ((this.pos - this.hi) % (this.hi - begin));
      }
    } else {
      const span = this.hi - 1 - this.lo;
      if (this.dir === 1 ? this.pos <= this.hi - 1 : this.pos >= this.lo) return;
      const distance = this.dir === 1 ? this.pos - this.lo : 2 * span + this.lo - this.pos;
      const phase = distance % (2 * span);
      this.dir = phase < span ? 1 : -1;
      this.pos = this.lo + (phase < span ? phase : 2 * span - phase);
    }
  }
  private amplitude(p: SamplerPatch, age: number) {
    const t = (Math.min(age, this.hold) * 1000) / this.rate;
    const env =
      t < p.attack
        ? t / p.attack
        : p.sustain * 0.01 + (1 - p.sustain * 0.01) * Math.max(0, 1 - (t - p.attack) / p.decay) ** 2;
    if (age <= this.hold) return env;
    const remaining = Math.max(0, 1 - ((age - this.hold) * 1000) / (p.release * this.rate));
    return env * remaining * remaining;
  }
  private prepare(s: SampleSource, p: SamplerPatch, first = false) {
    const z = this.zone,
      r = z.region;
    let n = tick;
    const expr = this.expr;
    if (expr) {
      while (this.nextExpr < expr.length) {
        const e = expr[this.nextExpr],
          at = Math.round(e.at * this.origin);
        if (at > this.age) {
          n = Math.min(n, at - this.age);
          break;
        }
        this.bend = e.bend;
        this.modulation = e.modulation / 127;
        this.nextExpr++;
      }
    }
    const attack = Math.round(this.rate * p.attack * 0.001);
    if (attack > this.age) n = Math.min(n, attack - this.age);
    if (this.hold > this.age) n = Math.min(n, this.hold - this.age);
    this.countdown = n;
    this.phase = (this.age * p.rate) / this.rate;
    const osc = p.vibrato || p.tremolo || p.sweep || this.modulation ? Math.sin(tau * this.phase) : 0;
    const offset = this.glide && p.glide ? this.glide * Math.max(0, 1 - this.age / (p.glide * 0.001 * this.rate)) : 0;
    const pitch =
      z.adjustment +
      (p.mode === 'slices' ? 0 : (this.pitch - z.root) * p.tracking * 0.01) +
      p.tune +
      p.fine * 0.01 +
      this.bend +
      offset +
      (p.vibrato + p.wheel * this.modulation) * 0.01 * osc;
    this.speed = (playbackStep(pitch) * s.rate) / this.rate;
    this.reader.setup(s, z.start, z.end, this.speed);
    this.fade = this.loop === 1 ? Math.min((this.hi - this.lo) * 0.5, p.crossfade * 0.001 * s.rate) : 0;
    const pan = clamp(p.pan + (r?.pan ?? 0), -100, 100) * Math.PI * 0.005;
    const balanceL = pan > 0 ? Math.cos(pan) : 1;
    const balanceR = pan < 0 ? Math.cos(pan) : 1;
    if (first) {
      this.balanceL = balanceL;
      this.balanceR = balanceR;
      this.width = p.width * 0.005;
    }
    this.balanceStepL = (balanceL - this.balanceL) / n;
    this.balanceStepR = (balanceR - this.balanceR) / n;
    this.widthStep = (p.width * 0.005 - this.width) / n;
    const g =
      10 ** ((p.gain + (r?.gain ?? 0)) / 20) *
      (1 - (1 - this.velocity) * p.sensitivity * 0.01) *
      (1 - (1 - osc) * p.tremolo * 0.005);
    const env = this.amplitude(p, this.age);
    if (first) this.gain = g * env;
    this.slope = (this.amplitude(p, this.age + n) * g - this.gain) / n;
    this.drive = p.drive ? 10 ** (p.drive / 20) : 1;
    if (first || p.filter !== this.filter) {
      // A state-variable filter produces all three outputs together.
      // Crossfade their weights, not the cutoff or the filter state.
      // Retargeting mid-transition starts from exactly the current mix.
      const previous = this.filter;
      this.filter = p.filter;
      const dry = +(p.filter === 'off' || p.filter === 'high');
      const lp = p.filter === 'low' ? 1 : p.filter === 'high' ? -1 : 0;
      const bp = p.filter === 'band' ? 1 : p.filter === 'high' ? -1 / p.resonance : 0;
      if (first) {
        this.blend = 0;
        this.dry = dry;
        this.lp = lp;
        this.bp = bp;
      } else {
        if (!this.blend && previous === 'off') this.s1 = this.s2 = this.t1 = this.t2 = 0;
        if (!this.blend && previous === 'high') this.bp = -this.k;
        const length = (this.blend = Math.max(8, Math.round(this.rate * 0.002)));
        this.dryStep = (dry - this.dry) / length;
        this.lpStep = (lp - this.lp) / length;
        this.bpStep = (bp - this.bp) / length;
      }
    }
    if (p.filter !== 'off' || this.blend) {
      // Topology-preserving state-variable filter. Coefficients stay
      // stable with fast cutoff modulation and high resonance.
      const hz = clamp(p.cutoff * 2 ** (p.envelope * env + p.sweep * osc), 16, this.rate * 0.465);
      const w = Math.tan((Math.PI * hz) / this.rate);
      this.k = 1 / p.resonance;
      this.a1 = 1 / (1 + w * (w + this.k));
      this.a2 = w * this.a1;
      this.a3 = w * this.a2;
    }
  }
  write(s: SampleSource, p: SamplerPatch, left: Float64Array, right: Float64Array, from: number, n: number) {
    const reader = this.reader,
      z = this.zone,
      length = z.end - z.start,
      end = from + n;
    const release = this.hold + Math.round(p.release * 0.001 * this.rate);
    const drive = p.drive !== 0;
    let i = from;
    while (i < end) {
      if (this.age >= release || this.pos >= length) {
        this.stop();
        break;
      }
      if (!this.countdown) this.prepare(s, p);
      const filter = this.filter;
      const count = Math.min(end - i, this.countdown, release - this.age);
      const stop = i + count;
      this.countdown -= count;
      this.age += count;
      const fadeSamples = p.fade * 0.001 * this.rate * this.speed;
      for (; i < stop; i++) {
        const at = z.reverse ? z.end - 1 - this.pos : z.start + this.pos;
        reader.read(at);
        let l = reader.left,
          r = reader.right;
        if (this.fade && this.pos > this.hi - this.fade) {
          const offset = this.pos + this.fade - this.hi;
          const other = this.lo + offset;
          reader.read(z.reverse ? z.end - 1 - other : z.start + other);
          // Complementary smoothstep windows keep a correlated loop
          // at unity gain through both joins.
          const t = offset / this.fade,
            g = t * t * (3 - 2 * t);
          l += g * (reader.left - l);
          r += g * (reader.right - r);
        }
        if (drive) {
          l = Math.tanh(l * this.drive);
          r = Math.tanh(r * this.drive);
        }
        if (filter !== 'off' || this.blend) {
          const v = l - this.s2,
            u = this.a1 * this.s1 + this.a2 * v,
            y = this.s2 + this.a2 * this.s1 + this.a3 * v;
          this.s1 = 2 * u - this.s1;
          this.s2 = 2 * y - this.s2;
          const f = r - this.t2,
            g = this.a1 * this.t1 + this.a2 * f,
            b = this.t2 + this.a2 * this.t1 + this.a3 * f;
          this.t1 = 2 * g - this.t1;
          this.t2 = 2 * b - this.t2;
          if (this.blend) {
            l = l * this.dry + this.bp * u + this.lp * y;
            r = r * this.dry + this.bp * g + this.lp * b;
            this.dry += this.dryStep;
            this.lp += this.lpStep;
            this.bp += this.bpStep;
            this.blend--;
          } else {
            l = filter === 'low' ? y : filter === 'high' ? l - this.k * u - y : u;
            r = filter === 'low' ? b : filter === 'high' ? r - this.k * g - b : g;
          }
        }
        if (this.width !== 0.5) {
          const mid = (l + r) * 0.5,
            side = (l - r) * this.width;
          l = mid + side;
          r = mid - side;
        }
        const gain =
          !this.loop && fadeSamples > length - this.pos ? (this.gain * (length - this.pos)) / fadeSamples : this.gain;
        left[i] += this.tailL = l * gain * this.balanceL;
        right[i] += this.tailR = r * gain * this.balanceR;
        this.balanceL += this.balanceStepL;
        this.balanceR += this.balanceStepR;
        this.width += this.widthStep;
        this.gain += this.slope;
        this.pos += this.dir * this.speed;
        if (this.loop) this.wrap();
        else if (this.pos >= length) {
          this.stop();
          return;
        }
      }
    }
  }
}
