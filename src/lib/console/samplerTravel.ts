import { valueAt, type Point } from './model';
import type { SamplerKey } from './sampler';
import type { Expression } from './instrument';
import { playbackStep, type SamplerPatch } from './sampler';
import type { Zone } from './samplerVoice';

export const tick = 32;
const tau = 2 * Math.PI;
function geometric(n: number, delta: number) {
  return delta ? Math.expm1(n * delta) / Math.expm1(delta) : n;
}

// Distance in output-rate frames at the source speed, sampled at the
// same control ticks as normal playback. Summing a sinusoidal LFO in
// pitch space would miss the rise in mean playback speed. Instead use
// the first six Fourier terms of exp(x cos(theta)). A finite geometric
// series sums each harmonic over all the ticks, including partial cycles.
// |x| <= log(2)/3 for 200 cents each from vibrato and wheel combined.
function distance(pitch: number, depth: number, omega: number, from: number, n: number, delta = 0) {
  if (!delta && (!depth || pitch - depth >= 48 || pitch + depth <= -48)) return n * playbackStep(pitch);
  const count = Math.floor(n / tick),
    tail = n - count * tick;
  let sum = tail
    ? tail * playbackStep(pitch + depth * Math.sin((from + count * tick) * omega)) * Math.exp(delta * count)
    : 0;
  if (!depth) return sum + tick * playbackStep(pitch) * geometric(count, delta);
  if (count <= 12 || Math.abs(pitch) + depth > 48) {
    // Close to the playback-rate clamp the clipped sinusoid isn't
    // analytic. Bound work even for an exceptionally long held note.
    const stride = Math.max(1, Math.ceil(count / 512));
    for (let i = 0; i < count; i += stride) {
      const group = Math.min(stride, count - i);
      const phase = (from + (i + (group - 1) * 0.5) * tick) * omega;
      sum += tick * group * playbackStep(pitch + depth * Math.sin(phase)) * Math.exp(delta * i);
    }
    return sum;
  }
  const x = (depth * Math.LN2) / 24;
  const z = x * x;
  const half = (omega * tick) / 2;
  const mid = from * omega + half * (count - 1) - Math.PI / 2;
  const step = Math.exp(delta),
    finish = Math.exp(count * delta);
  let series = geometric(count, delta) * (1 + z * (1 + z * (1 / 4 + z * (1 / 36 + z / 576))));
  let power = 1;
  for (let k = 1; k <= 6; k++) {
    power *= x / k;
    // Modified Bessel I_k, expanded at zero for this small argument.
    const c = power * (1 + (z / (k + 1)) * (1 + (z / (2 * (k + 2))) * (1 + z / (3 * (k + 3)))));
    if (!delta) {
      series += (2 * c * Math.cos(k * mid) * Math.sin(k * half * count)) / Math.sin(k * half);
      continue;
    }
    // Linear semitones form a geometric ratio in speed. With vibrato
    // the same sum has a complex ratio for each harmonic.
    const theta = k * (from * omega - Math.PI / 2);
    const angle = k * omega * tick;
    const a = 1 - step * Math.cos(angle),
      b = -step * Math.sin(angle);
    const u = 1 - finish * Math.cos(count * angle),
      v = -finish * Math.sin(count * angle);
    series += (2 * c * ((a * u + b * v) * Math.cos(theta) - (a * v - b * u) * Math.sin(theta))) / (a * a + b * b);
  }
  return sum + tick * series * playbackStep(pitch);
}

