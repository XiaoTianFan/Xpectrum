import { clamp, dbToGain, MASTER, mutedDb, type Point, type Region } from './model';
import { afterFrame, samples, type Channel, type Plan, type Voice } from './graph';
import { Readers, type Media, type Reader } from './source';
import { Rack, hasInsert } from './inserts';
import { Sampler } from './samplerEngine';
import { Synth } from './synth';
import { cycleSize, InstrumentLoop, maxCycleFrames, type PreparedParts } from './instrumentLoop';
import { SoloGates, SwitchLane } from './switches';
import type { Strip } from './model';
import type { InstrumentState } from './instrument';

export type Planes = Float32Array[];
export type Bank = Map<number, Media>;
export type MonitorRoute = { track: string; left: number; right: number };
export type LiveInput = { routes: MonitorRoute[]; input: Planes; offset: number; gain: number; change: number };
type Feed = {
  to: ChannelBuffer;
  pre: boolean;
  level: number;
  current: number;
  curve?: Point[];
  values?: Float64Array;
  preLane?: SwitchLane;
  tap?: Float64Array;
  edgeGain: number;
  edgeTap: number;
  tapBridge: number;
  gainBridge: number;
  silent?: boolean;
};
// Bridge rapid *live* revisions only. During a multi-block ramp the next
// block continues from the last audible level, including when interrupted.
function bridgeSend(data: Float64Array, remaining: number, n: number, from: number) {
  const stop = Math.min(remaining, n);
  for (let i = 0; i < stop; i++) data[i] += ((from - data[i]) * (remaining - i - 1)) / remaining;
  return remaining - stop;
}
type Windowed = Voice & { reader: Reader };

// Unity centre, identical to Editor for both stereo and dual-mono.
// Pan attenuates only the opposite side, with a cosine taper.
const side = (pan: number) => (pan <= 0 ? 1 : pan >= 100 ? 0 : Math.cos((pan * Math.PI) / 200));

export function renderRange(plan: Plan, range?: Region) {
  const first = range ? Math.max(0, samples(range.start, plan.rate)) : 0;
  const end = range ? Math.min(plan.frames, samples(range.end, plan.rate)) : plan.frames;
  if (end <= first) throw new Error('The selected range is outside the mix.');
  return { first, end };
}

// Stateful effects (including the linked compressor envelope) need the
// signal leading up to the cut. Warm them without allocating output pages.
export function needsPreroll(plan: Plan) {
  return plan.channels.some((c) => {
    return !!c.instrument || hasInsert(c.strip.fx, c.strip.curves);
  });
}

export function warmInserts(mixer: Mixer, first: number, step: (n: number) => void) {
  if (!first || !needsPreroll(mixer.plan)) return;
  const block = mixer.capacity;
  let earliest = first;
  for (const channel of mixer.plan.channels) {
    if (channel.instrument) earliest = 0;
    for (const voice of channel.voices) earliest = Math.min(earliest, voice.first);
  }
  for (let i = earliest - (earliest % block); i < first; i += block) {
    mixer.process(i, Math.min(block, first - i));
    if (i % (block * 64) === 0) step(i);
  }
  for (const c of mixer.channels) c.peakL = c.peakR = 0;
}

