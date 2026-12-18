import type { SelectionArea } from '../../store';
import { PcmAudio, sampleBuffer } from './pcm';

export type PlaybackSource = PcmAudio | PlaybackLoop;

// An output-frame counter can carry across recordings only when every
// frame points to the same source time, including the order of loop cuts.
export function sharesTimeline(before: PlaybackSource, after: PlaybackSource) {
  if (before.sampleRate !== after.sampleRate) return false;
  if (!(before instanceof PlaybackLoop)) return !(after instanceof PlaybackLoop);
  return after instanceof PlaybackLoop && before.ranges.length === after.ranges.length &&
    before.ranges.every(({ start, end }, i) => start === after.ranges[i].start && end === after.ranges[i].end);
}

// Half-open sample intervals. Only the horizontal extent matters, even when
// the edit is confined to one channel or a narrow range of frequencies.
export function selectionSpans(selections: SelectionArea[], length: number) {
  if (length <= 0) return [];
  const spans = selections.map(selection => {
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
  }).filter(span => span.end > span.start).sort((a, b) => a.start - b.start);

  const merged: { start: number; end: number }[] = [];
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
  readonly length = Infinity;
  readonly ranges: { start: number; end: number; offset: number }[];
  readonly period: number;
  get sampleRate() { return this.audio.sampleRate; }
  get planes() { return this.audio.planes; }

  constructor(readonly audio: PcmAudio, selections: SelectionArea[]) {
    const spans = selectionSpans(selections, audio.length);
    if (!spans.length) throw new RangeError('Cannot loop an empty recording');
    let offset = 0;
    this.ranges = spans.map(span => {
      const range = { ...span, offset };
      offset += span.end - span.start;
      return range;
    });
    this.period = offset;
  }

  // A seek outside the loop, including exactly at its end, starts a new pass.
  offsetAt(sample: number) {
    const range = this.ranges.find(r => sample >= r.start && sample < r.end);
    return range ? range.offset + sample - range.start : 0;
  }

  sampleAt(offset: number) {
    const phase = offset % this.period;
    const range = this.ranges.find(r => phase < r.offset + r.end - r.start)!;
    return range.start + phase - range.offset;
  }

  read(channel: number, offset: number, frames: number, scratch?: Float32Array) {
    const output = sampleBuffer(frames, scratch);
    const firstPass = Math.min(frames, this.period);
    let phase = offset % this.period;
    let written = 0;
    let index = this.ranges.findIndex(r => phase < r.offset + r.end - r.start);
    while (written < firstPass) {
      const range = this.ranges[index];
      const from = range.start + phase - range.offset;
      const count = Math.min(firstPass - written, range.end - from);
      this.audio.copyTo(output, written, channel, from, count);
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
