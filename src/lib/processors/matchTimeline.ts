import type { Alignment, Offset, Passage } from './alignment';
import type { PcmAudio } from '../dsp/pcm';
import type { Point } from './warp';

export type MatchLane = {
  id: number;
  audio: PcmAudio;
  offset: Offset;
  start: number;
  end: number;
  highlights: Passage[];
  pins: number[];
};

// A positive offset means the same event occurred later in this take.
// Move the shared origin back to the earliest sample instead of cutting pre-roll.
export function matchTimeline(inputs: { id: number; audio: PcmAudio }[], match: Alignment) {
  const origin = Math.max(0, ...inputs.map(({ id }) => match.offsets[id]?.seconds ?? 0));
  const lanes: MatchLane[] = [];
  let duration = 0;
  for (const { id, audio } of inputs) {
    const offset = match.offsets[id];
    if (!offset) continue;
    const rate = audio.sampleRate;
    const first = Math.round((origin - offset.seconds) * rate);
    const start = first / rate;
    const end = (first + Math.round((offset.map?.at(-1).y ?? audio.duration) * rate)) / rate;
    duration = Math.max(duration, end);
    const pins = offset.map?.slice(1, -1).map((p) => p.y + start) ?? [];
    lanes.push({ id, audio, offset, start, end, pins, highlights: [] });
  }
  const ref = lanes.find((l) => l.id === match.reference);
  for (const lane of lanes) {
    if (lane === ref) continue;
    const start = Math.max(lane.start, ref.start),
      end = Math.min(lane.end, ref.end);
    const spans = lane.offset.passages;
    lane.highlights = spans?.length
      ? spans
          .map((s) => ({ start: Math.max(start, origin + s.start), end: Math.min(end, origin + s.end) }))
          .filter((s) => s.start < s.end)
      : [{ start, end }];
    ref.highlights.push(...lane.highlights);
  }
  return { duration, lanes };
}

export type MatchTimeline = ReturnType<typeof matchTimeline>;

// Keep the offset in the map as well as the samples so undo, selections,
// seek and video sync can still recover the original source time.
export function renderMap(lane: MatchLane): Point[] {
  const start = lane.start;
  const duration = lane.audio.duration;
  return (
    lane.offset.map ?? [
      { x: 0, y: 0 },
      { x: duration, y: duration },
    ]
  ).map(({ x, y }) => ({ x, y: Math.abs(x - duration) < 1e-8 ? lane.end : y + start }));
}
