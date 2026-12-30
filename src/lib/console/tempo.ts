// The horizontal axis is always seconds. A knot owns the segment to its
// right. Linear ramps integrate exactly, including fractional beats.
// Tempo arrays are immutable, so unrelated mixer moves reuse the index.
export type TempoPoint = { time: number; bpm: number; shape: 'step' | 'ramp' };
export type MusicalTime = { bpm: number; tempo?: TempoPoint[] };
export type Pulse = number | TempoPoint[];
export const minBpm = 20;
export const maxBpm = 400;
export const tempoLimit = 4096;
export const pulse = (p: MusicalTime): Pulse => (p.tempo?.length ? p.tempo : p.bpm);

type Index = { times: Float64Array; beats: Float64Array; slopes: Float64Array };
const indices = new WeakMap<TempoPoint[], Index>();
export function tempoIndex(points: TempoPoint[]): Index {
  const prev = indices.get(points);
  if (prev) return prev;
  const times = new Float64Array(points.length);
  const beats = new Float64Array(points.length);
  const slopes = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    const dt = b.time - a.time;
    times[i] = b.time;
    const delta = a.shape === 'ramp' ? b.bpm - a.bpm : 0;
    slopes[i - 1] = delta / dt;
    beats[i] = beats[i - 1] + (dt * (a.bpm + 0.5 * delta)) / 60;
  }
  const result = { times, beats, slopes };
  indices.set(points, result);
  return result;
}

function segment(anchors: Float64Array, x: number) {
  let lo = 0,
    hi = anchors.length;
  while (lo + 1 < hi) {
    const i = (lo + hi) >>> 1;
    if (anchors[i] <= x) lo = i;
    else hi = i;
  }
  return lo;
}

// Compare the outgoing slopes as well as the knots. Moving the end of
// a ramp changes the music starting at its *previous* point, whereas
// changing a step only changes music at the step.
export function commonPrefix(before: Pulse, after: Pulse): number {
  if (before === after) return Infinity;
  const a = typeof before === 'number' ? [{ time: 0, bpm: before, shape: 'step' as const }] : before;
  const b = typeof after === 'number' ? [{ time: 0, bpm: after, shape: 'step' as const }] : after;
  const old = tempoIndex(a),
    next = tempoIndex(b);
  for (let i = 0; ; i++) {
    if (a[i].bpm !== b[i].bpm || old.slopes[i] !== next.slopes[i]) return a[i].time;
    const end = a[i + 1]?.time ?? Infinity;
    const limit = b[i + 1]?.time ?? Infinity;
    if (!Number.isFinite(end) || end !== limit) return Math.min(end, limit);
  }
}

// A moved clip can reuse its rendered samples anywhere on the same
// straight portion of the tempo curve. Avoid walking the entire map.
export function sameTempoSpan(a: Pulse, start: number, b: Pulse, dest: number, length: number) {
  const i = typeof a === 'number' ? 0 : segment(tempoIndex(a).times, start);
  const j = typeof b === 'number' ? 0 : segment(tempoIndex(b).times, dest);
  if (typeof a !== 'number' && a[i + 1]?.time < start + length) return false;
  if (typeof b !== 'number' && b[j + 1]?.time < dest + length) return false;
  return (
    (typeof a === 'number' ? 0 : tempoIndex(a).slopes[i]) === (typeof b === 'number' ? 0 : tempoIndex(b).slopes[j]) &&
    Math.abs(bpmAt(a, start) - bpmAt(b, dest)) < 1e-10
  );
}

export function bpmAt(clock: Pulse, time: number) {
  if (typeof clock === 'number') return clock;
  if (time <= 0) return clock[0].bpm;
  const { times, slopes } = tempoIndex(clock);
  const i = segment(times, time);
  return clock[i].bpm + slopes[i] * (time - times[i]);
}

export function beatAt(clock: Pulse, time: number) {
  if (typeof clock === 'number') return (time * clock) / 60;
  if (time <= 0) return (time * clock[0].bpm) / 60;
  const { times, beats, slopes } = tempoIndex(clock);
  const i = segment(times, time);
  const dt = time - times[i];
  return beats[i] + (dt * (clock[i].bpm + 0.5 * slopes[i] * dt)) / 60;
}

export function timeAt(clock: Pulse, beat: number) {
  if (typeof clock === 'number') return (beat * 60) / clock;
  if (beat <= 0) return (beat * 60) / clock[0].bpm;
  const { times, beats, slopes } = tempoIndex(clock);
  const i = segment(beats, beat);
  const a = clock[i].bpm,
    delta = (beat - beats[i]) * 60;
  // Rationalized quadratic root is stable for very shallow ramps.
  return times[i] + (slopes[i] ? (2 * delta) / (a + Math.sqrt(a * a + 2 * slopes[i] * delta)) : delta / a);
}

export function afterBeats(clock: Pulse, time: number, beats: number) {
  return typeof clock === 'number' ? time + (beats * 60) / clock : timeAt(clock, beatAt(clock, time) + beats);
}

export function beatsBetween(clock: Pulse, start: number, end: number) {
  return typeof clock === 'number' ? ((end - start) * clock) / 60 : beatAt(clock, end) - beatAt(clock, start);
}

export function snapTime(clock: Pulse, seconds: number, beatStep: number) {
  return beatStep ? timeAt(clock, Math.round(beatAt(clock, seconds) / beatStep) * beatStep) : seconds;
}

// Include downbeats outside the visible area for partially visible grid cells.
export function beatLines(clock: Pulse, start: number, end: number, step: number) {
  const lines: { time: number; beat: number }[] = [];
  if (!(step > 0)) return lines;
  const first = Math.max(0, Math.floor(beatAt(clock, start) / step));
  const last = Math.ceil(beatAt(clock, end) / step);
  for (let i = first; i <= last; i++) {
    const beat = i * step;
    lines.push({ time: timeAt(clock, beat), beat });
  }
  return lines;
}

export function validTempo(points: TempoPoint[], end: number) {
  return (
    !!points?.length &&
    points.length <= tempoLimit &&
    points[0].time === 0 &&
    points.every(
      ({ time, bpm, shape }, i) =>
        bpm >= minBpm &&
        bpm <= maxBpm &&
        time <= end &&
        (!i || time - points[i - 1].time >= 0.001 - 1e-9) &&
        (shape === 'step' || shape === 'ramp'),
    )
  );
}
