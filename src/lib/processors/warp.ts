import type { SelectionArea } from '../../store';
import type { SampleSpan } from '../dsp/audition';

export type Point = { x: number; y: number };
export type Pitch = { kind: 'pitch'; semitones: number; cents: number; automate: boolean; line: Point[] };
export type Stretch = {
  kind: 'stretch';
  algorithm: 'music' | 'rhythm';
  preserve: boolean;
  range: number;
  percent: number;
  pins: Point[];
};
export const flat = (): Point[] => [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
];
export const straight = (): Point[] => [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
];

// Pins in the UI are normalized to the chosen interval. Stored time maps
// use absolute seconds (x before, y after), including untouched ends.
export function segment(points: Point[], value: number, reverse = false) {
  const key = reverse ? 'y' : 'x';
  let lo = 0,
    hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (points[mid][key] <= value) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function mapTime(points: Point[] | undefined, value: number, reverse = false) {
  if (!points?.length) return value;
  const k = segment(points, value, reverse),
    a = points[k],
    b = points[k + 1];
  if (reverse && a.y === b.y) return a.x;
  return reverse
    ? a.x + ((b.x - a.x) * (value - a.y)) / (b.y - a.y)
    : a.y + ((b.y - a.y) * (value - a.x)) / (b.x - a.x);
}

export function makeWarp(opt: Stretch, span: SampleSpan, rate: number, length: number) {
  const start = span.start / rate,
    duration = (span.end - span.start) / rate;
  const output = Math.max(1, Math.round((duration * rate * opt.percent) / 100)) / rate;
  const map = opt.pins.map(({ x, y }) => ({ x: start + x * duration, y: start + y * output }));
  if (start > 0) map.unshift({ x: 0, y: 0 });
  if (span.end < length) map.push({ x: length / rate, y: (length - span.end) / rate + start + output });
  return map;
}

// Compose edits without losing a previous bend on a second stretch.
export function joinWarps(previous: Point[] | undefined, warp: Point[]) {
  if (!previous) return warp;
  const times = [...previous.map((p) => p.x), ...warp.map((p) => mapTime(previous, p.x, true))].sort((a, b) => a - b);
  return times
    .filter((t, i) => !i || t - times[i - 1] > 1e-8)
    .map((t) => ({ x: t, y: mapTime(warp, mapTime(previous, t)) }));
}

export function mapRegions(areas: SelectionArea[], map: Point[]) {
  const end = map.at(-1);
  const convert = (x: number) => mapTime(map, x * end.x) / end.y;
  return areas.map((s) => ({
    ...s,
    startX: convert(s.startX),
    endX: convert(s.endX),
    brushSizeXNorm: s.brushSizeXNorm && (s.brushSizeXNorm * end.x) / end.y,
    points: s.points?.map((p) => ({ ...p, x: convert(p.x) })),
  }));
}
