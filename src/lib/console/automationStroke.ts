import { curveValue, type AutomationParameter } from './automation';
import { livePlot } from './lanePlot';
import { clamp, maxTime, type Point } from './model';
import { firstPoint, heldCurve, splicePoints } from './pointOps';

// Playback uses continuous ramps for levels and zero-order holds for switches.
// Give non-motorized jumps a short bridge, matching the mixer's live smoothing.
// Return time is separate from this bridge and only applies to Touch.
export const touchReturn = 0.12;
const bridge = 0.003;
const limit = 50000;
const epsilon = 1e-7;

export type RecordingTrace = {
  original: Point[];
  start: number;
  tip: Point;
  plot: (first: number, last: number, scale: number) => Point[];
};

export type StrokeEnd = 'release' | 'stop' | 'wrap';

// A streaming error corridor. An intermediate point can only be dropped if
// the line from the last retained corner still passes through *all* the
// samples within tolerance. Never average independent controls or round
// their times to the UI frame rate.
class Corridor {
  private anchor: Point;
  private low = -Infinity;
  private high = Infinity;
  constructor(private error: number) {}
  reset(anchor: Point) {
    this.anchor = anchor;
    this.low = -Infinity;
    this.high = Infinity;
  }
  accepts(a: Point, b: Point) {
    const { anchor } = this;
    const dt = a.time - anchor.time;
    if (dt <= 0) return false;
    const delta = a.value - anchor.value;
    const low = Math.max(this.low, (delta - this.error) / dt);
    const high = Math.min(this.high, (delta + this.error) / dt);
    const slope = (b.value - anchor.value) / (b.time - anchor.time);
    if (slope < low || slope > high) return false;
    this.low = low;
    this.high = high;
    return true;
  }
}

function thin(points: Point[], count: number) {
  if (points.length <= count) return points;
  if (count < 2) return points.slice(0, count);
  const step = (points.length - 1) / (count - 1);
  return Array.from({ length: count }, (_, i) => points[Math.round(i * step)]);
}

// One punch on one lane. Only the short gesture grows during playback.
// The immutable original, including the path ahead of the playhead, is
// retained until we know the out point. No timed polling for stationary
// faders, long Write passes or held Latch values.
export class AutomationStroke {
  private points: Point[];
  private readonly stepped: boolean;
  private readonly line: Corridor;
  private readonly first: number;
  private readonly entry: Point[];
  private readonly before: number;
  private lastMove: number;
  private cached?: Point[];
  private drawing?: RecordingTrace;
  private override?: Point[];
  private changedFrom = 0;
  private moved = false;
  limited = false;

  constructor(
    readonly parameter: AutomationParameter,
    readonly original: Point[],
    readonly start: number,
    value: number,
    private readonly floor: number,
  ) {
    this.lastMove = start;
    this.stepped = !!(parameter.toggle || parameter.choices || parameter.discrete);
    this.line = new Corridor(Math.min(parameter.step * 0.25, (parameter.max - parameter.min) / 5000));
    this.before = curveValue(parameter, original, start);
    this.points = [{ time: start, value }];
    this.moved = value !== this.before;
    this.line.reset(this.points[0]);
    // Preserve the slope leading into the old point, including when
    // punching in before the first point or in a previously empty lane.
    const guard = Math.max(0, floor, start - (this.stepped ? epsilon : bridge));
    const time = Math.max(0, Math.min(start - epsilon, guard));
    this.first = firstPoint(original, time);
    this.entry = start > 0 ? [{ time, value: curveValue(parameter, original, time) }] : [];
  }

  // A trim with an existing offset can run out of physical fader travel.
  // If its whole history fits an absolute lane, translate the in-progress
  // movement too. Keep every clock position and restart thinning at the tip.
  translated(parameter: AutomationParameter, original: Point[], adjust: (value: number) => number) {
    const next = new AutomationStroke(parameter, original, this.start, adjust(this.points[0].value), this.floor);
    next.points = this.points.map((p) => ({ time: p.time, value: adjust(p.value) }));
    next.line.reset(next.points.at(-1));
    next.lastMove = this.lastMove;
    next.moved = this.moved;
    next.limited = this.limited;
    return next;
  }

  get value() {
    return this.points[this.points.length - 1].value;
  }

