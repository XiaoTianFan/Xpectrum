import { flat, mapTime, stretchDistance, type Point } from '../processors/warp';
import { noteBounds, retimeNote } from './midiNotes';
import {
  changeTrack,
  clamp,
  clipLength,
  maxTime,
  type AudioFollow,
  type Clip,
  type ClipWarp,
  type Library,
  type Project,
  type Strip,
  type Track,
} from './model';
import {
  beatAt,
  bpmAt,
  commonPrefix,
  sameTempoSpan,
  maxBpm,
  minBpm,
  pulse,
  timeAt,
  validTempo,
  type Pulse,
  type TempoPoint,
} from './tempo';
import { editForClip, mapping, midiWarp, newWarp, setDurationPercent } from './timing';

// MIDI, the generator origins, their modulation and enabled audio tracks
// use musical time. Markers, videos and the punch range stay at timecode.
function rebaseStrip(strip: Strip, at: (t: number) => number, prefix: number): Strip {
  function curves(c: Strip['curves']) {
    let next = c;
    for (const [key, points] of Object.entries(c)) {
      if (!points.length || points.at(-1).time <= prefix) continue;
      if (next === c) next = { ...c };
      next[key] = points.map((p) => ({ ...p, time: at(p.time) }));
    }
    return next;
  }
  const lanes = curves(strip.curves),
    bypassed = strip.bypassed && curves(strip.bypassed);
  return lanes === strip.curves && bypassed === strip.bypassed ? strip : { ...strip, curves: lanes, bypassed };
}
// MIDI edits are baked into the note positions. Remember both the
// performed beat (x) and the stretched beat (y) for the next pin edit.
// In a ramp, they no longer occupy the same fractions of the clip.
function rebaseMidiWarp(t: Track, at: (t: number) => number, prefix: number) {
  const old = midiWarp(t);
  if (!old) return t.warp;
  const { first, end } = noteBounds(t.instrument.notes);
  if (Math.max(end, first + old.sourceLength) <= prefix) return t.warp;
  const start = at(first);
  const duration = at(end) - start;
  const source = at(first + old.sourceLength) - start;
  const rel = (u: number, length: number, next: number) =>
    u === 0 || u === 1 ? u : (at(first + u * length) - start) / next;
  const phase = (u: number) => rel(u, end - first, duration);
  const pins = old.pins.map(({ x, y }) => ({ x: rel(x, old.sourceLength, source), y: phase(y) }));
  const curve = old.curve.map(({ x, y }) => ({ x: phase(x), y }));
  const frames = Math.max(1, Math.round(source * 48000));
  const warp = { ...old, sourceStart: start, sourceLength: frames / 48000, pins, curve };
  const percent = (duration * 48000 * 100 * stretchDistance(warp)) / frames;
  const limit = setDurationPercent(warp, percent);
  if (Math.abs(limit.percent - percent) < 1e-5) return limit;
  // An extreme tempo change can exceed the manual stretch editor's
  // ratio limits. Keep all audible anchors as the new neutral positions.
  return {
    ...newWarp(start, Math.max(duration, 1 / 48000)),
    algorithm: old.algorithm,
    pins: pins.map(({ y }) => ({ x: y, y })),
  };
}

function rebaseTrack(t: Track, at: (t: number) => number, prefix: number) {
  if (!t.instrument && !t.followTempo) return t;
  const mix = rebaseStrip(t.mix, at, prefix);
  if (!t.instrument) return mix === t.mix ? t : { ...t, mix };
  const d = t.midiDevices;
  const start = <T extends { start: number }>(clock: T) => clock && { ...clock, start: at(clock.start) };
  const midiDevices = d && {
    ...d,
    sequence: start(d.sequence),
    melody: d.melody && { ...start(d.melody), guide: start(d.melody.guide) },
    chords: d.chords && { ...d.chords, progression: start(d.chords.progression) },
  };
  const events = t.instrument.notes;
  const notes = events.some((n) => n.start + n.duration > prefix)
    ? events.map((n) => (n.start + n.duration <= prefix ? n : retimeNote(n, at)))
    : events;
  const warp = t.warp && rebaseMidiWarp(t, at, prefix);
  return { ...t, mix, warp, midiDevices, instrument: notes === events ? t.instrument : { ...t.instrument, notes } };
}