// Resolve the first segment once per block. Evaluate at absolute frames
// (not elapsed wall time) to keep offline and live automation identical
// even when a clip crosses an arbitrary quantum or two points coincide.
// Resolve just the neighbouring knots. Converting the entire curve to a
// second array on each live edit allocates on the audio thread.
function automation(
  points: Point[],
  target: Float64Array,
  time: number,
  count: number,
  gain: boolean,
  rate: number,
  skipMuted = false,
) {
  let hi = afterFrame(points, time, rate);
  // A muted plateau on an automated send can last many minutes. Prove
  // silence for the entire block before touching the return buffer.
  // Never skip over a knot or a live bridge into/out of the plateau.
  if (
    skipMuted &&
    points[Math.max(0, hi - 1)].value <= mutedDb &&
    (hi === points.length || (points[hi].value <= mutedDb && samples(points[hi].time, rate) >= time + count))
  )
    return false;
  let i = 0;
  if (!hi) {
    i = Math.min(count, samples(points[0].time, rate) - time);
    target.fill(gain ? dbToGain(points[0].value) : points[0].value, 0, i);
  }
  while (i < count) {
    while (hi < points.length && samples(points[hi].time, rate) <= time + i) hi++;
    const a = points[hi - 1],
      b = points[hi];
    const untilKnot = b ? samples(b.time, rate) : Infinity;
    const stop = Math.min(count, untilKnot - time);
    if (!b || b.value === a.value) {
      target.fill(gain ? dbToGain(a.value) : a.value, i, stop);
      i = stop;
      continue;
    }
    const start = samples(a.time, rate);
    const slope = (b.value - a.value) / (untilKnot - start);
    const base = time - start;
    if (gain) {
      // A linear dB segment is a geometric amplitude series. Anchor to
      // the point every 64 samples to bound rounding error and reproduce
      // the same output across arbitrary seek and block boundaries.
      const unit = Math.LN10 / 20;
      const multiplier = Math.exp(slope * unit);
      for (; i < stop; ) {
        const anchor = base + i - ((base + i) % 64);
        const until = Math.min(stop, anchor + 64 - base);
        let level = Math.exp((a.value + slope * anchor) * unit);
        for (let k = anchor; k < base + i; k++) level *= multiplier;
        for (; i < until; i++) {
          target[i] = a.value + slope * (base + i) <= mutedDb ? 0 : level;
          level *= multiplier;
        }
      }
    } else for (; i < stop; i++) target[i] = a.value + slope * (base + i);
  }
  return true;
}

function changedFamily(before: Strip['curves'] | undefined, after: Strip['curves'], prefix: string) {
  if (before === after) return false;
  if (!before) return true;
  for (const k in after) if (k.startsWith(prefix) && before[k] !== after[k]) return true;
  for (const k in before) if (k.startsWith(prefix) && !(k in after)) return true;
  return false;
}

export class ChannelBuffer {
  readonly left: Float64Array;
  readonly right: Float64Array;
  readonly rack: Rack;
  peakL = 0;
  peakR = 0;
  private rackKey?: string;
  private priorStrip?: Strip;
  private curves?: Strip['curves'];
  private instrument?: InstrumentState;
  synth?: Synth | Sampler;
  cycle?: InstrumentLoop;
  private mono = false;
  private muteLane?: SwitchLane;
  private polarity?: SwitchLane;
  private soloFeeds?: Float32Array[];
  private voices: Windowed[] = [];
  private windows?: Voice[];
  private latestEnd = new Float64Array(0);
  private feeds: Feed[] = [];
  private baseGain = 1;
  private leftTrim = 1;
  private rightTrim = 1;
  private mute = 1;
  private leftTarget = 1;
  private rightTarget = 1;
  private muteTarget = 1;
  private ramp = 0;
  private gain: Point[] = [];
  private edgeLeft = 1;
  private edgeRight = 1;
  private bridge = 0;
  private bridgeLeft = 1;
  private bridgeRight = 1;
  private lastFrame = -1;
  private readonly slew: number;
  private edgeGate = 1;
  private gateBridge = 0;
  private bridgeGate = 1;
  private pan: Point[] = [];
  private position = 0;
  private gainValues?: Float64Array;
  private panValues?: Float64Array;
  private hasEffects = false;
  private tail = false;
  dirty = 0;
  clear() {
    if (this.dirty) {
      this.left.fill(0, 0, this.dirty);
      this.right.fill(0, 0, this.dirty);
      this.dirty = 0;
    }
  }

  constructor(
    readonly id: string,
    private rate: number,
    block: number,
    private readonly readers: Readers,
  ) {
    this.left = new Float64Array(block);
    this.right = new Float64Array(block);
    this.rack = new Rack(rate);
    this.slew = Math.max(1, Math.round(0.003 * rate));
  }

