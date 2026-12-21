// Times in the document are seconds. Only the render plan uses device frames.
// A clip is a window on an Editor document. It never owns or modifies PCM.
import type { PcmAudio } from '../dsp/pcm';

export const MASTER = 'master';
export const mutedDb = -90;
export const maxTime = 24 * 3600;
export const palette = ['#1545c0', '#cc3040', '#ad7200', '#008365', '#8245bb', '#078491', '#bb5414', '#ad387a'];
export type Kind = 'audio' | 'bus' | 'aux' | 'master';
export type Automation = 'gain' | 'pan';
export type Point = { time: number; value: number };
export type Insert = {
  enabled: boolean;
  highpass: number;
  bass: number;
  mid: number;
  midHz: number;
  treble: number;
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  makeup: number;
  delayMs: number;
  feedback: number;
  echo: number;
  room: number;
  decay: number;
};
export type Strip = {
  gain: number;
  pan: number;
  invert: boolean;
  fx: Insert;
  curves: Record<Automation, Point[]>;
};
export type Send = { to: string; gain: number; pre: boolean };
export type Track = {
  id: string;
  kind: Kind;
  // Document that originally generated this lane. Other documents can
  // also be placed on the lane, e.g. another take recorded while armed.
  source?: number;
  name: string;
  color: string;
  mute: boolean;
  solo: boolean;
  armed: boolean;
  input: string;
  output: string;
  sends: Send[];
  mix: Strip;
  // Editor snapshots already contain the live processing and fader.
  // Their independent unity strip avoids applying the same process twice.
  edited?: Strip;
  live: boolean;
};
export type Clip = {
  id: string;
  track: string;
  source: number;
  start: number;
  offset: number;
  // Null follows the end of the current edit, including longer edits.
  length: number | null;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  muted: boolean;
};
export type Region = { start: number; end: number };
export type Marker = { id: string; name: string; time: number };
export type Project = {
  tracks: Track[];
  clips: Clip[];
  bpm: number;
  beats: number;
  snap: number;
  click: boolean;
  loop: boolean;
  range: Region | null;
  markers: Marker[];
  tail: number | 'auto';
};
export type Print = { track: string; base: string; revision: string; edited?: boolean };
export type Media = {
  id: number;
  name: string;
  color: string;
  buffer: PcmAudio;
  version: string;
  print?: Print;
};
export type Library = Map<number, Media>;
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
export const dbToGain = (db: number) => (db <= mutedDb ? 0 : 10 ** (db / 20));
export const dB = (x: number) => (x <= 0 ? -Infinity : 20 * Math.log10(x));
export const faderLabel = (db: number) => (db <= mutedDb ? '−∞' : (db > 0 ? '+' : '') + db.toFixed(1));
export const stripExtension = (s: string) =>
  s
    .replace(/\.[^.]{1,8}$/, '')
    .trim()
    .slice(0, 110) || 'Audio';
