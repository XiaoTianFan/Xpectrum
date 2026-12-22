import type { Point } from './model';

// Ordered immutable lists. A change records the indices it touched, never a
// reference to the previous array. Otherwise every drag would retain every
// intermediate revision, bypassing the bounded session history.
type Span = { start: number; tail: number };
type Stamp = Span & { base: symbol };
const origins = new WeakMap<readonly unknown[], Stamp>();
const tokens = new WeakMap<readonly unknown[], symbol>();
function identity(points: readonly unknown[]) {
  let token = tokens.get(points);
  if (!token) tokens.set(points, (token = Symbol()));
  return token;
}

export function recordSpan<T>(points: readonly T[], next: T[], start: number, tail: number) {
  if (Math.max(points.length, next.length) >= 64) origins.set(next, { base: identity(points), start, tail });
  return next;
}

export function spliceItems<T>(points: readonly T[], start: number, end: number, replacement: readonly T[]) {
  const remove = end - start;
  const tail = points.length - end;
  let next: T[];
  if (remove === replacement.length) {
    next = points.slice();
    for (let i = 0; i < remove; i++) next[start + i] = replacement[i];
  } else if (!start && !tail) {
    next = replacement.slice();
  } else {
    next = new Array(start + replacement.length + tail);
    for (let i = 0; i < start; i++) next[i] = points[i];
    for (let i = 0; i < replacement.length; i++) next[start + i] = replacement[i];
    for (let i = 0; i < tail; i++) next[start + replacement.length + i] = points[end + i];
  }
  return recordSpan(points, next, start, tail);
}

export function changedSpan(prev: readonly unknown[], next: readonly unknown[]): Span {
  const a = origins.get(prev),
    b = origins.get(next);
  if (b && b.base === tokens.get(prev)) return b;
  if (a && a.base === tokens.get(next)) return a;
  if (a && b && a.base === b.base) return { start: Math.min(a.start, b.start), tail: Math.min(a.tail, b.tail) };
  // Independent edits, grouped history and coalesced drag events can skip
  // revisions. Trim only verified shared boundaries, never assume locality.
  const n = Math.min(prev.length, next.length);
  let start = 0,
    tail = 0;
  while (start < n && prev[start] === next[start]) start++;
  while (start + tail < n && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  return { start, tail };
}

// The audio processor consumes a private, sequential stream of revisions.
// On long fixed-size lanes, alternate two receiver-owned pointer arrays.
// Repair only the span from the preceding revision, then apply the next.
// Never recycle an input array, even if two channels share it. Objects,
// UI history, archived sessions and offline plans stay immutable.
type Spare = { array: unknown[]; start: number; stop: number };
export class AudioEditBuffers {
  // A whole selected range may contain 50,000 points. Consecutive
  // packets covering exactly the same span can share *outside* that span
  // and alternate two private sets of writable points *inside* it. On a
  // size or boundary change we allocate again. Historic/session objects
  // never qualify as writable, nor does the current playback revision.
  private dense = new WeakMap<unknown[], { start: number; end: number; spare?: Point[] }>();
  applyPacked(previous: Point[], start: number, tail: number, pairs: Float64Array) {
    const end = start + pairs.length / 2;
    const length = end + tail;
    const slot = this.dense.get(previous);
    const match = slot && slot.start === start && slot.end === end && length === previous.length;
    this.dense.delete(previous);
    const spare = match ? slot.spare : undefined;
    const out = spare ?? new Array<Point>(length);
    if (spare) tokens.delete(out);
    else {
      for (let i = 0; i < start; i++) out[i] = previous[i];
      for (let i = 0; i < tail; i++) out[end + i] = previous[previous.length - tail + i];
    }
    for (let i = start, j = 0; i < end; i++, j += 2) {
      if (spare) {
        out[i].time = pairs[j];
        out[i].value = pairs[j + 1];
      } else out[i] = { time: pairs[j], value: pairs[j + 1] };
    }
    this.dense.set(out, { start, end, spare: match ? previous : undefined });
    return recordSpan(previous, out, start, tail);
  }
  private owned = new WeakSet<unknown[]>();
  private spare = new WeakMap<unknown[], Spare>();
  apply<T>(previous: T[], start: number, tail: number, items: T[]): T[] {
    this.dense.delete(previous);
    const stop = previous.length - tail;
    if (previous.length < 1024 || items.length !== stop - start) return spliceItems(previous, start, stop, items);
    const old = this.spare.get(previous);
    const out = old ? (old.array as T[]) : previous.slice();
    if (old) {
      this.spare.delete(previous);
      for (let i = old.start; i < old.stop; i++) out[i] = previous[i];
      tokens.delete(out);
    } else this.owned.add(out);
    for (let i = 0; i < items.length; i++) out[start + i] = items[i];
    if (this.owned.has(previous)) this.spare.set(out, { array: previous, start, stop });
    return recordSpan(previous, out, start, tail);
  }
}
