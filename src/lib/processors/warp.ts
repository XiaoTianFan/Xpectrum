import type { SelectionArea } from '../../store';
import type { SampleSpan } from '../dsp/audition';

// Only time maps carry logSpeedRatio, the natural log of the source
// speed change between this knot and the next. Pins remain linear.
export type Point = { x: number; y: number; logSpeedRatio?: number };
export type Pitch = { kind: 'pitch'; semitones: number; cents: number; automate: boolean; line: Point[] };
export type Stretch = {
  kind: 'stretch';
  algorithm: 'music' | 'rhythm';
  preserve: boolean;
  mode: 'interval' | 'curve';
  curve: Point[];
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

export function timeline(edit: Pitch | Stretch) {
  return edit.kind === 'pitch' ? edit.line : edit.mode === 'curve' ? edit.curve : edit.pins;
}

export function withTimeline(edit: Pitch | Stretch, points: Point[]): Pitch | Stretch {
  if (edit.kind === 'pitch') return { ...edit, line: points };
  return edit.mode === 'curve' ? { ...edit, curve: points } : { ...edit, pins: points };
}

export function neutralTime(edit: Pitch | Stretch) {
  if (edit.kind === 'pitch') {
    const base = edit.semitones + edit.cents / 100;
    return edit.automate && edit.line.length ? edit.line.every((p) => Math.abs(base + p.y) < 1e-10) : base === 0;
  }
  if (edit.mode === 'curve') return edit.curve.every((p) => Math.abs(edit.percent * 2 ** p.y - 100) < 1e-8);
  return edit.percent === 100 && edit.pins.every((p) => p.x === p.y);
}

// Time maps use absolute seconds (x before, y after).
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
  // Integrate between knots exactly, in either direction. Preserve
  // linear extrapolation outside the file for latency compensation.
  const h = a.logSpeedRatio;
  if (h && value >= (reverse ? a.y : a.x) && value <= (reverse ? b.y : b.x)) {
    const factor = Math.expm1(h);
    return reverse
      ? a.x + ((b.x - a.x) * Math.expm1((h * (value - a.y)) / (b.y - a.y))) / factor
      : a.y + ((b.y - a.y) * Math.log1p((factor * (value - a.x)) / (b.x - a.x))) / h;
  }
  return reverse
    ? a.x + ((b.x - a.x) * (value - a.y)) / (b.y - a.y)
    : a.y + ((b.y - a.y) * (value - a.x)) / (b.x - a.x);
}

// Curve points live on the displayed output timeline. A vertical unit is
// a doubling of local duration. Integrate the reciprocal (source speed)
// along each straight line so the sound stays under the drawn envelope.
// The closed form also gives the exact total, independent of zoom or FFT size.
function sourceDistance(a: Point, b: Point, fraction = 1) {
  const slope = (a.y - b.y) * Math.LN2;
  return (b.x - a.x) * 2 ** -a.y * (slope ? Math.expm1(slope * fraction) / slope : fraction);
}

export function stretchDistance(opt: Stretch) {
  let distance = 1;
  if (opt.mode === 'curve') {
    distance = 0;
    for (let i = 1; i < opt.curve.length; i++) distance += sourceDistance(opt.curve[i - 1], opt.curve[i]);
  }
  return distance;
}

export function stretchFrames(opt: Stretch, length: number) {
  return Math.max(1, Math.round((length * opt.percent) / (100 * stretchDistance(opt))));
}

function curveMap(curve: Point[], output: number) {
  const points: Point[] = [{ x: 0, y: 0 }];
  let distance = 0;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1],
      b = curve[i];
    // Bound the speed increment to about 0.3%. Short strokes need at
    // most one knot per millisecond. Flat sections need only their ends.
    const steps = Math.max(1, Math.ceil(Math.min(256 * Math.abs(b.y - a.y), (b.x - a.x) * output * 1000)));
    for (let j = 1; j <= steps; j++) {
      const f = j / steps;
      if (a.y !== b.y) points.at(-1).logSpeedRatio = ((a.y - b.y) * Math.LN2) / steps;
      points.push({ x: distance + sourceDistance(a, b, f), y: j === steps ? b.x : a.x + (b.x - a.x) * f });
    }
    distance = points.at(-1).x;
  }
  for (const p of points) p.x /= distance;
  return points;
}

export function makeWarp(opt: Stretch, span: SampleSpan, rate: number, length: number) {
  const start = span.start / rate,
    duration = (span.end - span.start) / rate;
  const output = stretchFrames(opt, span.end - span.start) / rate;
  const points = opt.mode === 'curve' ? curveMap(opt.curve, output) : opt.pins;
  const map = points.map((p) => ({ ...p, x: start + p.x * duration, y: start + p.y * output }));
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

export function mapRegions(areas: SelectionArea[], map: Point[], duration = map.at(-1).y) {
  const end = map.at(-1);
  const convert = (x: number) => mapTime(map, x * end.x) / duration;
  return transformRegions(areas, convert, end.x / duration);
}

// Preserve absolute sample positions when only the available tail changes.
export function scaleRegions(areas: SelectionArea[], ratio: number) {
  if (ratio === 1 || !areas.length) return areas;
  return transformRegions(areas, (x) => x * ratio, ratio, true);
}

function transformRegions(areas: SelectionArea[], convert: (x: number) => number, scale: number, preserveBands = false) {
  return areas.map((s) => preserveBands && s.type === 'frequency' ? s : ({
    ...s,
    startX: convert(s.startX),
    endX: convert(s.endX),
    brushSizeXNorm: s.brushSizeXNorm && s.brushSizeXNorm * scale,
    points: s.points?.map((p) => ({ ...p, x: convert(p.x) })),
  }));
}

// Anchors follow the rendered sound. A fresh edit starts at unity so reopening
// the tool cannot stretch the same intervals a second time. Keep both modes.
export function rebaseStretch(tool: Stretch, warp: Point[], duration: number, automatic = false): Stretch {
  const source = warp.at(-1).x;
  const at = (x: number) => Math.min(1, Math.max(0, mapTime(warp, x * source) / duration));
  const points = tool.pins.map((p) => at(p.x));
  if (automatic) for (const p of warp) points.push(p.y / duration);
  const anchors = [0, ...points.filter((x) => x > 0 && x < 1 - 1e-10).sort((a, b) => a - b), 1].filter(
    (x, i, list) => !i || x - list[i - 1] > 1e-10,
  );
  const pins = anchors.map((x) => ({ x, y: x }));
  const curve = tool.curve
    .map((p, i) => ({
      x: i === 0 ? 0 : i === tool.curve.length - 1 ? 1 : tool.mode === 'curve' && !automatic ? p.x : at(p.x),
      y: 0,
    }))
    .filter((p, i, list) => !i || p.x > list[i - 1].x);
  return {
    ...tool,
    percent: 100,
    pins,
    curve,
    ...(automatic && warp.length > 2
      ? { mode: 'interval' as const, algorithm: 'rhythm' as const, preserve: true }
      : {}),
  };
}
