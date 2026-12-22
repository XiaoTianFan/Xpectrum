import type { Strip, Point } from './model';
import {
  insertRange,
  insertGroups,
  insertIds,
  toneShapes,
  type InsertId,
  type ShapeKey,
  type FxKey,
  type ResolvedInsert,
} from './rack';

// Work from integer timeline frames. Each interpolator runs on a fixed
// grid or an earlier automation knot. Neither the 128-frame device quantum
// nor the size of an offline render block changes a segment boundary.
const stride = 32;
const frames = new WeakMap<Point[], { rate: number; time: Float64Array }>();
type Lane = {
  key: FxKey | ShapeKey;
  time: Float64Array;
  points: Point[];
  switched: boolean;
  shape: boolean;
  group: InsertId | 'all';
  index: number;
};
function compile(points: Point[], rate: number) {
  const cached = frames.get(points);
  if (cached?.rate === rate) return cached.time;
  const time = Float64Array.from(points, (p) => Math.round(p.time * rate + 1e-5));
  frames.set(points, { rate, time });
  return time;
}

export class InsertAutomation {
  private lanes: Lane[] = [];
  eq = false;
  compressor = false;
  echo = false;
  reverb = false;
  wetDelay = false;
  wetRoom = false;
  readonly fade = { eq: 0, compressor: 0, echo: 0, reverb: 0 };
  private ramp: number;
  through = -Infinity;
  start = -Infinity;
  constructor(curves: Strip['curves'], rate: number) {
    this.ramp = Math.max(1, Math.round(rate * 0.003));
    for (const id of Object.keys(curves)) {
      const points = curves[id];
      const range = insertRange(id);
      if (!points?.length || !range) continue;
      const key = id.slice(3) as FxKey | ShapeKey;
      const shape = !!range.choices;
      const group =
        key === 'enabled' ? 'all' : shape ? 'eq' : insertIds.find((g) => Object.hasOwn(insertGroups[g], key));
      if (!group) continue;
      this.lanes.push({
        key,
        time: compile(points, rate),
        points,
        switched: shape || !!range.toggle,
        shape,
        group,
        index: -1,
      });
      if (group === 'all') for (const id of insertIds) this[id] = true;
      else this[group] = true;
      if (key === 'echo') this.wetDelay = true;
      if (key === 'room') this.wetRoom = true;
    }
  }
  get active() {
    return !!this.lanes.length;
  }
  segment(frame: number, from: ResolvedInsert, target: ResolvedInsert, continuous: boolean) {
    // Look up each lane just once. Keep an index on sequential playback
    // and binary search on jumps. Last point wins at a rounded collision.
    let end = Infinity;
    if (!continuous) this.fade.eq = this.fade.compressor = this.fade.echo = this.fade.reverb = 0;
    for (let j = 0; j < this.lanes.length; j++) {
      const lane = this.lanes[j],
        time = lane.time;
      const previous = lane.index;
      let k = previous;
      if ((k >= 0 && time[k] > frame) || (k + 1 < time.length && time[k + 1] <= frame)) {
        if (k + 1 < time.length && time[k + 1] <= frame && (k + 2 >= time.length || time[k + 2] > frame)) k++;
        else {
          let lo = 0,
            hi = time.length;
          while (lo < hi) {
            const m = (lo + hi) >>> 1;
            if (time[m] <= frame) lo = m + 1;
            else hi = m;
          }
          k = lo - 1;
        }
        lane.index = k;
      }
      // Start a short de-zipper exactly at the switch. A continuous
      // parameter in another lane may introduce earlier boundaries.
      if (
        continuous &&
        lane.switched &&
        previous !== k &&
        lane.points[Math.max(0, previous)].value !== lane.points[Math.max(0, k)].value
      ) {
        const until = frame + this.ramp;
        if (lane.group === 'all') this.fade.eq = this.fade.compressor = this.fade.echo = this.fade.reverb = until;
        else this.fade[lane.group] = until;
      }
      if (k + 1 === time.length) continue;
      end = Math.min(end, time[k + 1]);
      if (k >= 0 && !lane.switched && lane.points[k].value !== lane.points[k + 1].value)
        end = Math.min(end, (Math.floor(frame / stride) + 1) * stride);
    }
    for (let i = 0; i < insertIds.length; i++) {
      const until = this.fade[insertIds[i]];
      if (until > frame) end = Math.min(end, until);
    }
    this.start = frame;
    this.through = end;
    for (let j = 0; j < this.lanes.length; j++) {
      const { index: i, key, points, time, switched, shape } = this.lanes[j];
      const a = points[Math.max(0, i)].value;
      if (shape) {
        target[key as ShapeKey] = from[key as ShapeKey] = toneShapes[Math.round(a)];
      } else if (switched) {
        (target[key] as boolean) = (from[key] as boolean) = a >= 0.5;
      } else if (i < 0 || i + 1 === time.length || a === points[i + 1].value) {
        (target[key] as number) = (from[key] as number) = a;
      } else {
        const b = points[i + 1].value;
        const slope = (b - a) / (time[i + 1] - time[i]);
        (from[key] as number) = a + (frame - time[i]) * slope;
        (target[key] as number) = end === time[i + 1] ? b : a + (end - time[i]) * slope;
      }
    }
    return end === Infinity ? 0 : end - frame;
  }
}