// Return to the source's own timing, preserving trims/splits made while
// following. Both maps are in seconds and have the same underlying PCM.
export function sourceClip(c: Clip, lib: Library): Clip {
  const base = c.tempoBase;
  if (!base) return c;
  const copy = { ...c, tempoBase: undefined, warp: base.warp, offset: base.offset, length: base.length };
  if (!c.warp || (!c.offset && c.length === null)) return copy;
  const rate = lib.get(c.source)?.buffer.sampleRate;
  if (!rate) return copy;
  const map = mapping(c.warp, rate),
    original = base.warp && mapping(base.warp, rate);
  const at = (offset: number) =>
    mapTime(original, c.warp.sourceStart + mapTime(map, offset, true) - (base.warp?.sourceStart ?? 0));
  const offset = Math.max(0, at(c.offset));
  return {
    ...copy,
    offset,
    length:
      c.length === null && base.length === null ? null : Math.max(1 / rate, at(c.offset + clipLength(c, lib)) - offset),
  };
}

function adaptivePins(source: number, target: number, anchors: number[], at: (x: number) => number) {
  const points: Point[] = [{ x: 0, y: 0 }];
  function append(a: number, b: number, ya: number, yb: number) {
    if (points.length >= 10000) throw new Error('Simplify the tempo curve or split this clip before stretching.');
    const mid = (a + b) / 2,
      value = at(mid);
    if (b - a > 1e-5 && Math.abs(value - (ya + yb) * 0.5) > 0.00015) {
      append(a, mid, ya, value);
      append(mid, b, value, yb);
      return;
    }
    const ratio = (yb - ya) / (b - a);
    if (!(ratio >= 0.12499 && ratio <= 8.00001))
      throw new Error(
        'This audio would stretch beyond the ⅛× to 8× range. Adjust its source BPM or turn off tempo follow.',
      );
    points.push({ x: b / source, y: yb / target });
  }
  let x = 0,
    y = 0;
  for (const next of anchors.sort((a, b) => a - b)) {
    if (next - x < 1e-7 || next > source - 1e-7) continue;
    const time = at(next);
    append(x, next, y, time);
    x = next;
    y = time;
  }
  append(x, source, y, target);
  return points;
}

// A recorded take was played to this clock and must sound completely
// untouched on the first pass. Keep only the knots spanning the take,
// including the far end of a ramp that runs past the punch-out.
export function takeTempo(p: Project, follow: AudioFollow, start: number, duration: number): Clip['takeTempo'] {
  const clock = pulse(p);
  const bpm = follow.bpm;
  const flat = (value: number) => (value === bpm ? undefined : { clock: value, bpm, origin: 0 });
  if (typeof clock === 'number') return flat(clock);
  let lo = 0;
  while (clock[lo + 1]?.time <= start) lo++;
  let hi = lo;
  while (clock[hi + 1]?.time < start + duration) hi++;
  if (clock[hi].shape === 'ramp' && clock[hi + 1]) hi++;
  if (lo === hi) return flat(clock[lo].bpm);
  const zero = clock[lo].time;
  return {
    bpm,
    origin: start - zero,
    clock: clock.slice(lo, hi + 1).map((pt) => ({ ...pt, time: pt.time - zero })),
  };
}

// Map between seconds in the unwarped recording and its performed
// beats. Source BPM is an absolute value for imported clips. For takes
// recorded to a changing click, it scales the original performance.
function sourceClock(clip: Clip, start: number, follow: AudioFollow) {
  const take = clip.takeTempo;
  const clock = take?.clock ?? follow.bpm;
  const origin = take ? take.origin + start : 0;
  const first = beatAt(clock, origin);
  const ratio = take ? follow.bpm / take.bpm : 1;
  return {
    knots: Array.isArray(clock) ? clock.map((p) => p.time - origin).filter((t) => t > 0) : [],
    beats: (t: number) => (beatAt(clock, origin + t) - first) * ratio,
    seconds: (beats: number) => timeAt(clock, first + beats / ratio) - origin,
  };
}

