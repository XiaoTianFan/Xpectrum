import type { Region } from './repair';
import type { SampleSpan } from '../dsp/audition';
import type { PcmAudio } from '../dsp/pcm';
import { complementSpans, selectionSpans } from '../dsp/playbackLoop';
import { HOP_SIZE as H, WINDOW_SIZE as N } from '../dsp/kernel';
import { editSpans } from '../dsp/mask';

// Keep the mask on the original frame grid. Only the sample storage is
// compacted. 'at' is the corresponding sample in the worker's planes.
export const repairContext = 80;
export type Window = SampleSpan & { at: number };
export type LocalEdit = { length: number; size: number; input: Window[]; output: Window[] };

// Fade acts on the time extent of each shape, including the brush radius.
export function fadeSpans({ selections, inverted }: Region, length: number) {
  const spans = selectionSpans(selections, length);
  return inverted && selections.length ? complementSpans(spans, length) : spans;
}

export function timeSpans(region: Region, length: number) {
  const { selections } = region;
  if (
    !selections.every(
      (s) =>
        s.type === 'time' ||
        (s.type === 'rectangle' && Math.min(s.startY, s.endY) <= 0 && Math.max(s.startY, s.endY) >= 1),
    )
  )
    return;
  return fadeSpans(region, length);
}

export function repairFrames(region: Region, frames: number) {
  return region.inverted ? [{ start: 0, end: frames }] : editSpans(region.selections, frames, 1);
}

export function localEdit(
  kind: 'fade' | 'repair',
  region: Region,
  length: number,
  rate: number,
): LocalEdit | undefined {
  let ranges = kind === 'fade' ? fadeSpans(region, length) : timeSpans(region, length);
  // Time-domain repair can search 85 ms plus a 4 ms comparison on
  // either flank. Keep room for both adjacent FFT windows at low rates.
  let margin = kind === 'fade' ? 0 : Math.max(2 * N, Math.ceil(0.1 * rate));
  if (!ranges) {
    ranges = [];
    const count = Math.ceil(length / H);
    for (const span of repairFrames(region, count)) {
      // Every inverse window extends half its length in each direction.
      const start = Math.max(0, span.start * H - N / 2);
      const end = Math.min(length, (span.end - 1) * H + N / 2);
      const last = ranges.at(-1);
      if (last && last.end >= start) last.end = Math.max(last.end, end);
      else if (end > start) ranges.push({ start, end });
    }
    margin = repairContext * H;
  }
  const input: Window[] = [],
    output: Window[] = [];
  let size = 0;
  for (const range of ranges) {
    const start = Math.max(0, range.start - margin);
    const end = Math.min(length, range.end + margin);
    let window = input.at(-1);
    if (!window || window.end < start) {
      window = { start, end: start, at: size };
      input.push(window);
    }
    size += end - window.end;
    window.end = end;
    output.push({ ...range, at: window.at + range.start - window.start });
  }
  // Dense edits are cheaper as one linear buffer, with no page stitching.
  return size && size * 2 < length ? { length, size, input, output } : undefined;
}

export function localSpans(plan: LocalEdit): SampleSpan[] {
  return plan.output.map(({ start, end, at }) => ({ start: at, end: at + end - start }));
}

export function installEdit(source: PcmAudio, plan: LocalEdit, planes: Float32Array[]) {
  // A small patch must not keep all of its analysis context in history.
  return source.withPatches(
    plan.output.map(({ start, end, at }) => ({
      start,
      samples: planes.map((x) => (plan.size === end - start ? x : x.slice(at, at + end - start))),
    })),
  );
}