  configure(c: Channel, bank: Bank, map: Map<string, ChannelBuffer>, reset: boolean) {
    const m = c.strip;
    const before = this.curves;
    const key = !reset && this.priorStrip !== m && this.priorStrip?.fx === m.fx ? this.rackKey : JSON.stringify(m.fx);
    this.priorStrip = m;
    if (reset || key !== this.rackKey || changedFamily(before, m.curves, 'fx.')) {
      this.rack.configure(m.fx, reset, m.curves);
      this.rackKey = key;
      const f = m.fx;
      // A live transition or a tail must always finish, including after
      // the last voice stops. Fresh, silent strips need no filter passes.
      this.hasEffects = !reset || hasInsert(f, m.curves);
      this.tail = !reset;
    }
    this.mono = !!c.mono;
    if (
      this.instrument !== c.instrument ||
      reset ||
      (c.instrument && changedFamily(before, m.curves, c.instrument.sampler ? 'sampler.' : 'synth.'))
    ) {
      if (this.synth) this.cycle?.interrupt(this.synth);
      if (c.instrument) {
        if (!!c.instrument.sampler !== !!this.instrument?.sampler) this.cycle = undefined;
        if (c.instrument.sampler) {
          if (!(this.synth instanceof Sampler)) this.synth = new Sampler(this.rate);
        } else if (!(this.synth instanceof Synth)) this.synth = new Synth(this.rate);
        this.synth.configure(c.instrument, m.curves);
        if (reset) this.synth.seek();
      } else {
        this.synth = undefined;
        this.cycle = undefined;
      }
      this.instrument = c.instrument;
    }
    if (reset || m.curves.mute !== before?.mute || m.curves.invert !== before?.invert) {
      const ramp = Math.round(this.rate * 0.002);
      this.muteLane = m.curves.mute?.length
        ? new SwitchLane(m.curves.mute, this.rate, this.left.length, ramp)
        : undefined;
      this.polarity = m.curves.invert?.length
        ? new SwitchLane(m.curves.invert, this.rate, this.left.length, ramp)
        : undefined;
    }
    if (this.windows !== c.voices) {
      this.windows = c.voices;
      this.voices = c.voices
        .map((v) => {
          return { ...v, reader: this.readers.get(bank.get(v.source)) };
        })
        .sort((a, b) => a.first - b.first);
      // Prefix maxima let us binary-search an arbitrary seek, including
      // overlapping takes. Do not scan thousands of old cuts per quantum.
      this.latestEnd = new Float64Array(this.voices.length);
      let end = 0;
      for (let i = 0; i < this.voices.length; i++) this.latestEnd[i] = end = Math.max(end, this.voices[i].last);
    }
    this.feeds = c.routes.map((r) => {
      // Send targets are unique. Keep the feed when the tap moves
      // between pre- and post-fader so both can be crossfaded.
      const old = !reset && this.feeds.find((f) => f.to.id === r.target);
      const key = 'send.' + r.target;
      const curve = m.curves[key + '.gain'];
      const pre = m.curves[key + '.pre'];
      const reuse = old && before?.[key + '.pre'] === pre;
      const feed: Feed = {
        to: map.get(r.target),
        pre: r.pre,
        level: r.level,
        current: reset ? r.level : old?.curve && !curve?.length ? old.edgeGain : (old?.current ?? 0),
        edgeGain: old?.edgeGain ?? 0,
        edgeTap: old?.edgeTap ?? Number(r.pre),
        tapBridge: old?.tapBridge ?? 0,
        gainBridge: old?.gainBridge ?? 0,
        curve: curve?.length ? curve : undefined,
        values: curve?.length ? (old?.values ?? new Float64Array(this.left.length)) : undefined,
        preLane: reuse
          ? old.preLane
          : pre?.length
            ? new SwitchLane(pre, this.rate, this.left.length, Math.round(this.rate * 0.002))
            : undefined,
      };
      if (!old || this.lastFrame < 0) {
        feed.gainBridge = feed.tapBridge = 0;
        feed.edgeTap = Number(feed.pre);
        return feed;
      }
      if (feed.curve !== old.curve) {
        feed.gainBridge = 0;
        if (feed.curve) {
          automation(feed.curve, feed.values, this.lastFrame, 1, true, this.rate);
          feed.edgeGain = old.curve ? old.edgeGain : old.current;
          if (Math.abs(feed.edgeGain - feed.values[0]) > 1e-9) feed.gainBridge = this.slew;
        }
      }
      if (!reuse || old.pre !== feed.pre) {
        const tap = feed.preLane?.read(this.lastFrame, 1)[0] ?? Number(feed.pre);
        feed.tapBridge = Math.abs(tap - old.edgeTap) > 1e-9 ? this.slew : 0;
      }
      if (!feed.preLane && feed.tapBridge) feed.tap = old.tap ?? new Float64Array(this.left.length);
      return feed;
    });
    this.curves = m.curves;
    const rewrite =
      !reset &&
      this.lastFrame >= 0 &&
      (this.gain !== m.curves.gain ||
        this.pan !== m.curves.pan ||
        (this.pan.length && this.position !== m.pan) ||
        before?.invert !== m.curves.invert);
    this.gain = m.curves.gain;
    this.pan = m.curves.pan;
    if (this.gain.length) this.gainValues ??= new Float64Array(this.left.length);
    if (this.pan.length) this.panValues ??= new Float64Array(this.left.length);
    this.position = m.pan;
    this.baseGain = dbToGain(m.gain) * (m.invert && !this.polarity ? -1 : 1);
    this.leftTarget = this.baseGain * (this.pan.length ? 1 : side(m.pan));
    this.rightTarget = this.baseGain * (this.pan.length ? 1 : side(-m.pan));
    this.muteTarget = c.muted ? 0 : 1;
    if (reset) return this.resetStrip();
    // Live point edits can jump midway through a sustained note. Compare
    // at the previous audible frame, so changing a distant knot doesn't
    // flatten an unrelated transient or roll back the automation clock.
    if (rewrite) {
      const f = this.lastFrame;
      let gain = 1,
        pan = 0;
      if (this.gain.length) {
        automation(this.gain, this.gainValues, f, 1, true, this.rate);
        gain = this.gainValues[0];
      }
      if (this.pan.length) {
        automation(this.pan, this.panValues, f, 1, false, this.rate);
        pan = clamp(this.position + this.panValues[0], -100, 100);
      }
      if (this.polarity) gain *= 1 - 2 * this.polarity.read(f, 1)[0];
      if (
        Math.abs(this.leftTarget * gain * side(pan) - this.edgeLeft) > 1e-9 ||
        Math.abs(this.rightTarget * gain * side(-pan) - this.edgeRight) > 1e-9
      ) {
        this.bridge = this.slew;
        this.bridgeLeft = this.edgeLeft;
        this.bridgeRight = this.edgeRight;
      }
      // Static and automated pan use different trim coordinates. The
      // bridge already handles that transition without a second ramp.
      this.leftTrim = this.leftTarget;
      this.rightTrim = this.rightTarget;
    }
    if (this.lastFrame >= 0 && m.curves.mute !== before?.mute) {
      const gate = this.muteLane ? 1 - this.muteLane.read(this.lastFrame, 1)[0] : 1;
      if (Math.abs(gate - this.edgeGate) > 1e-9) {
        this.bridgeGate = this.edgeGate;
        this.gateBridge = this.slew;
      }
    }
    if (
      this.leftTrim !== this.leftTarget ||
      this.rightTrim !== this.rightTarget ||
      this.mute !== this.muteTarget ||
      this.feeds.some((f) => f.current !== f.level)
    )
      this.ramp = Math.max(1, Math.round(0.005 * this.rate));
  }
  private resetStrip() {
    this.bridge = 0;
    this.gateBridge = 0;
    this.edgeGate = 1;
    this.lastFrame = -1;
    this.ramp = 0;
    this.leftTrim = this.leftTarget;
    this.rightTrim = this.rightTarget;
    this.mute = this.muteTarget;
    this.peakL = this.peakR = 0;
  }
  seek() {
    this.resetStrip();
    this.synth?.seek();
    this.cycle?.seek();
    for (const f of this.feeds) {
      f.current = f.level;
      f.tapBridge = f.gainBridge = 0;
      f.edgeTap = Number(f.pre);
      f.tap = undefined;
    }
    if (this.hasEffects) this.hasEffects = this.rack.reset();
    this.tail = false;
  }

