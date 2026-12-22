import { clamp, dbToGain, MASTER, mutedDb, type Point, type Region } from './model';
import { curveFrames, samples, type Channel, type Plan, type Voice } from './graph';
import { Readers, type Media, type Reader } from './source';
import { Rack, hasInsert } from './inserts';
import { Synth } from './synth';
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
};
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
function automation(points: Point[], target: Float64Array, time: number, count: number, gain: boolean) {
  let lo = 0,
    hi = points.length;
  while (lo < hi) {
    const k = (lo + hi) >>> 1;
    if (points[k].time <= time) lo = k + 1;
    else hi = k;
  }
  let i = 0;
  if (time <= points[0].time) {
    i = Math.min(count, points[0].time - time + 1);
    target.fill(gain ? dbToGain(points[0].value) : points[0].value, 0, i);
  }
  while (i < count) {
    while (hi < points.length && points[hi].time <= time + i) hi++;
    const a = points[hi - 1],
      b = points[hi];
    const stop = b ? Math.min(count, b.time - time) : count;
    if (!b || b.value === a.value) {
      target.fill(gain ? dbToGain(a.value) : a.value, i, stop);
      i = stop;
      continue;
    }
    const slope = (b.value - a.value) / (b.time - a.time);
    const base = time - a.time;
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
}

export class ChannelBuffer {
  readonly left: Float64Array;
  readonly right: Float64Array;
  readonly rack: Rack;
  peakL = 0;
  peakR = 0;
  private rackKey?: string;
  private curves?: Strip['curves'];
  private instrument?: InstrumentState;
  synth?: Synth;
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
  private gainPoints?: Point[];
  private panPoints?: Point[];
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
  }

  configure(c: Channel, bank: Bank, map: Map<string, ChannelBuffer>, reset: boolean) {
    const m = c.strip;
    const key = JSON.stringify(m.fx);
    if (reset || key !== this.rackKey || m.curves !== this.curves) {
      this.rack.configure(m.fx, reset, m.curves);
      this.rackKey = key;
      const f = m.fx;
      // A live transition or a tail must always finish, including after
      // the last voice stops. Fresh, silent strips need no filter passes.
      this.hasEffects = !reset || hasInsert(f, m.curves);
      this.tail = !reset;
    }
    this.mono = !!c.mono;
    if (this.instrument !== c.instrument || m.curves !== this.curves || reset) {
      if (c.instrument) {
        this.synth ??= new Synth(this.rate);
        this.synth.configure(c.instrument, m.curves);
        if (reset) this.synth.seek();
      } else this.synth = undefined;
      this.instrument = c.instrument;
    }
    if (m.curves !== this.curves || reset) {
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
      const old = this.feeds.find((f) => f.to.id === r.target && f.pre === r.pre);
      const key = 'send.' + r.target;
      const curve = m.curves[key + '.gain'];
      const pre = m.curves[key + '.pre'];
      const reuse = old && this.curves === m.curves;
      return {
        to: map.get(r.target),
        pre: r.pre,
        level: r.level,
        current: reset ? r.level : (old?.current ?? 0),
        curve: reuse ? old.curve : curve?.length ? curveFrames(curve, this.rate) : undefined,
        values: curve?.length ? (old?.values ?? new Float64Array(this.left.length)) : undefined,
        preLane: reuse
          ? old.preLane
          : pre?.length
            ? new SwitchLane(pre, this.rate, this.left.length, Math.round(this.rate * 0.002))
            : undefined,
      };
    });
    this.curves = m.curves;
    if (this.gainPoints !== m.curves.gain) this.gain = curveFrames((this.gainPoints = m.curves.gain), this.rate);
    if (this.panPoints !== m.curves.pan) this.pan = curveFrames((this.panPoints = m.curves.pan), this.rate);
    if (this.gain.length) this.gainValues ??= new Float64Array(this.left.length);
    if (this.pan.length) this.panValues ??= new Float64Array(this.left.length);
    this.position = m.pan;
    this.baseGain = dbToGain(m.gain) * (m.invert && !this.polarity ? -1 : 1);
    this.leftTarget = this.baseGain * (this.pan.length ? 1 : side(m.pan));
    this.rightTarget = this.baseGain * (this.pan.length ? 1 : side(-m.pan));
    this.muteTarget = c.muted ? 0 : 1;
    if (reset) this.resetStrip();
    else this.ramp = Math.max(1, Math.round(0.005 * this.rate));
  }
  private resetStrip() {
    this.ramp = 0;
    this.leftTrim = this.leftTarget;
    this.rightTrim = this.rightTarget;
    this.mute = this.muteTarget;
    this.peakL = this.peakR = 0;
  }
  seek() {
    this.resetStrip();
    this.synth?.seek();
    for (let i = 0; i < this.feeds.length; i++) this.feeds[i].current = this.feeds[i].level;
    if (this.hasEffects) this.hasEffects = this.rack.reset();
    this.tail = false;
  }

  private send(pre: boolean, n: number, ramp: number) {
    for (let j = 0; j < this.feeds.length; j++) {
      const f = this.feeds[j];
      if ((!f.preLane && f.pre !== pre) || (!f.current && !f.level && !f.curve)) continue;
      f.to.dirty = n;
      const l = f.to.left,
        r = f.to.right;
      let value = f.current;
      if (this.soloFeeds || f.curve || f.preLane) {
        const gate = this.soloFeeds?.[j];
        const step = ramp ? (f.level - value) / ramp : 0;
        for (let i = 0; i < n; i++) {
          if (i < ramp) value += step;
          const tap = f.preLane ? (pre ? f.preLane.values[i] : 1 - f.preLane.values[i]) : 1;
          const level = (f.values ? f.values[i] : value) * tap * (gate ? gate[i] : 1);
          l[i] += this.left[i] * level;
          r[i] += this.right[i] * level;
        }
        if (!f.preLane || !pre) f.current = n >= ramp ? f.level : value;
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
    if (this.synth?.render(l, r, time, n)) this.dirty = n;
    const ramp = this.ramp;
    if (!this.dirty && !this.tail && !ramp) return;
    if (this.mono) for (let i = 0; i < n; i++) l[i] = r[i] = 0.5 * (l[i] + r[i]);
    if (this.hasEffects || this.rack.observing) {
      const gap = !this.dirty;
      this.dirty = n;
      this.rack.process(l, r, n, gap, time);
      this.tail = this.hasEffects && (!gap || this.rack.ringing);
    }
    this.soloFeeds = soloFeeds;
    if (solo || this.muteLane) {
      const mute = this.muteLane?.read(time, n);
      for (let i = 0; i < n; i++) {
        const value = (solo ? solo[i] : 1) * (mute ? 1 - mute[i] : 1);
        l[i] *= value;
        r[i] *= value;
      }
    }
    for (let k = 0; k < this.feeds.length; k++) {
      const f = this.feeds[k];
      if (f.curve) automation(f.curve, f.values, time, n, true);
      f.preLane?.read(time, n);
    }
    if (!ramp && !this.pan.length && !this.polarity && this.mute === 1) {
      const first = this.feeds[0];
      const direct =
        this.feeds.length === 1 &&
        !soloFeeds &&
        !first.pre &&
        !first.preLane &&
        !first.curve &&
        first.current === 1 &&
        first.level === 1;
      let lp = this.peakL,
        rp = this.peakR;
      const a = this.leftTrim,
        b = this.rightTrim;
      if (this.gain.length) {
        this.send(true, n, 0);
        automation(this.gain, this.gainValues, time, n, true);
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
    if (this.gain.length) automation(this.gain, this.gainValues, time, n, true);
    if (this.pan.length) automation(this.pan, this.panValues, time, n, false);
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
