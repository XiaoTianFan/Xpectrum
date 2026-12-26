import { automationParameters, curveValue, type AutomationParameter } from './automation';
import { AutomationStroke, type StrokeEnd } from './automationStroke';
import {
  clamp,
  editedSource,
  maxTime,
  mutedDb,
  stripFor,
  type Library,
  type Point,
  type Project,
  type Strip,
  type Track,
} from './model';

export const automationModes = ['read', 'touch', 'latch', 'write'] as const;
export type AutomationMode = (typeof automationModes)[number];
export type Punch = { time: number; lap: number; start: number; end: number };
export type AutomationInput = Record<string, number>;
export type Touch = symbol;
export type Writing = Record<string, string[]>;

// The source track list stays immutable while recording. Share one
// lookup across the recorder, mixer, timeline and parameter popovers.
const positions = new WeakMap<Track[], Map<string, number>>();
export function trackPosition(project: Project, id: string) {
  let index = positions.get(project.tracks);
  if (!index) {
    index = new Map(project.tracks.map((t, i) => [t.id, i]));
    positions.set(project.tracks, index);
  }
  return index.get(id);
}

type Lane = {
  parameter: AutomationParameter;
  old: Point[];
  stroke?: AutomationStroke;
  touch?: Touch;
  owner?: Touch;
  center: boolean;
  keepTrim?: boolean;
};

class Channel {
  lanes = new Map<string, Lane>();
  parameters: Map<string, AutomationParameter>;
  strip: Strip;
  printed: boolean;
  private dirty = true;
  private cached: Track;
  constructor(
    public source: Track,
    private library: Library,
  ) {
    this.read(source);
  }
  private read(t: Track) {
    this.source = t;
    this.printed = !!editedSource(t, this.library);
    this.strip = stripFor(t, this.library);
    this.parameters = new Map(automationParameters(t, this.strip).map((p) => [p.key, p]));
    this.dirty = true;
  }
  rebase(track: Track) {
    if (track === this.source) return;
    const before = this.strip;
    const printed = this.printed;
    this.read(track);
    for (const [key, lane] of this.lanes) {
      if (
        printed !== this.printed ||
        !this.parameters.has(key) ||
        this.strip.bypassed?.[key] ||
        before.curves[key] !== this.strip.curves[key]
      )
        this.lanes.delete(key);
      else if ((key === 'gain' || key === 'pan') && before[key] !== this.strip[key]) {
        lane.center = false;
        lane.keepTrim = false;
        lane.parameter = this.parameters.get(key);
      }
    }
  }

  enter(key: string) {
    let lane = this.lanes.get(key);
    if (lane) return lane;
    const p = this.parameters.get(key);
    if (!p || this.strip.bypassed?.[key]) return;
    const old = this.strip.curves[key] ?? [];
    // A first fader ride moves the static level into the envelope and
    // centers the trim. That preserves the lead-in (including -infinity)
    // and lets the physical fader travel its entire range. Existing trim
    // envelopes keep their manual offset and every untouched point.
    const center = (key === 'pan' || key === 'gain') && !old.length && this.strip[key] !== 0;
    lane = { parameter: center ? { ...p, value: this.strip[key] } : p, old, center };
    this.lanes.set(key, lane);
    return lane;
  }

  input(lane: Lane, value: number) {
    const p = lane.parameter;
    if (!lane.center && (p.key === 'pan' || p.key === 'gain')) {
      const gain = p.key === 'gain';
      if (gain && value <= mutedDb) return mutedDb;
      const offset = this.strip[p.key];
      const relative = value - offset;
      // Preserve additive trim when possible. A base of -18 dB, for
      // example, must not prevent a ride to unity. Recenter only when
      // necessary and when existing audio can still be represented.
      if (!lane.keepTrim && offset && (relative < p.min || relative > p.max || (gain && offset <= mutedDb))) {
        const adjust = (n: number) => (gain && (n <= mutedDb || offset <= mutedDb) ? mutedDb : offset + n);
        const fits = (n: number) => adjust(n) >= p.min && adjust(n) <= p.max;
        if (lane.old.every((point) => fits(point.value)) && (!lane.stroke || lane.stroke.fits(fits))) {
          lane.center = true;
          lane.old = lane.old.map((point) => ({ time: point.time, value: adjust(point.value) }));
          lane.parameter = { ...p, value: offset };
          lane.stroke = lane.stroke?.translated(lane.parameter, lane.old, adjust);
          this.invalidate();
        } else lane.keepTrim = true;
      }
      if (!lane.center) value = relative;
    }
    if (p.toggle || p.discrete || p.choices) value = Math.round(value);
    return clamp(value, p.min, p.max);
  }