  private send(pre: boolean, n: number, ramp: number) {
    for (let j = 0; j < this.feeds.length; j++) {
      const f = this.feeds[j];
      if (f.silent || (!f.tap && f.pre !== pre) || (!f.current && !f.level && !f.curve)) continue;
      f.to.dirty = n;
      const l = f.to.left,
        r = f.to.right;
      let value = f.current;
      // A continuous send lane already has a block of linear gains.
      // Keep switches and live route transitions out of this inner loop.
      if (f.values && !this.soloFeeds && !f.tap && !ramp) {
        const gains = f.values,
          left = this.left,
          right = this.right;
        for (let i = 0; i < n; i++) {
          const level = gains[i];
          l[i] += left[i] * level;
          r[i] += right[i] * level;
        }
        f.current = f.level;
        continue;
      }
      if (this.soloFeeds || f.curve || f.tap) {
        const gate = this.soloFeeds?.[j];
        const step = ramp ? (f.level - value) / ramp : 0;
        for (let i = 0; i < n; i++) {
          if (i < ramp) value += step;
          const tap = f.tap ? (pre ? f.tap[i] : 1 - f.tap[i]) : 1;
          const level = (f.values ? f.values[i] : value) * tap * (gate ? gate[i] : 1);
          l[i] += this.left[i] * level;
          r[i] += this.right[i] * level;
        }
        if (!f.tap || !pre) f.current = n >= ramp ? f.level : value;
        continue;
      }
      if (!ramp) {
        for (let i = 0; i < n; i++) {
          l[i] += this.left[i] * value;
          r[i] += this.right[i] * value;
        }
        continue;
      }
      const step = (f.level - value) / ramp;
      for (let i = 0; i < n; i++) {
        if (i < ramp) value += step;
        l[i] += this.left[i] * value;
        r[i] += this.right[i] * value;
      }
      f.current = n >= ramp ? f.level : value;
    }
  }

