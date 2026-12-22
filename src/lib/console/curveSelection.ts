import { fraction, parameterAt, type AutomationParameter } from './automation';
import { clamp, maxTime, type Point } from './model';
import { firstPoint, recordSpan, splicePoints } from './pointOps';

export type CurveSelection = { track: string; key: string; start: number; end: number };

// Time-based focus also works when handles were decimated for display. The
// end time is inclusive. No point ids or references survive in the history.
export function selectedSpan(points: Point[], range: CurveSelection) {
  const first = firstPoint(points, range.start - 1e-9);
  const end = firstPoint(points, range.end + 1e-9, true);
  return { first, end, count: end - first };
}
export function removeSelection(points: Point[], range: CurveSelection) {
  const { first, end } = selectedSpan(points, range);
  return splicePoints(points, first, end, []);
}

// Prepare once per drag. Always transform the original points, so rounding
// and clamping are reversible and cannot flatten peaks on the return trip.
export function pointMotion(points: Point[], range: CurveSelection, p: AutomationParameter, extent = maxTime) {
  const { first, end, count } = selectedSpan(points, range);
  const a = points[first]?.time,
    b = points[end - 1]?.time;
  const before = first ? points[first - 1].time + 1.01e-6 : 0;
  const after = end < points.length ? points[end].time - 1.01e-6 : extent;
  let low = Infinity,
    high = -Infinity;
  for (let i = first; i < end; i++) {
    const v = points[i].value;
    if (v < low) low = v;
    if (v > high) high = v;
  }
  const log = !!(p.log && p.min > 0);
  const floor = count ? -fraction(p, low) : 0;
  const ceil = count ? 1 - fraction(p, high) : 0;
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  return (seconds: number, fractionDelta: number) => {
    if (!count) return { points, range };
    // Never swallow, overwrite or reorder the points just outside a drag.
    const dt = clamp(seconds, Math.min(0, before - a), Math.max(0, after - b));
    const df = clamp(fractionDelta, floor, ceil);
    const dv = clamp(round(Math.round((df * (p.max - p.min)) / p.step) * p.step), p.min - low, p.max - high);
    if (!dt && !(log ? df : dv)) return { points, range };
    const out = points.slice();
    let changed = false;
    for (let i = first; i < end; i++) {
      const point = points[i];
      let value = point.value;
      if (log && df) value = parameterAt(p, fraction(p, value) + df);
      else if (!log && dv) value = clamp(round(value + dv), p.min, p.max);
      if (dt || value !== point.value) {
        out[i] = { time: point.time + dt, value };
        changed = true;
      }
    }
    if (!changed) return { points, range };
    return {
      points: recordSpan(points, out, first, points.length - end),
      range: dt
        ? {
            ...range,
            start: Math.min(a + dt, Math.max(before, range.start + dt)),
            end: Math.max(b + dt, Math.min(after, range.end + dt)),
          }
        : range,
    };
  };
}

export function nudgePoints(
  points: Point[],
  range: CurveSelection,
  p: AutomationParameter,
  seconds: number,
  steps: number,
) {
  const { first, end, count } = selectedSpan(points, range);
  if (!count) return { points, range };
  let delta = (steps * p.step) / (p.max - p.min);
  // A keyboard step is one native unit even on a logarithmic axis. Base
  // the ratio on the lowest selected value, preserving frequency intervals.
  if (p.log && p.min > 0 && steps) {
    let ref = points[first].value;
    for (let i = first + 1; i < end; i++) ref = Math.min(ref, points[i].value);
    delta = fraction(p, ref + steps * p.step) - fraction(p, ref);
  }
  return pointMotion(points, range, p)(seconds, delta);
}
