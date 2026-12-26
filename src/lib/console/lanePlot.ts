import type { Point } from './model';
import { changedSpan } from './arrayEdit';
import { firstPoint } from './pointOps';

// Anchor bins in project time so a small pan doesn't drop a brief peak
// into a different column. Store only the visible page plus overscan,
// not a second copy of an entire recording at every zoom.
type Page = {
  source: Point[];
  scale: number;
  lo: number;
  hi: number;
  path: Point[];
  handles?: { first: number; last: number; indices: number[] };
};
const pages = new WeakMap<Point[], Page>();
// Gesture revisions normally share at least one endpoint. The endpoint
// is only a hint. Verify shared spans before reusing a single bin.
const latest = new WeakMap<Point, WeakRef<Page>>();

function binStart(points: Point[], bin: number, scale: number) {
  let lo = 0,
    hi = points.length;
  while (lo < hi) {
    const i = (lo + hi) >>> 1;
    if (Math.floor(points[i].time * scale) < bin) lo = i + 1;
    else hi = i;
  }
  return lo;
}
function project(points: Point[], scale: number, first: number, end: number, out: Point[]) {
  let i = first;
  while (i < end) {
    const start = i++;
    const pixel = Math.floor(points[start].time * scale);
    let min = start,
      max = start;
    while (i < end && Math.floor(points[i].time * scale) === pixel) {
      if (points[i].value < points[min].value) min = i;
      else if (points[i].value > points[max].value) max = i;
      i++;
    }
    out.push(points[start]);
    const a = Math.min(min, max),
      b = Math.max(min, max);
    if (a !== start && a < i - 1) out.push(points[a]);
    if (b !== a && b !== start && b < i - 1) out.push(points[b]);
    if (i - start > 1) out.push(points[i - 1]);
  }
}
// A ride grows at the right edge. The recorder can move its tip, but
// vertices before that tip are immutable. Keep completed screen columns
// and reproject only the unfinished edge. This cache is separate from
// pages for saved curves, which are immutable in their entirety.
type LivePage = { scale: number; start: number; end: number; path: Point[] };
const livePages = new WeakMap<Point[], LivePage>();

export function livePlot(
  points: Point[],
  count: number,
  tip: Point,
  entry: Point | undefined,
  first: number,
  last: number,
  scale: number,
) {
  // count excludes the mutable tip. An older render can finish after
  // more moves have arrived, so always use its captured tip and count.
  const start = Math.min(count, Math.max(0, firstPoint(points, first) - 1));
  const stop = Math.min(count, firstPoint(points, last) + 1);
  const next = stop < count ? points[stop] : tip;
  const end = Math.max(start, Math.min(stop, binStart(points, Math.floor(next.time * scale), scale)));
  let page = livePages.get(points);
  if (!page || page.scale !== scale || page.start !== start || page.end > end) {
    page = { scale, start, end: start, path: start === 0 && entry ? [entry] : [] };
    livePages.set(points, page);
  }
  project(points, scale, page.end, end, page.path);
  page.end = end;
  const path = page.path.slice();
  project(points, scale, end, stop, path);
  if (stop === count) path.push(tip);
  return path;
}

function pageFor(source: Point[], scale: number, left: number, right: number) {
  const page = pages.get(source);
  if (page && page.scale === scale && page.lo <= left && page.hi >= right) return page;
  let next: Page;
  const first = source[0],
    last = source[source.length - 1];
  const before = latest.get(first)?.deref() ?? latest.get(last)?.deref();
  if (before && before.source !== source && before.scale === scale && before.lo <= left && before.hi >= right) {
    const prev = before.source;
    const { start, tail } = changedSpan(prev, source);
    // Include both the old and new columns for a moved point, also
    // handling insertions, erasures and a move past its neighbours.
    const lo = Math.max(
      before.lo,
      Math.floor(Math.min(prev[start]?.time ?? Infinity, source[start]?.time ?? Infinity) * scale),
    );
    const hi = Math.min(
      before.hi,
      Math.floor(
        Math.max(prev[prev.length - tail - 1]?.time ?? -Infinity, source[source.length - tail - 1]?.time ?? -Infinity) *
          scale,
      ) + 1,
    );
    if (lo >= hi) next = { ...before, source };
    else if (hi - lo < (before.hi - before.lo) / 2) {
      const data = before.path;
      const path = data.slice(0, binStart(data, lo, scale));
      project(source, scale, binStart(source, lo, scale), binStart(source, hi, scale), path);
      for (let i = binStart(data, hi, scale); i < data.length; i++) path.push(data[i]);
      next = { ...before, source, path };
    }
    // Vertical drags only change values. Avoid a binary search for every
    // button every frame. Recheck times in the changed span and drop the
    // hint on larger edits or whenever any handle could have moved.
    if (next?.handles) {
      const end = source.length - tail;
      if (source.length !== prev.length || end - start > 256) next.handles = undefined;
      else
        for (let i = start; i < end; i++)
          if (source[i].time !== prev[i].time) {
            next.handles = undefined;
            break;
          }
    }
  }
  if (!next) {
    const margin = Math.min(1000, Math.max(32, Math.ceil((right - left) * 0.35)));
    const lo = left - margin,
      hi = right + margin,
      path: Point[] = [];
    project(source, scale, binStart(source, lo, scale), binStart(source, hi, scale), path);
    next = { source, scale, lo, hi, path };
  }
  pages.set(source, next);
  const hint = new WeakRef(next);
  latest.set(first, hint);
  latest.set(last, hint);
  return next;
}

export function denseCurve(points: Point[], first: number, last: number, scale: number, showHandles: boolean) {
  const left = Math.floor(first * scale) + 1;
  const right = Math.floor(last * scale);
  const start = Math.max(0, firstPoint(points, first) - 1);
  const stop = Math.min(points.length, firstPoint(points, last) + 1);
  const page = left < right ? pageFor(points, scale, left, right) : undefined;
  const handles: number[] = [];
  if (showHandles) {
    const cached = page?.handles;
    if (cached && cached.first === first && cached.last === last) handles.push(...cached.indices);
    else {
      for (let i = firstPoint(points, first); i < stop && points[i].time <= last; ) {
        handles.push(i);
        const threshold = points[i].time + 9 / scale;
        i = Math.max(i + 1, firstPoint(points, threshold));
      }
      // The UI may add a selection endpoint to its returned array.
      if (page) page.handles = { first, last, indices: handles.slice() };
    }
  }
  let plot: Point[] = [];
  if (!page) project(points, scale, start, stop, plot);
  else {
    const { path } = page;
    project(points, scale, start, Math.min(stop, binStart(points, left, scale)), plot);
    const inner = path.slice(binStart(path, left, scale), binStart(path, right, scale));
    plot = plot.length ? plot.concat(inner) : inner;
    project(points, scale, Math.max(start, binStart(points, right, scale)), stop, plot);
  }
  return { handles, plot };
}
