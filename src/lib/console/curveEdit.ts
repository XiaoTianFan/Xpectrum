import { denseCurve } from './lanePlot';
import { clamp, withPoint, type Point } from './model';
import { firstPoint, splicePoints } from './pointOps';
export { firstPoint };

export type DrawTool = 'point' | 'pencil' | 'line' | 'erase';

// A pencil replaces only the section the user has crossed. Drawing back
// over a stroke overwrites it, and never leaves coincident sample times.
export function stroke(points: Point[], a: Point, b: Point, eraseRadius = 0) {
  const lo = Math.min(a.time, b.time) - eraseRadius,
    hi = Math.max(a.time, b.time) + eraseRadius;
  const first = firstPoint(points, lo - 1e-6),
    end = firstPoint(points, hi + 1e-6, true);
  if (eraseRadius) return splicePoints(points, first, end, []);
  const data = Math.abs(a.time - b.time) <= 1e-6 ? [b] : a.time < b.time ? [a, b] : [b, a];
  return splicePoints(points, first, end, data);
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

// Retain the two bounding neighbours for interpolation, but never mount
// thousands of HTML handles when the timeline is zoomed far out.
export function visibleCurve(points: Point[], first: number, last: number, scale: number, showHandles = true) {
  const start = Math.max(0, firstPoint(points, first) - 1);
  const stop = Math.min(points.length, firstPoint(points, last) + 1);
  if (stop - start > 3000 && scale > 0 && (last - first) * scale <= 10000)
    return denseCurve(points, first, last, scale, showHandles);
  const handles: number[] = [];
  const plot: Point[] = [];
  let prior = -Infinity;
  let group = start,
    low = start,
    high = start,
    boundary = -Infinity;
  // A single narrow boost or dip may be the entire reason for a curve.
  // Keep both extrema in time order, even at subpixel zoom, and preserve
  // entry/exit values for stepped lanes. Bound the SVG to four per pixel.
  const finish = (end: number) => {
    if (end <= group) return;
    plot.push(points[group]);
    const first = Math.min(low, high),
      last = Math.max(low, high);
    if (first > group && first < end - 1) plot.push(points[first]);
    if (last > group && last < end - 1 && last !== first) plot.push(points[last]);
    if (end - 1 > group) plot.push(points[end - 1]);
  };
  for (let i = start; i < stop; i++) {
    const p = points[i];
    if (showHandles && p.time >= first && p.time <= last && (p.time - prior) * scale >= 9) {
      handles.push(i);
      prior = p.time;
    }
    if (p.time >= boundary) {
      finish(i);
      group = low = high = i;
      boundary = p.time + 1 / scale;
    } else if (p.value < points[low].value) low = i;
    else if (p.value > points[high].value) high = i;
  }
  finish(stop);
  return { handles, plot };
}

export function toggleAt(points: Point[], time: number, base: number) {
  if (!points.length) return base;
  return points[clamp(firstPoint(points, time + 1e-9) - 1, 0, points.length - 1)].value;
}