  // A scripted pass can request a continuous ramp or a held value. Live
  // hardware and pointer streams infer holds from the gap between events.
  move(time: number, value: number, shape: 'auto' | 'linear' | 'hold' = 'auto') {
    if (value === this.value && (shape !== 'linear' || this.stepped)) return false;
    this.moved = true;
    const n = this.points.length;
    const last = this.points[n - 1];
    if (time <= last.time + epsilon) {
      this.points[n - 1] = { time: last.time, value };
      this.line.reset(this.points[n - 1]);
      this.changedFrom = Math.min(this.changedFrom, n - 1);
    } else {
      // Silence between events is a hold. A fader grabbed again 10 seconds
      // later must never become a 10-second ramp.
      if (
        !this.stepped &&
        (shape === 'hold' || (shape === 'auto' && time - this.lastMove > 0.05)) &&
        time - last.time > bridge
      ) {
        const hold = { time: time - bridge, value: last.value };
        this.points.push(hold);
        this.line.reset(hold);
      }
      const point = { time, value };
      if (!this.stepped && this.line.accepts(last, point)) {
        this.points[n - 1] = point;
        this.changedFrom = Math.min(this.changedFrom, n - 1);
      } else {
        this.line.reset(this.points[this.points.length - 1]);
        this.points.push(point);
      }
    }
    this.lastMove = time;
    if (this.points.length > limit) {
      this.points = thin(this.points, limit >> 1);
      this.drawing = undefined;
      this.line.reset(this.points.at(-1));
      this.changedFrom = 0;
      this.limited = true;
    }
    return true;
  }

  // A live override has constant cost even over a dense underlying curve.
  // Only generators that compile earlier notes and the visible plot need
  // the timeline prefix while the control is still held.
  listen() {
    if (this.parameter.key.startsWith('midi.')) return this.monitor();
    if (this.override?.[0].value !== this.value) this.override = heldCurve(this.original, this.value);
    return this.override;
  }

  fits(test: (value: number) => boolean) {
    return this.entry.every((p) => test(p.value)) && this.points.every((p) => test(p.value));
  }

  // A redraw retains the old curve and a fixed tip. The shared prefix
  // only grows. Thinning replaces the whole array, so earlier renders
  // still see the same vertices without a full copy per pointer event.
  trace(): RecordingTrace {
    const points = this.points;
    const tip = points.at(-1);
    if (this.drawing?.tip === tip) return this.drawing;
    const count = points.length - 1;
    const entry = this.entry[0];
    return (this.drawing = {
      original: this.drawing?.original ?? (this.original.length ? this.original : [{ time: 0, value: this.before }]),
      start: entry?.time ?? this.start,
      tip,
      plot: (first, last, scale) => livePlot(points, count, tip, entry, first, last, scale),
    });
  }

  // Incremental monitor edits use the standard packed curve protocol. Only
  // the changed tail crosses the port, even for a long existing envelope.
  monitor() {
    const n = this.points.length;
    if (!this.cached) {
      this.cached = splicePoints(this.original, this.first, this.original.length, [...this.entry, ...this.points]);
    } else if (this.changedFrom < n) {
      const first = this.first + this.entry.length + this.changedFrom;
      this.cached = splicePoints(this.cached, first, this.cached.length, this.points.slice(this.changedFrom));
    }
    this.changedFrom = n;
    return this.cached;
  }

  finish(time: number, end: StrokeEnd, ceiling = maxTime, preview = false) {
    const { parameter: p, original: old, points, start } = this;
    const last = points.at(-1);
    // Only the material actually played belongs to a write pass. At loop
    // boundaries preserve the following section, even on very short cycles.
    const max = Math.min(ceiling, maxTime);
    const held = end === 'release' ? Math.max(this.stepped || p.timing ? 0.25 : 0.02, time - start) : time - start;
    const stop = clamp(Math.max(last.time, start + held), start, max);
    if (stop <= start) return old;
    const tail = end === 'release' ? touchReturn : bridge;
    const resume = Math.min(max, stop + (this.stepped ? 0 : tail));
    const right = firstPoint(old, resume, true);
    if (!this.moved && curveValue(p, old, stop) === this.before) {
      const first = firstPoint(old, start);
      let i = first;
      while (i < right && old[i].value === this.before) i++;
      if (i === right) return old;
    }
    const exit: Point[] = [];
    const rejoin = curveValue(p, old, resume);
    const out = resume > stop ? stop : Math.max(start, stop - (this.stepped ? epsilon : bridge));
    if (!this.stepped && out > last.time + epsilon) exit.push({ time: out, value: last.value });
    // A final switch exactly on punch-out has no duration. Do not
    // let that zero-length step replace the rest of the recording.
    // The same applies at the exact end of a continuous loop.
    const replaceTip = resume === last.time && rejoin !== last.value;
    if (replaceTip && !this.stepped && points.length > 1) {
      const edge = resume - epsilon;
      if (edge > points[points.length - 2].time) exit.push({ time: edge, value: last.value });
    }
    if (replaceTip || (resume > last.time && (right < old.length || rejoin !== last.value)))
      exit.push({ time: resume, value: rejoin });
    const written = replaceTip ? points.slice(0, -1) : points;

    // Do not spend an overflow budget on unrelated points outside the
    // punch. Preserve those objects even if the original was at capacity.
    const room = limit - (old.length - right + this.first + this.entry.length + exit.length);
    if (!preview && room < written.length) this.limited = true;
    if (room < Math.min(2, written.length)) return old;
    return splicePoints(old, this.first, right, [...this.entry, ...thin(written, room), ...exit]);
  }
}