// Render from immutable source frames via the same worker and caches as
// manual stretch. Keep all hand-placed pins and tempo jumps. Between them,
// adaptively subdivide only where an affine map would exceed 150 µs error.
function conform(raw: Clip, lib: Library, clock: Pulse, follow: AudioFollow): Clip {
  const buffer = lib.get(raw.source)?.buffer;
  const length = clipLength(raw, lib);
  if (!buffer || length * buffer.sampleRate < 1) return raw;
  const rate = buffer.sampleRate,
    start = raw.start;
  const base = editForClip(raw, lib);
  const shape = mapping(base, rate);
  const end = shape.at(-1);
  const first = beatAt(clock, start);
  const source = sourceClock(raw, base.sourceStart, follow);
  const output = timeAt(clock, first + source.beats(end.y)) - start;
  if (start + output > maxTime + 1e-8) throw new Error('This tempo would extend the clip past 24 hours.');
  const anchors = shape.slice(1, -1).map((p) => p.x);
  for (const time of source.knots) if (time < end.y) anchors.push(mapTime(shape, time, true));
  if (Array.isArray(clock))
    for (const p of clock) {
      if (p.time >= start + output) break;
      if (p.time > start) anchors.push(mapTime(shape, source.seconds(beatAt(clock, p.time) - first), true));
    }
  if (
    !raw.takeTempo &&
    !anchors.length &&
    Math.abs(bpmAt(clock, start) - follow.bpm) < 1e-8 &&
    Math.abs(output - end.y) < 1e-8
  )
    return raw;
  const toTime = (x: number) => timeAt(clock, first + source.beats(mapTime(shape, x))) - start;
  const pins = adaptivePins(end.x, output, anchors, toTime);
  if (raw.takeTempo && pins.every((pin) => Math.abs(pin.y * output - mapTime(shape, pin.x * end.x)) < 1e-8)) return raw;
  const warp: ClipWarp = {
    ...base,
    mode: 'interval',
    algorithm: follow.mode === 'rhythm' ? 'rhythm' : 'music',
    preserve: follow.mode !== 'tape',
    percent: clamp((output / end.x) * 100, 12.5, 800),
    curve: flat(),
    pins,
  };
  if (Math.round(output * rate) * buffer.numberOfChannels > 160_000_000)
    throw new Error('Split this audio clip before stretching it to this tempo.');
  const tempoBase = { origin: start, warp: raw.warp, offset: raw.offset, length: raw.length };
  return { ...raw, offset: 0, length: null, warp, tempoBase };
}

export function followAudio(p: Project, lib: Library, id: string, follow?: AudioFollow): Project {
  const t = p.tracks.find((t) => t.id === id);
  if (t?.kind !== 'audio') throw new Error('Choose an audio track to follow tempo.');
  if (follow && !(follow.bpm >= minBpm && follow.bpm <= maxBpm))
    throw new Error('Source tempo must be between 20 and 400 BPM.');
  const project = changeTrack(p, id, { followTempo: follow });
  return {
    ...project,
    clips: p.clips.map((c) => {
      if (c.track !== id) return c;
      const raw = sourceClip(c, lib);
      return follow ? conform(raw, lib, pulse(p), follow) : raw;
    }),
  };
}

// The stretch editor displays *audible* timing. When a pin moves on a
// following lane, factor out the current tempo so the next edit won't
// apply the same acceleration twice. This inverts only the time map,
// without resampling the recording or changing what the user just heard.
function manualTiming(c: Clip, lib: Library, clock: Pulse, follow: AudioFollow): Clip {
  if (!c.warp) return conform({ ...c, tempoBase: undefined }, lib, clock, follow);
  const buffer = lib.get(c.source)?.buffer;
  if (!buffer) return c;
  const shape = mapping(c.warp, buffer.sampleRate);
  const end = shape.at(-1);
  const anchors = shape.slice(1, -1).map((p) => p.x);
  const first = beatAt(clock, c.start);
  const source = sourceClock(c, c.warp.sourceStart, follow);
  const sourceTime = (seconds: number) => source.seconds(beatAt(clock, c.start + seconds) - first);
  const duration = sourceTime(end.y);
  for (const time of source.knots)
    if (time < duration) anchors.push(mapTime(shape, timeAt(clock, first + source.beats(time)) - c.start, true));
  if (Array.isArray(clock)) {
    for (const p of clock) {
      if (p.time >= c.start + end.y) break;
      if (p.time > c.start) anchors.push(mapTime(shape, p.time - c.start, true));
    }
  }
  if (
    !c.takeTempo &&
    Math.abs(duration - end.y) < 1e-8 &&
    Math.abs(bpmAt(clock, c.start) - follow.bpm) < 1e-8 &&
    anchors.length === shape.length - 2
  )
    return { ...c, tempoBase: undefined };
  const warp: ClipWarp = {
    ...c.warp,
    mode: 'interval',
    percent: clamp((100 * duration) / end.x, 12.5, 800),
    curve: flat(),
    pins: adaptivePins(end.x, duration, anchors, (x) => sourceTime(mapTime(shape, x))),
  };
  return { ...c, tempoBase: { origin: c.start, offset: 0, length: null, warp } };
}

