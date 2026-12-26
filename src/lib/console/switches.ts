import { afterFrame, samples, type Plan } from './graph';
import type { Point } from './model';

// Discrete automation holds the last written value. Resolve it against
// absolute sample frames so playback, seeks and offline blocks agree.
export class SwitchLane {
  readonly values: Float64Array;
  private next = 0;
  private position = -1;
  constructor(
    private readonly points: Point[],
    private readonly rate: number,
    capacity: number,
    private ramp = 0,
  ) {
    this.values = new Float64Array(capacity);
  }
  read(time: number, count: number) {
    const points = this.points,
      values = this.values;
    let next = this.position === time ? this.next : afterFrame(points, time, this.rate);
    for (let i = 0; i < count; ) {
      while (next < points.length && samples(points[next].time, this.rate) <= time + i) next++;
      const until = next < points.length ? samples(points[next].time, this.rate) : Infinity;
      const stop = Math.min(count, until - time);
      const point = points[Math.max(0, next - 1)];
      const target = point.value >= 0.5 ? 1 : 0;
      if (next > 1 && this.ramp > 0) {
        const start = samples(point.time, this.rate);
        const width = Math.min(this.ramp, until - start);
        const end = Math.min(stop, start + width - time);
        if (i < end) {
          let j = next - 2;
          if (samples(points[j].time, this.rate) === start)
            j = Math.max(0, afterFrame(points, start - 1, this.rate) - 1);
          const prev = points[j].value >= 0.5 ? 1 : 0;
          for (; i < end; i++) values[i] = prev + ((target - prev) * (time + i - start + 1)) / width;
        }
      }
      values.fill(target, i, stop);
      i = stop;
    }
    this.position = time + count;
    this.next = next;
    return values;
  }
}

class Paths {
  readonly upstream: Uint8Array;
  readonly downstream: Uint8Array;
  solo = 0;
  constructor(n: number) {
    this.upstream = new Uint8Array(n);
    this.downstream = new Uint8Array(n);
  }
  visit(targets: number[][]) {
    if (!this.solo) return;
    const { upstream, downstream } = this;
    for (let i = 0; i < targets.length; i++) {
      if (!downstream[i]) continue;
      const dest = targets[i];
      for (let j = 0; j < dest.length; j++) downstream[dest[j]] = 1;
    }
    for (let i = targets.length - 1; i >= 0; i--) {
      const dest = targets[i];
      for (let j = 0; j < dest.length; j++) upstream[i] |= upstream[dest[j]];
    }
  }
  channel(i: number) {
    return !this.solo || this.upstream[i] || this.downstream[i] ? 1 : 0;
  }
  feed(i: number, to: number) {
    return !this.solo || this.downstream[i] || this.upstream[to] ? 1 : 0;
  }
}

function fillRamp(
  out: Float32Array,
  from: number,
  to: number,
  first: number,
  stop: number,
  elapsed: number,
  width: number,
) {
  if (from !== to) {
    const end = Math.min(stop, first + width - elapsed);
    while (first < end) out[first++] = from + (to - from) * (++elapsed / width);
  }
  out.fill(to, first, stop);
}

// A solo on an aux enables its sources but excludes parallel feeds.
// Bound each switch ramp by the next event and compute it in absolute
// frames, so that starting a print halfway through the fade is exact.
export class SoloGates {
  private readonly lanes: Point[][];
  private readonly rate: number;
  private readonly targets: number[][];
  private readonly ramp: number;
  private readonly current: Paths;
  private readonly prior: Paths;
  readonly channels: Float32Array[];
  readonly routes: Float32Array[][];
  constructor(plan: Plan, capacity: number) {
    const ids = new Map(plan.channels.map((c, i) => [c.id, i]));
    this.rate = plan.rate;
    this.lanes = plan.channels.map((c) =>
      c.strip.curves.solo?.length ? c.strip.curves.solo : [{ time: 0, value: c.solo ? 1 : 0 }],
    );
    this.ramp = Math.max(1, Math.round(plan.rate * 0.002));
    this.current = new Paths(this.lanes.length);
    this.prior = new Paths(this.lanes.length);
    this.channels = this.lanes.map(() => new Float32Array(capacity));
    this.targets = plan.channels.map((c) => c.routes.map((r) => ids.get(r.target)));
    this.routes = this.targets.map((list) => list.map(() => new Float32Array(capacity)));
  }
  read(time: number, n: number) {
    const { targets, lanes, current, prior } = this;
    for (let start = 0; start < n; ) {
      const at = time + start;
      let next = Infinity,
        event = -Infinity;
      current.solo = 0;
      for (let i = 0; i < lanes.length; i++) {
        const curve = lanes[i];
        const k = afterFrame(curve, at, this.rate);
        if (k < curve.length) next = Math.min(next, samples(curve[k].time, this.rate));
        if (k > 1) event = Math.max(event, samples(curve[k - 1].time, this.rate));
        const on = curve[Math.max(k - 1, 0)].value >= 0.5 ? 1 : 0;
        current.upstream[i] = current.downstream[i] = on;
        current.solo |= on;
      }
      current.visit(targets);
      const width = Math.min(this.ramp, next - event);
      const elapsed = at - event;
      const before = elapsed < width ? prior : current;
      if (before === prior) {
        prior.solo = 0;
        for (let i = 0; i < lanes.length; i++) {
          const k = afterFrame(lanes[i], event - 1, this.rate);
          const on = lanes[i][Math.max(0, k - 1)].value >= 0.5 ? 1 : 0;
          prior.upstream[i] = prior.downstream[i] = on;
          prior.solo |= on;
        }
        prior.visit(targets);
      }
      const stop = Math.min(n, next - time);
      for (let i = 0; i < lanes.length; i++) {
        const a = before.channel(i),
          b = current.channel(i);
        fillRamp(this.channels[i], a, b, start, stop, elapsed, width);
        const dest = targets[i];
        for (let j = 0; j < dest.length; j++) {
          const left = before.feed(i, dest[j]),
            right = current.feed(i, dest[j]);
          // If the entire strip fades, its sends already have the ramp.
          fillRamp(this.routes[i][j], a ? left : right, b ? right : left, start, stop, elapsed, width);
        }
      }
      start = stop;
    }
  }
}