  process(time: number, n: number, solo?: Float32Array, soloFeeds?: Float32Array[]) {
    const l = this.left,
      r = this.right;
    if (!this.ramp && !this.mute && !this.hasEffects && !this.synth && !this.rack.observing) {
      this.clear();
      return;
    }
    let lo = 0,
      hi = this.voices.length;
    if (hi > 4)
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (this.latestEnd[mid] <= time) lo = mid + 1;
        else hi = mid;
      }
    for (let j = lo; j < this.voices.length; j++) {
      const v = this.voices[j];
      if (v.first >= time + n) break;
      const start = Math.max(time, v.first);
      const stop = Math.min(time + n, v.last);
      if (stop <= start) continue;
      this.dirty = n;
      const reader = v.reader;
      for (let pos = start; pos < stop; ) {
        const frames = reader.read(pos + v.delta, stop - pos, v.last + v.delta);
        const left = reader.left,
          right = reader.right;
        const delta = reader.offset - (pos - time);
        const until = pos + frames - time;
        if (pos - v.first + v.fadeInElapsed >= v.fadeIn && v.last - (pos + frames) + v.fadeOutElapsed >= v.fadeOut) {
          for (let i = pos - time; i < until; i++) {
            l[i] += left[i + delta] * v.gain;
            r[i] += right[i + delta] * v.gain;
          }
        } else {
          for (let i = pos - time; i < until; i++) {
            const a = time + i - v.first + v.fadeInElapsed,
              b = v.last - time - i - 1 + v.fadeOutElapsed;
            let gain = v.gain;
            if (a < v.fadeIn) gain *= Math.sin((Math.PI * 0.5 * a) / v.fadeIn);
            if (b < v.fadeOut) gain *= Math.sin((Math.PI * 0.5 * b) / v.fadeOut);
            l[i] += left[i + delta] * gain;
            r[i] += right[i + delta] * gain;
          }
        }
        pos += frames;
      }
    }
    if (this.synth) {
      const changed = this.cycle
        ? this.cycle.render(this.synth, l, r, time, n, !this.dirty)
        : this.synth.render(l, r, time, n);
      if (changed) this.dirty = n;
    }
    const ramp = this.ramp;
    if (!this.dirty && !this.tail && !ramp) {
      this.lastFrame = -1;
      this.bridge = this.gateBridge = 0;
      for (const f of this.feeds) f.tapBridge = f.gainBridge = 0;
      return;
    }
    if (this.mono) for (let i = 0; i < n; i++) l[i] = r[i] = 0.5 * (l[i] + r[i]);
    if (this.hasEffects || this.rack.observing) {
      const gap = !this.dirty;
      this.dirty = n;
      this.rack.process(l, r, n, gap, time);
      this.tail = this.hasEffects && (!gap || this.rack.ringing);
    }
    this.soloFeeds = soloFeeds;
    if (solo || this.muteLane || this.gateBridge) {
      const mute = this.muteLane?.read(time, n);
      for (let i = 0; i < n; i++) {
        let gate = mute ? 1 - mute[i] : 1;
        if (this.gateBridge) gate += (this.bridgeGate - gate) * (--this.gateBridge / this.slew);
        this.edgeGate = gate;
        const value = (solo ? solo[i] : 1) * gate;
        l[i] *= value;
        r[i] *= value;
      }
    }
    for (let k = 0; k < this.feeds.length; k++) {
      const f = this.feeds[k];
      if (f.curve) {
        f.silent = !automation(f.curve, f.values, time, n, true, this.rate, !ramp && !f.gainBridge);
        if (f.silent) {
          f.current = f.level;
          f.edgeGain = 0;
        } else {
          f.gainBridge = bridgeSend(f.values, f.gainBridge, n, f.edgeGain);
          f.edgeGain = f.values[n - 1];
        }
      }
      if (f.preLane) f.tap = f.preLane.read(time, n);
      else if (f.tapBridge) f.tap.fill(Number(f.pre), 0, n);
      else if (f.tap) f.tap = undefined;
      if (f.tap) {
        f.tapBridge = bridgeSend(f.tap, f.tapBridge, n, f.edgeTap);
        f.edgeTap = f.tap[n - 1];
      }
    }
    this.lastFrame = time + n - 1;
    if (!ramp && !this.bridge && !this.polarity && this.mute === 1) {
      const first = this.feeds[0];
      const direct =
        this.feeds.length === 1 &&
        !soloFeeds &&
        !first.pre &&
        !first.tap &&
        !first.curve &&
        first.current === 1 &&
        first.level === 1;
      let lp = this.peakL,
        rp = this.peakR;
      const a = this.leftTrim,
        b = this.rightTrim;
      if (this.pan.length) {
        // The centre and the near speaker have unity gain. In the
        // steady case only the far speaker needs a cosine. Keep the
        // operation order identical to the general live-change path.
        this.send(true, n, 0);
        const gains = this.gain.length ? this.gainValues : undefined;
        const pans = this.panValues;
        if (gains) automation(this.gain, gains, time, n, true, this.rate);
        automation(this.pan, pans, time, n, false, this.rate);
        let left = a,
          right = b;
        for (let i = 0; i < n; i++) {
          const gain = gains ? gains[i] : 1,
            pan = this.position + pans[i];
          left = a * gain;
          right = b * gain;
          if (pan > 0) left *= side(pan);
          else if (pan < 0) right *= side(-pan);
          lp = Math.max(lp, Math.abs((l[i] *= left)));
          rp = Math.max(rp, Math.abs((r[i] *= right)));
        }
        this.edgeLeft = left;
        this.edgeRight = right;
        this.peakL = lp;
        this.peakR = rp;
        this.send(false, n, 0);
        return;
      }
      if (this.gain.length) {
        this.send(true, n, 0);
        automation(this.gain, this.gainValues, time, n, true, this.rate);
        for (let i = 0; i < n; i++) {
          const value = this.gainValues[i];
          lp = Math.max(lp, Math.abs((l[i] *= a * value)));
          rp = Math.max(rp, Math.abs((r[i] *= b * value)));
        }
        this.send(false, n, 0);
      } else if (direct) {
        const to = first.to;
        to.dirty = n;
        for (let i = 0; i < n; i++) {
          const x = (l[i] *= a),
            y = (r[i] *= b);
          to.left[i] += x;
          to.right[i] += y;
          lp = Math.max(lp, Math.abs(x));
          rp = Math.max(rp, Math.abs(y));
        }
      } else {
        this.send(true, n, 0);
        for (let i = 0; i < n; i++) {
          lp = Math.max(lp, Math.abs((l[i] *= a)));
          rp = Math.max(rp, Math.abs((r[i] *= b)));
        }
        this.send(false, n, 0);
      }
      const last = this.gain.length ? this.gainValues[n - 1] : 1;
      this.edgeLeft = a * last;
      this.edgeRight = b * last;
      this.peakL = lp;
      this.peakR = rp;
      return;
    }
    if (this.mute !== 1 || this.muteTarget !== 1) {
      const change = ramp ? (this.muteTarget - this.mute) / ramp : 0;
      for (let i = 0; i < n; i++) {
        if (i < ramp) this.mute += change;
        l[i] *= this.mute;
        r[i] *= this.mute;
      }
      if (n >= ramp) this.mute = this.muteTarget;
    }
    this.send(true, n, ramp);
    // Polarity belongs to the fader, after pre-fader sends. An automated
    // value must route exactly like the same static setting.
    const invert = this.polarity?.read(time, n);
    let lp = this.peakL,
      rp = this.peakR;
    if (this.gain.length) automation(this.gain, this.gainValues, time, n, true, this.rate);
    if (this.pan.length) automation(this.pan, this.panValues, time, n, false, this.rate);
    const dl = ramp ? (this.leftTarget - this.leftTrim) / ramp : 0,
      dr = ramp ? (this.rightTarget - this.rightTrim) / ramp : 0;
    for (let i = 0; i < n; i++) {
      if (i < ramp) {
        this.leftTrim += dl;
        this.rightTrim += dr;
      }
      let left = this.leftTrim,
        right = this.rightTrim;
      if (invert) {
        const k = 1 - 2 * invert[i];
        left *= k;
        right *= k;
      }
      if (this.gain.length) {
        const scale = this.gainValues[i];
        left *= scale;
        right *= scale;
      }
      if (this.pan.length) {
        const pan = clamp(this.position + this.panValues[i], -100, 100);
        left *= side(pan);
        right *= side(-pan);
      }
      if (this.bridge) {
        const mix = --this.bridge / this.slew;
        left += (this.bridgeLeft - left) * mix;
        right += (this.bridgeRight - right) * mix;
      }
      if (i === n - 1) {
        this.edgeLeft = left;
        this.edgeRight = right;
      }
      l[i] *= left;
      r[i] *= right;
      lp = Math.max(lp, Math.abs(l[i]));
      rp = Math.max(rp, Math.abs(r[i]));
    }
    this.peakL = lp;
    this.peakR = rp;
    this.send(false, n, ramp);
    this.ramp = Math.max(0, ramp - n);
    if (!this.ramp) {
      this.leftTrim = this.leftTarget;
      this.rightTrim = this.rightTarget;
    }
  }
}

