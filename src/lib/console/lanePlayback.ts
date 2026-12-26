import type { Point } from './model';

// A running control only has to advance to the next knot. Bound the
// linear walk and binary-search on loop wraps, scrubs or distant seeks.
// This object belongs to a single automation reader, never to the shared
// immutable project or the points sent to other threads.
export class LaneCursor {
  private left = 0;
  constructor(readonly points: Point[]) {}
  read(time: number, step = false): number {
    const p = this.points;
    const end = p.length - 1;
    if (!end || time <= p[0].time) return p[0].value;
    if (time >= p[end].time) return p[end].value;
    let i = this.left;
    const at = step ? time + 1e-9 : time;
    if (i < end && p[i + 1].time <= at) i++;
    if ((i && p[i].time > at) || (i < end && p[i + 1].time <= at)) {
      let a = 0,
        b = p.length;
      while (b - a > 1) {
        const mid = (a + b) >>> 1;
        if (p[mid].time <= at) a = mid;
        else b = mid;
      }
      i = a;
    }
    this.left = i;
    const l = p[i];
    if (step || i === end) return l.value;
    const r = p[i + 1];
    return l.value + ((r.value - l.value) * (time - l.time)) / (r.time - l.time);
  }
}

const bounds = new WeakMap<Point[], { min: number; max: number }>();
export function extreme(points: Point[] | undefined, initial: number, max = true) {
  if (!points?.length) return initial;
  let pair = bounds.get(points);
  if (!pair) {
    let min = Infinity,
      high = -Infinity;
    for (const p of points) {
      min = Math.min(min, p.value);
      high = Math.max(high, p.value);
    }
    pair = { min, max: high };
    bounds.set(points, pair);
  }
  return max ? Math.max(pair.max, initial) : Math.min(pair.min, initial);
}
