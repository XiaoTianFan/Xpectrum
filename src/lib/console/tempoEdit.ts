import { flat, mapTime, type Point } from '../processors/warp';
import { retimeNote } from './midiNotes';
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
import { beatAt, bpmAt, maxBpm, minBpm, pulse, timeAt, validTempo, type Pulse, type TempoPoint } from './tempo';
import { editForClip, mapping } from './timing';

// MIDI, the generator origins, their modulation and enabled audio tracks
// use musical time. Markers, videos and the punch range stay at timecode.
function rebaseStrip(strip: Strip, at: (t: number) => number): Strip {
  function curves(c: Strip['curves']) {
    let next = c;
    for (const [key, points] of Object.entries(c)) {
      if (!points.length) continue;
      if (next === c) next = { ...c };
      next[key] = points.map((p) => ({ ...p, time: at(p.time) }));
    }
    return next;
  }
  const lanes = curves(strip.curves),
    bypassed = strip.bypassed && curves(strip.bypassed);
  return lanes === strip.curves && bypassed === strip.bypassed ? strip : { ...strip, curves: lanes, bypassed };
}
function rebaseTrack(t: Track, at: (t: number) => number) {
  if (!t.instrument && !t.followTempo) return t;
  const mix = rebaseStrip(t.mix, at);
  if (!t.instrument) return mix === t.mix ? t : { ...t, mix };
  const d = t.midiDevices;
  const start = <T extends { start: number }>(clock: T) => clock && { ...clock, start: at(clock.start) };
  const midiDevices = d && {
    ...d,
    sequence: start(d.sequence),
    melody: d.melody && { ...start(d.melody), guide: start(d.melody.guide) },
    chords: d.chords && { ...d.chords, progression: start(d.chords.progression) },
  };
  const notes = t.instrument.notes.map((n) => retimeNote(n, at));
  const warp = t.warp && { ...t.warp, sourceStart: at(t.warp.sourceStart) };
  return { ...t, mix, warp, midiDevices, instrument: { ...t.instrument, notes } };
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
  const output = timeAt(clock, first + (end.y * follow.bpm) / 60) - start;
  if (start + output > maxTime + 1e-8) throw new Error('This tempo would extend the clip past 24 hours.');
  const anchors = shape.slice(1, -1).map((p) => p.x);
  if (Array.isArray(clock))
    for (const p of clock) {
      if (p.time >= start + output) break;
      if (p.time > start) anchors.push(mapTime(shape, ((beatAt(clock, p.time) - first) * 60) / follow.bpm, true));
    }
  if (!anchors.length && Math.abs(bpmAt(clock, start) - follow.bpm) < 1e-8 && Math.abs(output - end.y) < 1e-8)
    return raw;
  const toTime = (x: number) => timeAt(clock, first + (mapTime(shape, x) * follow.bpm) / 60) - start;
  const pins = adaptivePins(end.x, output, anchors, toTime);
  const warp: ClipWarp = {
    ...base,
    mode: 'interval',
    algorithm: follow.mode === 'rhythm' ? 'rhythm' : 'music',
    preserve: follow.mode !== 'tape',
    percent: clamp((output / end.x) * 100, 12.5, 800),
    curve: flat(),
    pins,
  };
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
    if (prev?.warp !== c.warp && prev?.tempoBase && c.tempoBase === prev.tempoBase) {
      // A deliberate manual stretch defines a new timing reference.
      changed = true;
      return { ...c, tempoBase: undefined };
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
  const at = (seconds: number) => {
    const target = timeAt(next, beatAt(old, seconds));
    if (target > maxTime + 1e-8) throw new Error('This tempo would move events past 24 hours.');
    return Math.min(maxTime, target);
  };
  const tracks = p.tracks.map((t) => rebaseTrack(t, at));
  const follow = new Map(tracks.filter((t) => t.followTempo).map((t) => [t.id, t.followTempo]));
  const clips = follow.size
    ? p.clips.map((c) => {
        const mode = follow.get(c.track);
        if (!mode) return c;
        return conform({ ...sourceClip(c, lib), start: at(c.start) }, lib, next, mode);
      })
    : p.clips;
  return { ...updated, tracks, clips };
}

export function showTempo(p: Project, visible: boolean): Project {
  const tempo = p.tempo ?? [{ time: 0, bpm: p.bpm, shape: 'ramp' as const }];
  return { ...p, tempo, tempoHidden: !visible };
}
