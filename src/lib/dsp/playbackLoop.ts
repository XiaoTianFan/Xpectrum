import type { SelectionArea } from '../../store';
import { PcmAudio, sampleBuffer } from './pcm';
import { RegionReader, type Audition, type SampleSpan } from './audition';
import { frameCount, HOP_SIZE, OVERLAP } from './kernel';
import { editSpans } from './mask';

export type PlaybackSource = PcmAudio | PlaybackLoop;

// An output-frame counter can carry across recordings only when every
// frame points to the same source time, including the order of loop cuts.
export function sharesTimeline(before: PlaybackSource, after: PlaybackSource) {
  if (before.sampleRate !== after.sampleRate) return false;
  if (!(before instanceof PlaybackLoop) || !(after instanceof PlaybackLoop)) {
    const loop = before instanceof PlaybackLoop ? before : after;
    return !(loop instanceof PlaybackLoop) || (!loop.repeat && loop.length === loop.audio.length);
  }
  return before.repeat === after.repeat && before.ranges.length === after.ranges.length &&
    before.ranges.every(({ start, end }, i) => start === after.ranges[i].start && end === after.ranges[i].end);
}

// Keep the same loop for comparing the inside and outside of a spectral
// shape. For a pure time cut there is nothing else to hear inside it, so
// audition the unselected intervals in chronological order instead.
export function auditionSpans(selections: SelectionArea[], length: number, mode: Audition | null,
  repeat: boolean, gainPreview = false) {
  if (gainPreview && mode && length && (mode === 'solo' || repeat)) {
    // The tails of the actual edit extend beyond its drawn time bounds.
    // Include the complete synthesis windows and merge overlapping tails.
    const frames = frameCount(length);
    return mergeSpans(editSpans(selections, frames, 0).map(span => ({
      start: span.start * HOP_SIZE,
      end: span.end === frames ? length : (span.end + OVERLAP) * HOP_SIZE,
    })), length);
  }
  const selected = selectionSpans(selections, length);
  if (mode !== 'invert' || !selected.length) return selected;
  if (gainPreview || !selections.every(s => s.type === 'time')) {
    return repeat ? selected : [{ start: 0, end: length }];
  }
  return complementSpans(selected, length);
}

export function complementSpans(selected: SampleSpan[], length: number) {
  const remaining: SampleSpan[] = [];
  let cursor = 0;
  for (const { start, end } of selected) {
    if (cursor < start) remaining.push({ start: cursor, end: start });
    cursor = end;
  }
  if (cursor < length) remaining.push({ start: cursor, end: length });
  return remaining;
}

// Half-open sample intervals. Only the horizontal extent matters, even when
// the edit is confined to one channel or a narrow range of frequencies.
export function selectionSpans(selections: SelectionArea[], length: number) {
  if (length <= 0) return [];
  const spans = selections.map(selection => selectionSpan(selection, length))
    .filter(span => span.end > span.start).sort((a, b) => a.start - b.start);
  return mergeSpans(spans, length);
}

export function selectionSpan(selection: SelectionArea, length: number) {
  let left = Math.min(selection.startX, selection.endX);
  let right = Math.max(selection.startX, selection.endX);
  if (selection.type === 'frequency') return { start: 0, end: length };
  for (const point of selection.points ?? []) {
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
  }
  const radius = selection.type === 'brush' ? (selection.brushSizeXNorm ?? 0) / 2 : 0;
  const from = Math.max(0, left - radius);
  const to = Math.min(1, right + radius);
  if (!(from < to)) return { start: 0, end: 0 };
  // Even a sub-sample sliver at maximum zoom should play one sample,
  // instead of vanishing and accidentally enabling a whole-file loop.
  const start = Math.min(length - 1, Math.round(from * length));
  return { start, end: Math.max(start + 1, Math.round(to * length)) };
}

