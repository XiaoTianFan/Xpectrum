import type { SelectionArea } from '../../store';
import { normalizedToFrequency, frequencyToNormalized } from '../spectrogramView';
import { BINS, WINDOW_SIZE } from './kernel';
import { selectionSpans, auditionSpans } from './playbackLoop';
import type { PcmAudio } from './pcm';

export type PickMode = 'copy' | 'move';
export type DropMode = 'paste' | 'replace';

export function timeRanges(areas: SelectionArea[], length: number): SelectionArea[] {
  if (!areas.length || areas.every((a) => a.type === 'time')) return areas;
  return selectionSpans(areas, length).map(({ start, end }, i) => ({
    type: 'time',
    id: 'range-' + i,
    startX: start / length,
    endX: end / length,
    startY: 0,
    endY: 1,
  }));
}

// Keep source coordinates immutable. Offsets are in samples and FFT bins,
// never pixels or percentages of a possibly extended timeline.
export function region(audio: PcmAudio, areas: SelectionArea[], inverted = false, waveform = false) {
  if (!areas.length) return null;
  const { length, sampleRate } = audio;
  let shapes = areas.map((a) => {
    if (a.type !== 'rectangle' && a.type !== 'frequency') return a;
    if (Math.min(a.startY, a.endY) > 0 || Math.max(a.startY, a.endY) < 1) return a;
    return { ...a, type: 'time' as const, ...(a.type === 'frequency' && { startX: 0, endX: 1 }) };
  });
  const full = waveform || shapes.every((a) => a.type === 'time');
  if (full) shapes = timeRanges(shapes, length);
  const selected = selectionSpans(shapes, length);
  const spans = inverted ? auditionSpans(shapes, length, 'invert', false) : selected;
  // Full-band intervals in a mixed selection have exact sample boundaries.
  const times = shapes.filter((a) => a.type === 'time');
  const whole = !full && times.length ? selectionSpans(times, length) : [];
  const spectral = shapes.filter((a) => a.type !== 'time');
  if (!spans.length) return null;
  let top = 1,
    bottom = 0;
  for (const a of shapes) {
    if (inverted || a.type === 'time') {
      top = 0;
      bottom = 1;
      break;
    }
    const radius = a.type === 'brush' ? (a.brushSizeYNorm ?? 0) / 2 : 0;
    for (const p of a.points ?? [{ y: a.startY }, { y: a.endY }]) {
      top = Math.min(top, Math.max(0, p.y - radius));
      bottom = Math.max(bottom, Math.min(1, p.y + radius));
    }
  }
  const step = sampleRate / WINDOW_SIZE;
  const minBin = -Math.floor(normalizedToFrequency(bottom, sampleRate) / step) || 0;
  const maxBin = Math.max(0, Math.floor(BINS - normalizedToFrequency(top, sampleRate) / step));
  return {
    audio,
    shapes,
    full,
    inverted,
    spans,
    selected,
    whole,
    spectral,
    start: spans[0].start,
    end: spans.at(-1).end,
    top,
    bottom,
    minBin,
    maxBin,
    step,
  };
}
export type Region = NonNullable<ReturnType<typeof region>>;
export type Placement = { clip: Region; mode: PickMode; offset: number; bins: number };

export function place(p: Placement, offset: number, bins: number): Placement {
  const { minBin, maxBin } = p.clip;
  return { ...p, offset: Math.round(offset) || 0, bins: Math.max(minBin, Math.min(maxBin, Math.round(bins))) || 0 };
}

export function extent({ clip, offset }: Placement, target = clip.audio) {
  const start = clip.start + offset;
  const end = clip.end + offset;
  const before = Math.max(0, -start);
  const after = Math.max(0, end - target.length);
  return { start, end, before, after, length: target.length + before + after };
}

export function shiftedY(p: Placement, y: number) {
  const rate = p.clip.audio.sampleRate;
  return frequencyToNormalized(normalizedToFrequency(y, rate) + p.bins * p.clip.step, rate);
}