  invalidate() {
    this.dirty = true;
  }

  view(snapshot?: Punch) {
    if (!this.dirty && !snapshot) return this.cached;
    const { source, strip } = this;
    let next: Strip;
    for (const [key, lane] of this.lanes) {
      // Holding a fader gives DSP an O(1) override across the whole lane.
      // An agent inspecting a pending pass needs its actual punched span.
      const points =
        snapshot && lane.stroke
          ? lane.stroke.finish(snapshot.time, lane.touch ? 'release' : 'stop', snapshot.end, true)
          : (lane.stroke?.listen() ?? lane.old);
      if (!points.length || points === strip.curves[key]) continue;
      next ??= { ...strip, curves: { ...strip.curves } };
      next.curves[key] = points;
      if (lane.center) next[key] = 0;
    }
    const result = next ? { ...source, [this.printed ? 'edited' : 'mix']: next } : source;
    if (snapshot) return result;
    this.dirty = false;
    return (this.cached = result);
  }
}

// Independent of React, timers and audio hardware. Only a finished pass
// becomes an edit. Touch, Latch and Write can all coexist on one transport.
export class AutomationTake {
  private channels = new Map<string, Channel>();
  private lap = 0;
  private project: Project;
  private cached?: Project;
  private active?: Writing;
  limited = false;

  constructor(
    project: Project,
    private library: Library,
  ) {
    this.project = project;
  }

  rebase(project: Project) {
    if (this.project === project) return;
    this.project = project;
    for (const [id, channel] of this.channels) {
      const track = project.tracks[trackPosition(project, id)];
      if (track) channel.rebase(track);
      else this.channels.delete(id);
    }
    this.cached = undefined;
    this.active = undefined;
  }
  private channel(id: string) {
    let channel = this.channels.get(id);
    if (!channel) {
      const source = this.project.tracks[trackPosition(this.project, id)];
      if (!source) return;
      this.channels.set(id, (channel = new Channel(source, this.library)));
    }
    return channel;
  }

