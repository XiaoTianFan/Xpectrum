import { type AudioEditBuffers, recordSpan, changedSpan, spliceItems } from './arrayEdit';
import type { Point } from './model';
export { recordSpan };
export function splicePoints(points: Point[], start: number, end: number, values: Point[]) {
  return start === end && !values.length ? points : spliceItems(points, start, end, values);
}

export function firstPoint(points: Point[], time: number, after = false) {
  let low = 0,
    high = points.length;
  while (low < high) {
    const i = (low + high) >>> 1;
    if (points[i].time < time || (after && points[i].time === time)) low = i + 1;
    else high = i;
  }
  return low;
}

// Both lists are sorted and unique. An agent stroke overwrites exact
// timestamps only. Keep the original objects on either side so a two-point
// change doesn't rebuild the entire lane or send it across the audio port.
export function mergePoints(points: Point[], edits: Point[]) {
  if (!edits.length) return points;
  if (!points.length) return edits;
  const start = firstPoint(points, edits[0].time);
  const end = firstPoint(points, edits[edits.length - 1].time, true);
  if (edits.length === 1 || start === end) return splicePoints(points, start, end, edits);

  const merged: Point[] = [];
  let i = start;
  for (const edit of edits) {
    while (i < end && points[i].time < edit.time) merged.push(points[i++]);
    if (i < end && points[i].time === edit.time) i++;
    merged.push(edit);
  }
  return splicePoints(points, start, end, merged);
}

export function setPoint(points: Point[], point: Point, replace = -1) {
  const lower = point.time - 1e-6,
    upper = point.time + 1e-6;
  // The common drag remains between its neighbours.
  if (
    replace >= 0 &&
    replace < points.length &&
    (!replace || points[replace - 1].time < lower) &&
    (replace + 1 === points.length || points[replace + 1].time > upper)
  ) {
    const old = points[replace];
    if (old === point || (old.time === point.time && old.value === point.value)) return points;
    const next = points.slice();
    next[replace] = point;
    return recordSpan(points, next, replace, points.length - replace - 1);
  }
  const start = firstPoint(points, lower),
    end = firstPoint(points, upper, true);
  if (replace < 0 || replace >= points.length || (replace >= start && replace < end))
    return splicePoints(points, start, end, [point]);
  // A numeric edit may move a point past its neighbours or onto another point.
  const next = points.slice();
  next.splice(replace, 1);
  next.splice(start - Number(replace < start), end - start, point);
  return recordSpan(points, next, Math.min(start, replace), points.length - Math.max(end, replace + 1));
}

// Only the worker protocol uses a patch. Saved sessions remain plain points.
// A broad selection is packed into pairs of doubles to avoid serializing
// thousands of objects. Small edits need just one slice and no conversion.
// Keep a dense curve in place on both sides of the port while a fader
// is held. Its live replacement is just one scalar. On release, send
// only the punched section against the retained original. Weak keys keep
// these references out of the session, history and subsequent passes.
const retained = new WeakMap<Point[], Point[]>();
export const holdsCurve = (points: Point[]) => retained.has(points);
export function heldCurve(base: Point[], value: number) {
  const curve = [{ time: 0, value }];
  if (base.length >= 64) retained.set(curve, base);
  return curve;
}

export type CurvePatch = { start: number; tail: number; values: Point[] | Float64Array; held?: number };
export function curvePatch(prev: Point[], next: Point[]): CurvePatch {
  const base = retained.get(prev) ?? prev;
  const held = retained.get(next);
  const edit = replacement(base, held ?? next);
  if (held) edit.held = next[0].value;
  return edit;
}

function replacement(prev: Point[], next: Point[]): CurvePatch {
  if (prev === next) return { start: prev.length, tail: 0, values: [] };
  const { start, tail } = changedSpan(prev, next);
  const count = next.length - start - tail;
  if (count < 64) return { start, tail, values: next.slice(start, next.length - tail) };
  const values = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    const p = next[start + i];
    values[2 * i] = p.time;
    values[2 * i + 1] = p.value;
  }
  return { start, tail, values };
}
export function applyCurvePatch(prev: Point[], patch: CurvePatch, buffers?: AudioEditBuffers) {
  const base = retained.get(prev) ?? prev;
  const updated = applyReplacement(base, patch, buffers);
  return patch.held === undefined ? updated : heldCurve(updated, patch.held);
}
function applyReplacement(prev: Point[], { start, tail, values }: CurvePatch, buffers?: AudioEditBuffers) {
  if (!values.length && start + tail === prev.length) return prev;
  let data: Point[];
  if (Array.isArray(values)) data = values;
  else {
    if (buffers) return buffers.applyPacked(prev, start, tail, values);
    data = new Array(values.length / 2);
    for (let i = 0; i < data.length; i++) data[i] = { time: values[2 * i], value: values[2 * i + 1] };
  }
  return buffers ? buffers.apply(prev, start, tail, data) : splicePoints(prev, start, prev.length - tail, data);
}