// Keep internal and touching boundaries even though playback joins the
// corresponding ranges. Compare whole samples to avoid floating point drift.
export function adjacentBoundary(selections: SelectionArea[], length: number, cursor: number, direction: -1 | 1) {
  const position = Math.round(cursor);
  let first = Infinity, last = -Infinity, target: number | undefined;
  for (const selection of selections) {
    const { start, end } = selectionSpan(selection, length);
    if (end <= start) continue;
    first = Math.min(first, start);
    last = Math.max(last, end);
    for (const edge of [start, end]) {
      if (direction * (edge - position) > 0 && (target === undefined || direction * (edge - target) < 0))
        target = edge;
    }
  }
  if (!Number.isFinite(first)) return direction === 1 ? length : 0;
  return target ?? (direction === 1 ? first : last);
}

function mergeSpans(spans: SampleSpan[], length: number) {
  const merged: SampleSpan[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push(span);
  }
  if (!merged.length) merged.push({ start: 0, end: length });
  return merged;
}

// The audio clock runs forward continuously, even when the cursor wraps.
// The streaming player and the meters read the same sequence of samples.
export class PlaybackLoop {
  readonly length: number;
  readonly ranges: { start: number; end: number; offset: number }[];
  readonly period: number;
  private reader?: RegionReader;
  private silence = false;
  get sampleRate() { return this.audio.sampleRate; }
  get planes() { return this.audio.planes; }

  constructor(readonly audio: PcmAudio, selections: SelectionArea[], readonly mode: Audition | null = null,
    readonly repeat = true, gainHardness?: number) {
    if (!audio.length) throw new RangeError('Cannot loop an empty recording');
    const spans = auditionSpans(selections, audio.length, mode, repeat, gainHardness !== undefined);
    if (!spans.length) {
      // Inverting a full-file time selection intentionally yields silence.
      spans.push({ start: 0, end: audio.length });
      this.silence = true;
    } else if (mode && (gainHardness !== undefined || selections.some(s => s.type !== 'time'))) {
      this.reader = new RegionReader(audio, selections, selectionSpans(selections, audio.length), mode, gainHardness);
    }
    let offset = 0;
    this.ranges = spans.map(span => {
      const range = { ...span, offset };
      offset += span.end - span.start;
      return range;
    });
    this.period = offset;
    this.length = repeat ? Infinity : offset;
  }

  prepare() {
    return this.reader?.prepare();
  }

  // A seek outside the loop, including exactly at its end, starts a new pass.
  offsetAt(sample: number) {
    const range = this.ranges.find(r => sample >= r.start && sample < r.end);
    return range ? range.offset + sample - range.start : 0;
  }

  sampleAt(offset: number) {
    if (offset >= this.length) return this.ranges.at(-1).end;
    const phase = offset % this.period;
    const range = this.ranges.find(r => phase < r.offset + r.end - r.start)!;
    return range.start + phase - range.offset;
  }

  read(channel: number, offset: number, frames: number, scratch?: Float32Array) {
    const output = sampleBuffer(frames, scratch);
    if (this.silence || offset >= this.length) return output.fill(0);
    if (offset + frames > this.length) {
      frames = this.length - offset;
      output.fill(0, frames);
    }
    const firstPass = Math.min(frames, this.period);
    let phase = offset % this.period;
    let written = 0;
    let index = this.ranges.findIndex(r => phase < r.offset + r.end - r.start);
    while (written < firstPass) {
      const range = this.ranges[index];
      const from = range.start + phase - range.offset;
      const count = Math.min(firstPass - written, range.end - from);
      (this.reader ?? this.audio).copyTo(output, written, channel, from, count);
      written += count;
      index = (index + 1) % this.ranges.length;
      phase = this.ranges[index].offset;
    }
    // A sub-millisecond loop can wrap thousands of times inside one block.
    // Double the filled prefix instead of re-reading each pass from the file.
    while (written < frames) {
      const count = Math.min(written, frames - written);
      output.copyWithin(written, 0, count);
      written += count;
    }
    return output;
  }
}