  // Build the parameter map once at arm time. The first movement on a
  // sampler should not need to enumerate its entire pad catalog.
  arm(id: string) {
    this.channel(id);
  }
  private changed(channel: Channel, membership = true) {
    channel.invalidate();
    this.cached = undefined;
    if (membership) this.active = undefined;
  }
  private close(channel: Channel, lane: Lane, at: number, how: StrokeEnd, ceiling = maxTime) {
    const stroke = lane.stroke;
    if (!stroke) return;
    lane.old = stroke.finish(at, how, ceiling);
    this.limited ||= stroke.limited;
    lane.stroke = undefined;
    lane.touch = lane.owner = undefined;
    this.changed(channel);
  }
  // Long background stalls can span many laps. The first end plus one
  // complete held lap is equivalent to writing all the intervening laps.
  advance(at: Punch) {
    if (at.lap <= this.lap) return false;
    const laps = at.lap - this.lap;
    this.lap = at.lap;
    let changed = false;
    for (const channel of this.channels.values()) {
      for (const lane of channel.lanes.values()) {
        if (!lane.stroke) continue;
        const { value } = lane.stroke;
        const { touch, owner } = lane;
        for (let k = 0; k < Math.min(laps, 2); k++) {
          this.close(channel, lane, at.end, 'wrap', at.end);
          lane.stroke = new AutomationStroke(lane.parameter, lane.old, at.start, value, at.start);
          lane.touch = touch;
          lane.owner = owner;
        }
        changed = true;
      }
    }
    return changed;
  }
  // Cut a moving control in two when the transport jumps. Keep its
  // ownership, so a held fader or latched value follows the new position,
  // without drawing a ramp across the skipped audio.
  jump(from: Punch, to: Punch) {
    this.advance(from);
    this.lap = to.lap;
    for (const channel of this.channels.values()) {
      for (const lane of channel.lanes.values()) {
        if (!lane.stroke) continue;
        const { value } = lane.stroke;
        const { touch, owner } = lane;
        this.close(channel, lane, from.time, 'stop', from.end);
        lane.stroke = new AutomationStroke(lane.parameter, lane.old, to.time, value, to.start);
        lane.touch = touch;
        lane.owner = owner;
      }
    }
  }
  // Write overwrites active envelopes from the in point. A device having
  // 500 possible parameters does not create 500 new lanes. Fresh controls
  // are added on first use, and bypassed envelopes are never armed.
  write(id: string, at: Punch) {
    this.advance(at);
    const channel = this.channel(id);
    if (!channel) return;
    for (const key of new Set([...Object.keys(channel.strip.curves), ...channel.lanes.keys()])) {
      if (!channel.strip.curves[key]?.length && !channel.lanes.get(key)?.old.length) continue;
      const lane = channel.enter(key);
      if (!lane || lane.stroke) continue;
      const initial = curveValue(lane.parameter, lane.old, at.time);
      lane.stroke = new AutomationStroke(lane.parameter, lane.old, at.time, initial, at.start);
      this.changed(channel);
    }
  }
  owner(id: string, key: string) {
    return this.channels.get(id)?.lanes.get(key)?.owner;
  }
  input(
    id: string,
    mode: AutomationMode,
    at: Punch,
    values: AutomationInput,
    touch?: Touch,
    shape?: 'linear' | 'hold',
  ) {
    if (mode === 'read') return false;
    this.advance(at);
    const channel = this.channel(id);
    if (!channel) return false;
    let handled = false;
    let displaced: Set<Touch>;
    for (const key in values) {
      if (!Number.isFinite(values[key])) continue;
      const lane = channel.enter(key);
      if (!lane) continue;
      handled = true;
      const value = channel.input(lane, values[key]);
      if (!lane.stroke) {
        lane.stroke = new AutomationStroke(lane.parameter, lane.old, at.time, value, at.start);
        this.changed(channel);
      } else if (lane.stroke.move(at.time, value, shape)) this.changed(channel, false);
      if (lane.owner && lane.owner !== touch) (displaced ??= new Set()).add(lane.owner);
      lane.owner = touch;
      if (mode === 'touch') {
        lane.touch = touch;
        // A select, switch or typed value has no sustained pointer.
        if (!touch) this.close(channel, lane, at.time, 'release', at.end);
      }
    }
    // A local player taking a control from a linked gesture ends its
    // remaining touches at exactly this clock position. Finish all the
    // incoming axes first to preserve their continuous movement.
    if (displaced) for (const previous of displaced) this.release(at, previous);
    return handled;
  }
  release(at: Punch, token: Touch) {
    let changed = this.advance(at);
    for (const channel of this.channels.values()) {
      for (const lane of channel.lanes.values()) {
        if (lane.owner === token) lane.owner = undefined;
        if (lane.touch !== token) continue;
        this.close(channel, lane, at.time, 'release', at.end);
        changed = true;
      }
    }
    return changed;
  }
  punchOut(at: Punch, id?: string) {
    this.advance(at);
    let linked: Set<Touch>;
    for (const [track, channel] of this.channels) {
      if (id && track !== id) continue;
      for (const lane of channel.lanes.values()) {
        if (id && lane.owner) (linked ??= new Set()).add(lane.owner);
        this.close(channel, lane, at.time, lane.touch ? 'release' : 'stop', at.end);
      }
    }
    if (linked) for (const token of linked) this.release(at, token);
  }
  trace(id: string, key: string) {
    return this.channels.get(id)?.lanes.get(key)?.stroke?.trace();
  }
  get writing() {
    if (this.active) return this.active;
    const result: Writing = {};
    for (const [id, channel] of this.channels) {
      for (const [key, lane] of channel.lanes) if (lane.stroke) (result[id] ??= []).push(key);
    }
    return (this.active = result);
  }
  get view() {
    return (this.cached ??= this.snapshot());
  }
  snapshot(at?: Punch, track?: string) {
    const { project } = this;
    let tracks: Track[];
    for (const channel of this.channels.values()) {
      if (track && channel.source.id !== track) continue;
      const next = channel.view(at);
      if (next === channel.source) continue;
      tracks ??= project.tracks.slice();
      tracks[trackPosition(project, channel.source.id)] = next;
    }
    return tracks ? { ...project, tracks } : project;
  }
}
