import { clamp, withPoint, type Point } from './model';

export type DrawTool = 'point' | 'pencil' | 'line' | 'erase';

// A pencil replaces only the section the user has crossed. Drawing back
// over a stroke overwrites it, and never leaves coincident sample times.
export function stroke(points: Point[], a: Point, b: Point, eraseRadius = 0) {
  const lo = Math.min(a.time, b.time) - eraseRadius,
    hi = Math.max(a.time, b.time) + eraseRadius;
  const next = points.filter((p) => p.time < lo - 1e-6 || p.time > hi + 1e-6);
  if (eraseRadius) return next.length === points.length ? points : next;
  return withPoint(withPoint(next, a), b);
}

export function editCurve(
  points: Point[],
  path: Point[],
  mode: DrawTool,
  hit: number,
  start: Point,
  now: Point,
  resolution: number,
) {
  if (mode === 'point') return withPoint(points, now, hit);
  if (mode === 'line') return stroke(points, start, now);
  const prev = path.at(-1) ?? start;
  if (mode === 'erase') {
    path[0] = now;
    return stroke(points, prev, now, resolution * 7);
  }
  // Decimate very closely spaced pointer samples at screen resolution.
  if (path.length > 1 && Math.abs(now.time - prev.time) < resolution * 2) path.pop();
  const last = path.at(-1) ?? start;
  path.push(now);
  return stroke(points, last, now);
}

export function firstPoint(points: Point[], time: number) {
  let low = 0,
    high = points.length;
  while (low < high) {
    const i = (low + high) >>> 1;
    if (points[i].time < time) low = i + 1;
    else high = i;
  }
  return low;
}

// Retain the two bounding neighbours for interpolation, but never mount
// thousands of HTML handles when the timeline is zoomed far out.
export function visibleCurve(points: Point[], first: number, last: number, scale: number, showHandles = true) {
  const start = Math.max(0, firstPoint(points, first) - 1);
  const stop = Math.min(points.length, firstPoint(points, last) + 1);
  const handles: number[] = [];
  const plot: Point[] = [];
  let prior = -Infinity;
  for (let i = start; i < stop; i++) {
    const p = points[i];
    if (showHandles && p.time >= first && p.time <= last && (p.time - prior) * scale >= 9) {
      handles.push(i);
      prior = p.time;
    }
    if (plot.length && i !== stop - 1 && i > start + 1 && p.time - plot.at(-1).time < 0.5 / scale) continue;
    plot.push(p);
  }
  return { handles, plot };
}

export function toggleAt(points: Point[], time: number, base: number) {
  if (!points.length) return base;
  return points[clamp(firstPoint(points, time + 1e-9) - 1, 0, points.length - 1)].value;
}