// A clip placed later on a lane can enter a different segment of the
// map. Recalculate once on drop. A pure split keeps its shared warp.
export function followPlacements(previous: Project, p: Project, lib: Library): Project {
  if (previous.clips === p.clips || previous.tempo !== p.tempo || previous.bpm !== p.bpm) return p;
  if (!p.tracks.some((t) => t.followTempo) && !previous.tracks.some((t) => t.followTempo)) return p;
  const old = new Map(previous.clips.map((c) => [c.id, c]));
  const lanes = new Map(p.tracks.map((t) => [t.id, t.followTempo]));
  const prior = new Map(previous.tracks.map((t) => [t.id, t.followTempo]));
  let changed = false;
  const clips = p.clips.map((c) => {
    const prev = old.get(c.id);
    if (prev === c) return c;
    const follow = lanes.get(c.track);
    if (!follow && !c.tempoBase) return c;
    if (prev && follow !== prior.get(c.track)) return c; // already conformed by followAudio
    if (
      follow &&
      prev &&
      prev.track === c.track &&
      prev.source === c.source &&
      prev.warp !== c.warp &&
      c.tempoBase === prev.tempoBase
    ) {
      changed = true;
      return manualTiming(c, lib, pulse(p), follow);
    }
    if (prev && prev.track === c.track && prev.start === c.start && prev.source === c.source) return c;
    if (
      follow &&
      c.tempoBase &&
      Math.abs(c.start - c.offset - c.tempoBase.origin) < 1e-7 &&
      (!prev || prev.track === c.track)
    )
      return c;
    const raw = sourceClip(c, lib);
    const next = follow ? conform(raw, lib, pulse(p), follow) : raw;
    changed ||= next !== c;
    return next;
  });
  return changed ? { ...p, clips } : p;
}

export function setTempo(p: Project, lib: Library, next: Pulse): Project {
  if (Array.isArray(next) ? !validTempo(next, maxTime) : !(next >= minBpm && next <= maxBpm))
    throw new Error('Start at 0 seconds and use ordered points between 20 and 400 BPM.');
  const old = pulse(p);
  if (old === next) return p;
  const bpm = typeof next === 'number' ? next : next[0].bpm;
  const tempo = typeof next === 'number' ? undefined : next;
  const updated = { ...p, bpm, tempo, tempoHidden: tempo ? p.tempoHidden : undefined };
  // Showing or hiding a flat lane has no effect on voices or clip caches.
  if (bpm === p.bpm && !(tempo?.length > 1) && !(p.tempo?.length > 1)) return updated;
  const prefix = commonPrefix(old, next);
  if (prefix === Infinity) return updated;
  const at = (seconds: number) => {
    if (seconds <= prefix) return seconds;
    const target = timeAt(next, beatAt(old, seconds));
    if (target > maxTime + 1e-8) throw new Error('This tempo would move events past 24 hours.');
    return Math.min(maxTime, target);
  };
  const tracks = p.tracks.map((t) => rebaseTrack(t, at, prefix));
  const follow = new Map(tracks.filter((t) => t.followTempo).map((t) => [t.id, t.followTempo]));
  const clips = follow.size
    ? p.clips.map((c) => {
        const mode = follow.get(c.track);
        if (!mode) return c;
        const length = clipLength(c, lib);
        if (c.start + length <= prefix) return c;
        const start = at(c.start);
        const origin = c.tempoBase ? c.tempoBase.origin + (start - c.start) : 0;
        if (origin >= 0 && sameTempoSpan(old, c.start, next, start, length)) {
          if (Math.abs(c.start - start) < 1e-10) return c;
          if (start + length > maxTime + 1e-8) throw new Error('This tempo would extend the clip past 24 hours.');
          return { ...c, start, tempoBase: c.tempoBase && { ...c.tempoBase, origin } };
        }
        return conform({ ...sourceClip(c, lib), start }, lib, next, mode);
      })
    : p.clips;
  return { ...updated, tracks, clips };
}

export function showTempo(p: Project, visible: boolean): Project {
  const tempo = p.tempo ?? [{ time: 0, bpm: p.bpm, shape: 'ramp' as const }];
  return { ...p, tempo, tempoHidden: !visible };
}