// Used as-is in the AudioWorklet and in the offline render worker. All
// temporary channels are preallocated, and summation has float64 headroom.
export class Mixer {
  channels: ChannelBuffer[] = [];
  nodes = new Map<string, ChannelBuffer>();
  master: ChannelBuffer;
  private readonly readers: Readers;
  private solos?: SoloGates;
  constructor(
    public plan: Plan,
    public bank: Bank,
    readonly capacity = 2048,
  ) {
    this.readers = new Readers(capacity);
    this.update(plan, true);
  }
  update(plan: Plan, reset = false) {
    if (reset && this.plan === plan && this.master) {
      // A seek changes the clock, never the routing or automation.
      for (let i = 0; i < this.channels.length; i++) this.channels[i].seek();
      return;
    }
    const previous = this.plan;
    this.plan = plan;
    if (plan.channels[0]?.solo === undefined) this.solos = undefined;
    else if (
      !this.solos ||
      plan.channels.length !== previous.channels.length ||
      plan.channels.some((c, i) => {
        const old = previous.channels[i];
        return (
          c.id !== old.id ||
          c.solo !== old.solo ||
          c.strip.curves.solo !== old.strip.curves.solo ||
          c.routes.length !== old.routes.length ||
          c.routes.some((route, j) => route.target !== old.routes[j].target)
        );
      })
    )
      this.solos = new SoloGates(plan, this.capacity);
    if (
      !reset &&
      plan.channels.length === this.channels.length &&
      plan.channels.every((c, i) => this.channels[i].id === c.id)
    ) {
      for (let i = 0; i < this.channels.length; i++) {
        const channel = plan.channels[i];
        if (previous.channels[i] !== channel) this.channels[i].configure(channel, this.bank, this.nodes, false);
      }
      return;
    }
    const map = new Map<string, ChannelBuffer>();
    this.channels = plan.channels.map((c) => {
      const node = this.nodes.get(c.id) ?? new ChannelBuffer(c.id, plan.rate, this.capacity, this.readers);
      map.set(c.id, node);
      return node;
    });
    this.channels.forEach((node, i) =>
      node.configure(plan.channels[i], this.bank, map, reset || !this.nodes.has(node.id)),
    );
    this.nodes = map;
    this.master = map.get(MASTER);
  }
  // Called only on control messages in a realtime processor. Offline
  // export and key monitoring do not have to reserve loop memory.
  loops(enable: boolean, prepared?: PreparedParts) {
    const { start, end, rate, channels } = this.plan;
    const span = end - start,
      capacity = cycleSize(span);
    let left = enable && span > 0 && span <= rate * 8 ? maxCycleFrames : 0;
    // Background and first-pass caches share the same frame budget.
    let capacityLeft = maxCycleFrames;
    for (let i = 0; i < this.channels.length; i++) {
      const node = this.channels[i];
      if (!node.synth) continue;
      const ready = prepared?.get(node.id);
      if (
        ready &&
        !(node.synth instanceof Sampler) &&
        ready.data.length <= capacityLeft * 2 &&
        (!enable || start <= ready.at)
      ) {
        (node.cycle ??= new InstrumentLoop()).prepare(ready);
      }
      capacityLeft -= node.cycle?.prepared ?? 0;
    }
    left = Math.min(left, capacityLeft);
    for (let i = 0; i < this.channels.length; i++) {
      const node = this.channels[i];
      if (!node.synth || node.cycle?.prepared) continue;
      if (left && capacity <= left && channels[i].instrument?.notes.length) {
        (node.cycle ??= new InstrumentLoop()).reserve(node.synth, start, end);
        left -= capacity;
      } else node.cycle?.reserve(node.synth, 0, 0);
    }
  }
  process(time: number, n: number, live?: LiveInput) {
    if (n > this.capacity) throw new RangeError('Invalid render block size.');
    const channels = this.channels;
    for (let i = 0; i < channels.length; i++) channels[i].clear();
    // Feed the real strip before inserts. Never route the monitored signal
    // back to the recorder or create a second path to the speakers.
    if (live)
      for (let k = 0; k < live.routes.length; k++) {
        const route = live.routes[k];
        const node = this.nodes.get(route.track);
        const left = live.input[route.left],
          right = live.input[route.right];
        if (!node || !left || !right) continue;
        node.dirty = n;
        let gain = live.gain;
        for (let i = 0; i < n; i++) {
          gain += live.change;
          node.left[i] += left[live.offset + i] * gain;
          node.right[i] += right[live.offset + i] * gain;
        }
      }
    const solos = this.solos;
    if (solos) {
      solos.read(time, n);
      for (let i = 0; i < channels.length; i++) channels[i].process(time, n, solos.channels[i], solos.routes[i]);
    } else for (let i = 0; i < channels.length; i++) channels[i].process(time, n);
  }
}