// Seek only. Scratch values live on the engine, so voices never overwrite
// the current patch or allocate one patch per automation tick.
const motionKeys = new Set<SamplerKey>([
  'startMod',
  'scatter',
  'tune',
  'fine',
  'tracking',
  'glide',
  'vibrato',
  'wheel',
  'rate',
  'crossfade',
]);
// A transpose lane drives every voice. A shared primitive at its break
// points avoids traversing thousands of identical line segments on each
// note when a player scrubs across a long, densely automated track.
class TuneIntegral {
  private sums: Float64Array;
  private low = 0;
  private high = 0;
  constructor(
    readonly points: Point[],
    private rate: number,
  ) {
    this.sums = new Float64Array(points.length);
    for (let i = 0; i < points.length; i++) {
      const { time, value } = points[i];
      this.low = Math.min(this.low, value);
      this.high = Math.max(this.high, value);
      const grid = Math.ceil((time * rate) / tick);
      this.sums[i] = i ? this.sums[i - 1] + this.segment(i - 1, grid) : grid * playbackStep(value);
    }
  }
  private segment(i: number, grid: number) {
    const a = this.points[i],
      b = this.points[i + 1];
    const start = Math.ceil((a.time * this.rate) / tick);
    if (start === grid) return 0;
    if (!b || b.time <= a.time) return (grid - start) * playbackStep(a.value);
    const slope = (b.value - a.value) / (b.time - a.time);
    const first = a.value + slope * ((start * tick) / this.rate - a.time);
    const delta = (slope * tick * Math.LN2) / (this.rate * 12);
    return playbackStep(first) * geometric(grid - start, delta);
  }
  private at(grid: number) {
    const t = (grid * tick) / this.rate;
    if (t <= this.points[0].time) return grid * playbackStep(this.points[0].value);
    let lo = 0,
      hi = this.points.length;
    while (hi - lo > 1) {
      const i = (lo + hi) >>> 1;
      if (this.points[i].time > t) hi = i;
      else lo = i;
    }
    return this.sums[lo] + this.segment(lo, grid);
  }
  read(start: number, n: number, pitch: number) {
    if (pitch + this.low < -48 || pitch + this.high > 48) return -1;
    const first = Math.floor(start / tick);
    const end = first + Math.floor(n / tick);
    const run = (this.at(end) - this.at(first)) * tick;
    const tail = n % tick;
    return (
      playbackStep(pitch) * (run + (tail ? tail * playbackStep(valueAt(this.points, (end * tick) / this.rate, 0)) : 0))
    );
  }
}
export class SampleMotion {
  private integral?: TuneIntegral;
  private lanes: { key: SamplerKey; points: Point[] }[] = [];
  private values: SamplerPatch;
  active = false;
  configure(p: SamplerPatch, lanes: { key: SamplerKey; points: Point[] }[]) {
    this.lanes = lanes.filter((l) => motionKeys.has(l.key));
    this.active = !!this.lanes.length;
    if (this.active) this.values = { ...p };
    if (this.lanes.length !== 1 || this.lanes[0].points !== this.integral?.points) this.integral = undefined;
  }
  transposeOnly(rate: number) {
    if (this.lanes.length !== 1 || this.lanes[0].key !== 'tune') return;
    const points = this.lanes[0].points;
    if (points.length >= 32 && points.length <= 16384) return (this.integral ??= new TuneIntegral(points, rate));
  }
  anchor(p: SamplerPatch) {
    if (this.active) Object.assign(this.values, p);
  }
  at(frame: number, rate: number) {
    const seconds = (Math.floor(frame / tick) * tick) / rate;
    const p = this.values;
    for (const { key, points } of this.lanes) p[key] = valueAt(points, seconds, p[key]);
    return p;
  }
  // Return the end of a straight section, rounded up to the control
  // grid of this voice. An expression event can offset its tick phase.
  span(frame: number, rate: number, limit: number) {
    const grid = Math.floor(frame / tick) * tick;
    const seconds = grid / rate;
    for (const { points } of this.lanes) {
      let low = 0,
        high = points.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (points[mid].time <= seconds) low = mid + 1;
        else high = mid;
      }
      if (low < points.length) limit = Math.min(limit, Math.max(1, Math.ceil((points[low].time * rate - grid) / tick)));
    }
    return limit;
  }
}
function semitones(p: SamplerPatch, z: Zone, key: number) {
  return (
    z.adjustment +
    (p.mode === 'slices' ? 0 : (key - (z.region ? z.root : p.root)) * p.tracking * 0.01) +
    p.tune +
    p.fine * 0.01
  );
}
function automated(
  motion: SampleMotion,
  z: Zone,
  key: number,
  rate: number,
  start: number,
  from: number,
  to: number,
  bend: number,
  modulation: number,
  glide: number,
) {
  let total = 0;
  const stride = Math.max(1, Math.ceil((to - from) / (256 * tick)));
  let budget = 256;
  for (let t = from; t < to; ) {
    const at = start + t;
    const a = motion.at(at, rate);
    const first = semitones(a, z, key) + bend;
    const depth = (a.vibrato + a.wheel * modulation) * 0.01;
    const slide = glide && t < 0.85 * rate;
    const remaining = Math.floor((to - t) / tick);
    // Group long linear ramps into a geometric sum, bounded even
    // for very dense, hours-long hand-drawn automation.
    let count =
      slide || remaining < 2 ? 1 : budget-- > 0 ? motion.span(at, rate, remaining) : Math.min(stride, remaining);
    if (count > 1) {
      const frequency = a.rate;
      const b = motion.at(at + (count - 1) * tick, rate);
      const last = semitones(b, z, key) + bend;
      if (
        depth === (b.vibrato + b.wheel * modulation) * 0.01 &&
        (!depth || frequency === b.rate) &&
        Math.max(Math.abs(first), Math.abs(last)) + depth <= 48
      ) {
        const delta = ((last - first) * Math.LN2) / (12 * (count - 1));
        total += distance(first, depth, (tau * frequency) / rate, t, count * tick, delta);
        t += count * tick;
        continue;
      }
    }
    // For simultaneous LFO and pitch movement, evaluate short ramps
    // tick by tick. Integrate the oscillator across longer groups.
    count = Math.min(count, stride);
    const middle = t + (count - 1) * tick * 0.5;
    const p = motion.at(start + middle, rate);
    const offset = glide && p.glide ? glide * Math.max(0, 1 - middle / (p.glide * 0.001 * rate)) : 0;
    const pitch = semitones(p, z, key) + bend + offset;
    const n = Math.min(to - t, count * tick);
    total += distance(pitch, (p.vibrato + p.wheel * modulation) * 0.01, (tau * p.rate) / rate, t, n);
    t += n;
  }
  return total;
}
// A seek skips the sample reader and filters. It still has to integrate
// every pitch change since the attack, then resume the interrupted tick.
export function travel(
  p: SamplerPatch,
  z: Zone,
  key: number,
  rate: number,
  age: number,
  hold: number,
  origin: number,
  glide: number,
  expression?: Expression[],
  motion?: SampleMotion,
  start = 0,
) {
  const base = semitones(p, z, key);
  const attack = Math.round(rate * p.attack * 0.001);
  const slide = glide ? p.glide * 0.001 * rate : 0;
  const omega = (tau * p.rate) / rate;
  let bend = 0,
    modulation = 0,
    next = 0,
    frames = 0,
    since = 0;
  for (let first = 0; first < age; ) {
    let end = age;
    if (first < attack) end = Math.min(end, attack);
    if (first < hold) end = Math.min(end, hold);
    if (expression)
      while (next < expression.length) {
        const e = expression[next];
        const at = Math.round(e.at * origin);
        if (at > first) {
          end = Math.min(end, at);
          break;
        }
        bend = e.bend;
        modulation = e.modulation / 127;
        next++;
      }
    since = (end - first) % tick;
    if (motion?.active) {
      const lane = !glide && !p.vibrato && !modulation ? motion.transposeOnly(rate) : undefined;
      const run = lane?.read(start + first, end - first, base - p.tune + bend) ?? -1;
      frames += run >= 0 ? run : automated(motion, z, key, rate, start, first, end, bend, modulation, glide);
      first = end;
      continue;
    }
    const depth = (p.vibrato + p.wheel * modulation) * 0.01;
    const pitch = base + bend;
    let t = first;
    // Glide is monophonic and limited to the first 850 ms.
    for (; t < slide && t < end; t += tick) {
      const offset = glide * (1 - t / slide);
      frames += Math.min(tick, end - t) * playbackStep(pitch + offset + depth * Math.sin(t * omega));
    }
    if (t < end) frames += distance(pitch, depth, omega, t, end - t);
    first = end;
  }
  if (
    age === attack ||
    age === hold ||
    (expression && next < expression.length && Math.round(expression[next].at * origin) === age)
  )
    since = 0;
  return { frames, since };
}