export function timecode(seconds: number, fractions = false) {
  const n = Math.max(0, Math.round(seconds * 1000));
  return (
    Math.floor(n / 60000) +
    ':' +
    String(Math.floor(n / 1000) % 60).padStart(2, '0') +
    (fractions ? '.' + String(n % 1000).padStart(3, '0') : '')
  );
}
export function newStrip(): Strip {
  return {
    gain: 0,
    pan: 0,
    invert: false,
    curves: { gain: [], pan: [] },
    fx: {
      enabled: true,
      highpass: 0,
      bass: 0,
      mid: 0,
      midHz: 1200,
      treble: 0,
      threshold: -18,
      ratio: 1,
      attack: 10,
      release: 120,
      makeup: 0,
      delayMs: 250,
      feedback: 25,
      echo: 0,
      room: 0,
      decay: 1.5,
    },
  };
}
export function newTrack(kind: Kind, n: number, name?: string, color?: string, source?: number): Track {
  const master = kind === 'master';
  return {
    id: master ? MASTER : crypto.randomUUID(),
    kind,
    source,
    name: name || (master ? 'Master' : { audio: 'Audio', bus: 'Bus', aux: 'Aux' }[kind] + ' ' + n),
    color:
      color ||
      (master
        ? '#625e5b'
        : kind === 'bus'
          ? '#8446be'
          : kind === 'aux'
            ? '#00898f'
            : palette[(n - 1) % palette.length]),
    mute: false,
    solo: false,
    armed: false,
    input: 'default',
    output: master ? '' : MASTER,
    sends: [],
    mix: newStrip(),
    live: false,
  };
}
export function newClip(track: string, source: number, start = 0): Clip {
  return {
    id: crypto.randomUUID(),
    track,
    source,
    start,
    offset: 0,
    length: null,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    muted: false,
  };
}
export function newProject(): Project {
  return {
    tracks: [newTrack('master', 1)],
    clips: [],
    bpm: 120,
    beats: 4,
    snap: 0,
    click: false,
    loop: false,
    range: null,
    markers: [],
    tail: 'auto',
  };
}
export function addTrack(p: Project, t: Track) {
  const index = p.tracks.findIndex((v) => v.kind === 'master' || (t.kind === 'audio' && v.kind !== 'audio'));
  return { ...p, tracks: [...p.tracks.slice(0, index), t, ...p.tracks.slice(index)] };
}
export function removeTrack(p: Project, id: string): Project {
  if (id === MASTER) return p;
  return {
    ...p,
    clips: p.clips.filter((c) => c.track !== id),
    tracks: p.tracks
      .filter((t) => t.id !== id)
      .map((t) => ({
        ...t,
        output: t.output === id ? MASTER : t.output,
        sends: t.sends.filter((s) => s.to !== id),
      })),
  };
}
export function changeTrack(p: Project, id: string, delta: Partial<Track>): Project {
  return { ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...delta } : t)) };
}
export function printFor(t: Track, lib: Library) {
  if (t.kind === 'audio') return;
  for (const media of lib.values()) if (media.print?.track === t.id) return media;
}
export function editedSource(t: Track, lib: Library) {
  if (t.live) return;
  const m = printFor(t, lib);
  if (m && (m.print.edited || m.print.base !== m.version)) return m;
}
export function stripFor(t: Track, lib: Library) {
  return editedSource(t, lib) ? (t.edited ?? newStrip()) : t.mix;
}
export function clipLength(clip: Clip, lib: Library) {
  const buffer = lib.get(clip.source)?.buffer;
  return Math.max(0, Math.min(clip.length ?? Infinity, (buffer?.duration ?? 0) - clip.offset));
}
export function splitClip(p: Project, lib: Library, id: string, time: number) {
  const clip = p.clips.find((c) => c.id === id);
  if (!clip) return p;
  const first = time - clip.start,
    second = clipLength(clip, lib) - first;
  if (first < 1 / lib.get(clip.source).buffer.sampleRate || second < 1 / lib.get(clip.source).buffer.sampleRate)
    return p;
  const right = {
    ...clip,
    id: crypto.randomUUID(),
    start: time,
    offset: clip.offset + first,
    length: clip.length === null ? null : second,
    fadeIn: 0,
    fadeOut: Math.min(clip.fadeOut, second),
  };
  return {
    ...p,
    clips: [
      ...p.clips.map((c) => (c === clip ? { ...c, length: first, fadeIn: Math.min(c.fadeIn, first), fadeOut: 0 } : c)),
      right,
    ],
  };
}
export function trimClip(clip: Clip, lib: Library, edge: 'left' | 'right', time: number) {
  const buffer = lib.get(clip.source).buffer;
  const end = clip.start + clipLength(clip, lib),
    min = 1 / buffer.sampleRate;
  if (edge === 'left') {
    const start = clamp(time, Math.max(0, clip.start - clip.offset), end - min);
    return {
      ...clip,
      start,
      offset: Math.max(0, clip.offset + start - clip.start),
      length: clip.length === null ? null : end - start,
    };
  }
  const available = buffer.duration - clip.offset;
  const length = clamp(time - clip.start, min, available);
  return { ...clip, length: length >= available ? null : length };
}

// Drop-in recording is a timeline splice, never a destructive edit to the
// source. Trim only clips on the armed lane. Preserve both handles and
// follow-source length on the right. A partial take replaces only its own
// duration even if a longer punch range was requested.
export function punchLane(
  project: Project,
  lib: Library,
  lane: string,
  start: number,
  end: number,
  crossfade = 0,
  take?: Clip,
) {
  const clips: Clip[] = [];
  let fadeIn = 0,
    fadeOut = 0;
  const fade = Math.min(crossfade, (end - start) / 2);
  for (const c of project.clips) {
    const stop = c.start + clipLength(c, lib);
    if (c.track !== lane || c.start >= end || stop <= start) {
      clips.push(c);
      continue;
    }
    const halfSample = 0.5 / lib.get(c.source).buffer.sampleRate;
    const left = start - c.start >= halfSample;
    if (left) {
      const overlap = Math.min(stop - start, fade);
      const length = start - c.start + overlap;
      clips.push({ ...c, length, fadeIn: Math.min(c.fadeIn, length), fadeOut: overlap });
      if (!c.muted) fadeIn = Math.max(fadeIn, overlap);
    }
    if (stop - end >= halfSample) {
      const overlap = Math.min(end - c.start, fade);
      const at = end - overlap;
      clips.push({
        ...c,
        id: left ? crypto.randomUUID() : c.id,
        start: at,
        offset: c.offset + (at - c.start),
        length: c.length === null ? null : stop - at,
        fadeIn: overlap,
        fadeOut: Math.min(c.fadeOut, stop - at),
      });
      if (!c.muted) fadeOut = Math.max(fadeOut, overlap);
    }
  }
  if (take) clips.push({ ...take, fadeIn, fadeOut });
  return { ...project, clips };
}
export function snapped(t: number, p: Project, disable = false) {
  const unit = p.snap ? 240 / (p.bpm * p.snap) : 0;
  return clamp(!unit || disable ? t : Math.round(t / unit) * unit, 0, maxTime);
}
export function valueAt(points: Point[], time: number, base: number) {
  if (!points.length) return base;
  if (time <= points[0].time) return points[0].value;
  let lo = 0,
    hi = points.length;
  while (hi - lo > 1) {
    const i = (lo + hi) >>> 1;
    if (points[i].time <= time) lo = i;
    else hi = i;
  }
  if (hi === points.length) return points[lo].value;
  return (
    points[lo].value +
    ((points[hi].value - points[lo].value) * (time - points[lo].time)) / (points[hi].time - points[lo].time)
  );
}
export function withPoint(points: Point[], point: Point, replaceIndex = -1) {
  return [...points.filter((a, i) => i !== replaceIndex && Math.abs(a.time - point.time) > 1e-6), point].sort(
    (a, b) => a.time - b.time,
  );
}
