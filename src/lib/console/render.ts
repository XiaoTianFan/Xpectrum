import { clamp, dbToGain, MASTER, valueAt, type Point, type Region } from './model';
import { curveFrames, type Channel, type Plan, type Voice } from './graph';
import { Rack } from './inserts';

export type Planes = Float32Array[];
export type Bank = Map<number, Planes>;
export type MonitorRoute = { track: string; left: number; right: number };
export type LiveInput = { routes: MonitorRoute[]; input: Planes; offset: number; gain: number; change: number };
type Feed = { to: ChannelBuffer; pre: boolean; level: number; current: number };
type Windowed = Voice & { left: Float32Array; right: Float32Array };

// Unity centre, identical to Editor for both stereo and dual-mono.
// Pan attenuates only the opposite side, with a cosine taper.
const side = (pan: number) => (pan <= 0 ? 1 : pan >= 100 ? 0 : Math.cos((pan * Math.PI) / 200));

export function renderRange(plan: Plan, range?: Region) {
  const first = range ? Math.max(0, Math.round(range.start * plan.rate)) : 0;
  const end = range ? Math.min(plan.frames, Math.round(range.end * plan.rate)) : plan.frames;
  if (end <= first) throw new Error('The selected range is outside the mix.');
  return { first, end };
}

// Stateful effects (including the linked compressor envelope) need the
// signal leading up to the cut. Warm them without allocating output pages.
export function warmInserts(mixer: Mixer, first: number, step: (n: number) => void) {
  if (
    !first ||
    !mixer.plan.channels.some((c) => {
      const f = c.strip.fx;
      return f.enabled && (f.highpass || f.bass || f.mid || f.treble || f.ratio > 1 || f.room || f.echo);
    })
  )
    return;
  const block = mixer.capacity;
  for (let i = 0; i < first; i += block) {
    mixer.process(i, Math.min(block, first - i));
    if (i % (block * 64) === 0) step(i);
  }
  for (const c of mixer.channels) c.peakL = c.peakR = 0;
}

export class ChannelBuffer {
  readonly left: Float64Array;
  readonly right: Float64Array;
  readonly rack: Rack;
  peakL = 0;
  peakR = 0;
  private rackKey = '';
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
  private pan: Point[] = [];
  private position = 0;

  constructor(
    readonly id: string,
    private rate: number,
    block: number,
  ) {
    this.left = new Float64Array(block);
    this.right = new Float64Array(block);
    this.rack = new Rack(rate);
  }

  configure(c: Channel, bank: Bank, map: Map<string, ChannelBuffer>, reset: boolean) {
    const m = c.strip;
    const key = JSON.stringify(m.fx);
    if (reset || key !== this.rackKey) {
      this.rack.configure(m.fx, reset);
      this.rackKey = key;
    }
    if (this.windows !== c.voices) {
      this.windows = c.voices;
      this.voices = c.voices
        .map((v) => {
          const source = bank.get(v.source);
          if (!source) throw new Error('A clip has no prepared audio.');
          return { ...v, left: source[0], right: source[1] ?? source[0] };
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
      return { to: map.get(r.target), pre: r.pre, level: r.level, current: reset ? r.level : (old?.current ?? 0) };
    });
    this.gain = curveFrames(m.curves.gain, this.rate);
    this.pan = curveFrames(m.curves.pan, this.rate);
    this.position = m.pan;
    this.baseGain = dbToGain(m.gain) * (m.invert ? -1 : 1);
    this.leftTarget = this.baseGain * (this.pan.length ? 1 : side(m.pan));
    this.rightTarget = this.baseGain * (this.pan.length ? 1 : side(-m.pan));
    this.muteTarget = c.muted ? 0 : 1;
    if (reset) {
      this.ramp = 0;
      this.leftTrim = this.leftTarget;
      this.rightTrim = this.rightTarget;
      this.mute = this.muteTarget;
      this.peakL = this.peakR = 0;
    } else this.ramp = Math.max(1, Math.round(0.005 * this.rate));
  }

  private send(pre: boolean, n: number, ramp: number) {
    for (let j = 0; j < this.feeds.length; j++) {
      const f = this.feeds[j];
      if (f.pre !== pre || (!f.current && !f.level)) continue;
      const l = f.to.left,
        r = f.to.right;
      let value = f.current;
      const step = ramp ? (f.level - value) / ramp : 0;
      for (let i = 0; i < n; i++) {
        if (i < ramp) value += step;
        l[i] += this.left[i] * value;
        r[i] += this.right[i] * value;
      }
      f.current = n >= ramp ? f.level : value;
    }
  }

  process(time: number, n: number) {
    const l = this.left,
      r = this.right;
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
      const delta = time + v.delta;
      if (!v.fadeIn && !v.fadeOut) {
        for (let i = start - time; i < stop - time; i++) {
          l[i] += v.left[i + delta] * v.gain;
          r[i] += v.right[i + delta] * v.gain;
        }
      } else {
        for (let i = start - time; i < stop - time; i++) {
          const a = time + i - v.first,
            b = v.last - time - i - 1;
          let gain = v.gain;
          if (a < v.fadeIn) gain *= Math.sin((Math.PI * 0.5 * a) / v.fadeIn);
          if (b < v.fadeOut) gain *= Math.sin((Math.PI * 0.5 * b) / v.fadeOut);
          l[i] += v.left[i + delta] * gain;
          r[i] += v.right[i + delta] * gain;
        }
      }
    }
    this.rack.process(l, r, n);
    const ramp = this.ramp;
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
    let lp = this.peakL,
      rp = this.peakR;
    const dl = ramp ? (this.leftTarget - this.leftTrim) / ramp : 0,
      dr = ramp ? (this.rightTarget - this.rightTrim) / ramp : 0;
    for (let i = 0; i < n; i++) {
      if (i < ramp) {
        this.leftTrim += dl;
        this.rightTrim += dr;
      }
      let left = this.leftTrim,
        right = this.rightTrim;
      if (this.gain.length) {
        const scale = dbToGain(valueAt(this.gain, time + i, 0));
        left *= scale;
        right *= scale;
      }
      if (this.pan.length) {
        const pan = clamp(this.position + valueAt(this.pan, time + i, 0), -100, 100);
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
  constructor(
    public plan: Plan,
    public bank: Bank,
    readonly capacity = 2048,
  ) {
    this.update(plan, true);
  }
  update(plan: Plan, reset = false) {
    this.plan = plan;
    const map = new Map<string, ChannelBuffer>();
    this.channels = plan.channels.map((c) => {
      const node = this.nodes.get(c.id) ?? new ChannelBuffer(c.id, plan.rate, this.capacity);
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
    for (let i = 0; i < channels.length; i++) {
      channels[i].left.fill(0, 0, n);
      channels[i].right.fill(0, 0, n);
    }
    // Feed the real strip before inserts. Never route the monitored signal
    // back to the recorder or create a second path to the speakers.
    if (live)
      for (let k = 0; k < live.routes.length; k++) {
        const route = live.routes[k];
        const node = this.nodes.get(route.track);
        const left = live.input[route.left],
          right = live.input[route.right];
        if (!node || !left || !right) continue;
        let gain = live.gain;
        for (let i = 0; i < n; i++) {
          gain += live.change;
          node.left[i] += left[live.offset + i] * gain;
          node.right[i] += right[live.offset + i] * gain;
        }
      }
    for (let i = 0; i < channels.length; i++) channels[i].process(time, n);
  }
}
