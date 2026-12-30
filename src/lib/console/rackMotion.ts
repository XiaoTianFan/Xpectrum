import { afterFrame, samples } from './graph';
import type { Strip, Point } from './model';
import {
  insertRange,
  insertGroups,
  insertIds,
  toneShapes,
  toneKeys,
  type InsertId,
  type ShapeKey,
  type FxKey,
  type ResolvedInsert,
} from './rack';

// Work from integer timeline frames. Each interpolator runs on a fixed
// grid or an earlier automation knot. Neither the 128-frame device quantum
// nor the size of an offline render block changes a segment boundary.
const stride = 32;
const groupKeys = insertIds.map(
  (id) =>
    [
      'enabled',
      ...Object.keys(insertGroups[id]),
      ...(id === 'eq' ? toneKeys.map((band) => band + 'Shape') : []),
    ] as (keyof ResolvedInsert)[],
);

type Lane = {
  key: FxKey | ShapeKey;
  at: number;
  next: number;
  points: Point[];
  switched: boolean;
  shape: boolean;
  group: InsertId | 'all';
  index: number;
};
export class InsertAutomation {
  private lanes: Lane[] = [];
  eq = false;
  compressor = false;
  echo = false;
  reverb = false;
  resonator = false;
  wetResonator = false;
  wetDelay = false;
  wetRoom = false;
  readonly fade = { eq: 0, compressor: 0, echo: 0, reverb: 0, resonator: 0 };
  private ramp: number;
  through = -Infinity;
  start = -Infinity;
  constructor(
    curves: Strip['curves'],
    private rate: number,
  ) {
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
        at: -Infinity,
        next: samples(points[0].time, rate),
        points,
        switched: shape || !!range.toggle,
        shape,
        group,
        index: -1,
      });
      if (group === 'all') for (const id of insertIds) this[id] = true;
      else this[group] = true;
      if (key === 'echo') this.wetDelay = true;
      if (key === 'resonance') this.wetResonator = true;
      if (key === 'room') this.wetRoom = true;
    }
  }
  get active() {
    return !!this.lanes.length;
  }
  // Revisions arrive between audio callbacks. Compare the actual setting
  // at the handoff, including points earlier than the playhead. An edit
  // to a future knot or another insert must not restart an unrelated ramp.
  retarget(frame: number, old: ResolvedInsert, from: ResolvedInsert, to: ResolvedInsert) {
    this.segment(frame, from, to, false);
    for (let i = 0; i < insertIds.length; i++) {
      const id = insertIds[i];
      if (!this[id]) continue;
      for (const key of groupKeys[i]) {
        if (old[key] === from[key]) continue;
        this.fade[id] = frame + this.ramp;
        break;
      }
    }
  }
  segment(frame: number, from: ResolvedInsert, target: ResolvedInsert, continuous: boolean) {
    // Look up each lane just once. Keep an index on sequential playback
    // and binary search on jumps. Last point wins at a rounded collision.
    let end = Infinity;
    if (!continuous) this.fade.eq = this.fade.compressor = this.fade.echo = this.fade.reverb = this.fade.resonator = 0;
    for (let j = 0; j < this.lanes.length; j++) {
      const lane = this.lanes[j],
        points = lane.points,
        previous = lane.index;
      let k = previous;
      if (frame < lane.at || frame >= lane.next) {
        if (frame >= lane.next && (k + 2 >= points.length || samples(points[k + 2].time, this.rate) > frame)) k++;
        else k = afterFrame(points, frame, this.rate) - 1;
        lane.index = k;
        lane.at = k < 0 ? -Infinity : samples(points[k].time, this.rate);
        lane.next = k + 1 < points.length ? samples(points[k + 1].time, this.rate) : Infinity;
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
        if (lane.group === 'all')
          this.fade.eq = this.fade.compressor = this.fade.echo = this.fade.reverb = this.fade.resonator = until;
        else this.fade[lane.group] = until;
      }
      if (k + 1 === points.length) continue;
      end = Math.min(end, lane.next);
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
      const { index: i, key, points, at, next, switched, shape } = this.lanes[j];
      const a = points[Math.max(0, i)].value;
      if (shape) {
        target[key as ShapeKey] = from[key as ShapeKey] = toneShapes[Math.round(a)];
      } else if (switched) {
        (target[key] as boolean) = (from[key] as boolean) = a >= 0.5;
      } else if (i < 0 || i + 1 === points.length || a === points[i + 1].value) {
        (target[key] as number) = (from[key] as number) = a;
      } else {
        const b = points[i + 1].value;
        const slope = (b - a) / (next - at);
        (from[key] as number) = a + (frame - at) * slope;
        (target[key] as number) = end === next ? b : a + (end - at) * slope;
      }
    }
    return end === Infinity ? 0 : end - frame;
  }
}
