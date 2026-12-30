import { withoutChannel, type Folder } from './folderOrder';
import { type Pulse, type TempoPoint, pulse, snapTime } from './tempo';
// Times in the document are seconds. Only the render plan uses device frames.
// A clip is a window on an Editor document. It never owns or modifies PCM.
import type { PcmAudio } from '../dsp/pcm';
import type { VideoSource } from '../importAudio';
import type { VideoLane } from './video';
import type { RackOptions } from './rack';
import type { MidiDevices } from './midiDevices';
import { newInstrument, type InstrumentState } from './instrument';
import { stretchFrames, type Stretch } from '../processors/warp';

export const MASTER = 'master';
export const mutedDb = -90;
export const maxTime = 24 * 3600;
export const palette = ['#1545c0', '#cc3040', '#ad7200', '#008365', '#8245bb', '#078491', '#bb5414', '#ad387a'];
export type Kind = 'audio' | 'instrument' | 'bus' | 'aux' | 'master';
// Stable parameter keys (including the target channel id for a send) keep
// curves attached when slots, returns or tracks are reordered.
export type Automation = string;
export type Point = { time: number; value: number };
export type Insert = RackOptions & {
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
  // Disabled curves belong to the edit history and session, never the render plan.
  bypassed?: Record<Automation, Point[]>;
};
export type Send = { to: string; gain: number; pre: boolean };
// Source window in seconds. Once stretched, trims and cuts address the
// virtual output and can share it without duplicating the source audio.
export type ClipWarp = Stretch & { sourceStart: number; sourceLength: number };
export type AudioFollow = { bpm: number; mode: 'music' | 'rhythm' | 'tape' };
export type Track = {
  followTempo?: AudioFollow;
  id: string;
  kind: Kind;
  channels?: 1 | 2;
  instrument?: InstrumentState;
  midiDevices?: MidiDevices;
  warp?: ClipWarp;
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
export type FadePhase = { elapsed: number; duration: number };
// Original source geometry, not a chain of rendered revisions. Editing
// tempo never uses the previous stretch's resampled audio as its input.
export type TempoBase = { origin: number; warp?: ClipWarp; offset: number; length: number | null };
export type Clip = {
  tempoBase?: TempoBase;
  // On an overdub, the source already contains the tempo of that take.
  // Keep its local clock across moves, trims and subsequent map edits.
  takeTempo?: { clock: Pulse; origin: number; bpm: number };
  id: string;
  track: string;
  source: number;
  warp?: ClipWarp;
  start: number;
  offset: number;
  // Null follows the end of the current edit, including longer edits.
  length: number | null;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  // Slices expose the visible fade times to the inspector, but retain the
  // parent envelope clock until the user draws a new fade at that edge.
  fadeInPhase?: FadePhase;
  fadeOutPhase?: FadePhase;
  muted: boolean;
};
export type Region = { start: number; end: number };
export type Marker = { id: string; name: string; time: number };
export type Project = {
  tracks: Track[];
  // Timeline ids are strings for strips and numeric sources for picture lanes.
  trackOrder?: (string | number)[];
  folders?: Folder[];
  trackSizes?: Record<string, number>;
  clips: Clip[];
  videos?: VideoLane[];
  bpm: number;
  tempo?: TempoPoint[];
  tempoHidden?: boolean;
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
  video?: VideoSource;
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
    ...(kind === 'instrument' && { instrument: newInstrument() }),
    name:
      name ||
      (master ? 'Master' : { audio: 'Audio', instrument: 'Instrument', bus: 'Bus', aux: 'Aux' }[kind] + ' ' + n),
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
  const input = t.kind === 'audio' || t.kind === 'instrument';
  const index = p.tracks.findIndex(
    (v) => v.kind === 'master' || (input && v.kind !== 'audio' && v.kind !== 'instrument'),
  );
  const next = { ...p, tracks: [...p.tracks.slice(0, index), t, ...p.tracks.slice(index)] };
  if (p.trackOrder) {
    const order = p.trackOrder.slice();
    order.splice(order.length - Number(order.at(-1) === MASTER), 0, t.id);
    next.trackOrder = order;
  }
  return next;
}
export const destinations = (t: Track) => [t.output, ...t.sends.map((s) => s.to)].filter(Boolean);

// Keep feedback impossible even through a muted send or an inactive print.
// Routing menus and the project reader enforce the same graph invariant.
export function canRoute(tracks: Track[], from: string, to: string) {
  if (!to || from === MASTER || from === to) return false;
  const target = tracks.find((t) => t.id === to);
  if (!target || target.kind === 'audio' || target.kind === 'instrument') return false;
  const pending = [to],
    seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop();
    if (id === from) return false;
    if (seen.has(id)) continue;
    seen.add(id);
    const t = tracks.find((t) => t.id === id);
    if (t) pending.push(...destinations(t));
  }
  return true;
}

export function restoreRoute(p: Project, t: Track, prior?: string) {
  return prior && !t.sends.some((s) => s.to === prior) && canRoute(p.tracks, t.id, prior) ? prior : MASTER;
}
export function removeTrack(p: Project, id: string): Project {
  if (id === MASTER) return p;
  const folder = p.folders?.find((f) => f.bus === id);
  if (folder)
    for (const member of folder.members) {
      const t = p.tracks.find((t) => t.id === member);
      if (t?.output === id) p = changeTrack(p, member, { output: restoreRoute(p, t, folder.priorOutputs?.[member]) });
    }
  p = withoutChannel(p, id);
  const sizes = { ...p.trackSizes };
  delete sizes[id];
  return {
    ...p,
    ...(p.trackOrder && { trackOrder: p.trackOrder.filter((k) => k !== id) }),
    ...(p.trackSizes && { trackSizes: Object.keys(sizes).length ? sizes : undefined }),
    clips: p.clips.filter((c) => c.track !== id),
    tracks: p.tracks
      .filter((t) => t.id !== id)
      .map((t) =>
        pruneSends({
          ...t,
          output: t.output === id ? MASTER : t.output,
          sends: t.sends.filter((s) => s.to !== id),
        }),
      ),
  };
}
// A lane belongs to the destination, even if other sends change order.
// Removing it must not leave a dangling reference in the session file.
function pruneSends(t: Track): Track {
  const keep = (strip: Strip) => {
    const drop = [...Object.keys(strip.curves), ...Object.keys(strip.bypassed ?? {})].filter(
      (k) => k.startsWith('send.') && !t.sends.some((s) => k.startsWith('send.' + s.to + '.')),
    );
    if (!drop.length) return strip;
    const curves = { ...strip.curves };
    const bypassed = { ...strip.bypassed };
    for (const k of drop) {
      delete curves[k];
      delete bypassed[k];
    }
    const next = { ...strip, curves };
    if (Object.keys(bypassed).length) next.bypassed = bypassed;
    else delete next.bypassed;
    return next;
  };
  return { ...t, mix: keep(t.mix), ...(t.edited && { edited: keep(t.edited) }) };
}
export function changeTrack(p: Project, id: string, delta: Partial<Track>): Project {
  const bus = (delta.name || delta.color) && p.folders?.find((f) => f.bus === id);
  return {
    ...p,
    ...(bus && {
      folders: p.folders.map((f) =>
        f === bus ? { ...f, name: delta.name ?? f.name, color: delta.color ?? f.color } : f,
      ),
    }),
    tracks: p.tracks.map((t) =>
      t.id === id ? (delta.sends ? pruneSends({ ...t, ...delta }) : { ...t, ...delta }) : t,
    ),
  };
}
export function printFor(t: Track, lib: Library) {
  if (t.kind === 'audio') return;
  for (const media of lib.values()) if (media.print?.track === t.id) return media;
}
export function editedSource(t: Track, lib: Library) {
  if (t.live) return;
  const m = printFor(t, lib);
  if (m && (m.print.edited || m.print.base !== m.version || (t.kind !== 'instrument' && t.warp))) return m;
}
export function stripFor(t: Track, lib: Library) {
  return editedSource(t, lib) ? (t.edited ?? newStrip()) : t.mix;
}
export function warpWindow(warp: ClipWarp, buffer: PcmAudio) {
  const rate = buffer.sampleRate;
  const start = Math.min(buffer.length, Math.round(warp.sourceStart * rate));
  const count = Math.max(0, Math.min(buffer.length - start, Math.round(warp.sourceLength * rate)));
  const output = count ? stretchFrames(warp, count) : 0;
  return { start, count, output, rate };
}
export function clipSourceDuration(clip: Pick<Clip, 'source' | 'warp'>, lib: Library) {
  const buffer = lib.get(clip.source)?.buffer;
  if (!buffer) return 0;
  if (!clip.warp) return buffer.duration;
  return warpWindow(clip.warp, buffer).output / buffer.sampleRate;
}
export function clipLength(clip: Clip, lib: Library) {
  return Math.max(0, Math.min(clip.length ?? Infinity, clipSourceDuration(clip, lib) - clip.offset));
}
export function sliceClip(c: Clip, end: number, a: number, b: number, id: string): Clip {
  const length = b - a;
  function section(fade: number, clock: FadePhase | undefined, cut: number) {
    const remaining = Math.max(0, Math.min(fade, end - c.start) - cut);
    const visible = Math.min(length, remaining);
    if (!visible || (!clock && !cut && remaining <= length)) return { visible };
    return {
      visible,
      clock: { duration: clock?.duration ?? Math.min(fade, end - c.start), elapsed: (clock?.elapsed ?? 0) + cut },
    };
  }
  const attack = section(c.fadeIn, c.fadeInPhase, a - c.start);
  const release = section(c.fadeOut, c.fadeOutPhase, end - b);
  return {
    ...c,
    id,
    start: a,
    offset: c.offset + (a - c.start),
    length: b === end && c.length === null ? null : length,
    fadeIn: attack.visible,
    fadeOut: release.visible,
    fadeInPhase: attack.clock,
    fadeOutPhase: release.clock,
  };
}
export function splitClip(p: Project, lib: Library, id: string, time: number) {
  const clip = p.clips.find((c) => c.id === id);
  if (!clip) return p;
  const first = time - clip.start,
    second = clipLength(clip, lib) - first;
  if (first < 1 / lib.get(clip.source).buffer.sampleRate || second < 1 / lib.get(clip.source).buffer.sampleRate)
    return p;
  const end = clip.start + clipLength(clip, lib);
  const left = sliceClip(clip, end, clip.start, time, clip.id);
  const right = sliceClip(clip, end, time, end, crypto.randomUUID());
  return {
    ...p,
    clips: [...p.clips.map((c) => (c === clip ? left : c)), right],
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
  const available = clipSourceDuration(clip, lib) - clip.offset;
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
      const before = sliceClip(c, stop, c.start, start + overlap, c.id);
      clips.push(overlap ? { ...before, fadeOut: overlap, fadeOutPhase: undefined } : before);
      if (!c.muted) fadeIn = Math.max(fadeIn, overlap);
    }
    if (stop - end >= halfSample) {
      const overlap = Math.min(end - c.start, fade);
      const at = end - overlap;
      const after = sliceClip(c, stop, at, stop, left ? crypto.randomUUID() : c.id);
      clips.push(overlap ? { ...after, fadeIn: overlap, fadeInPhase: undefined } : after);
      if (!c.muted) fadeOut = Math.max(fadeOut, overlap);
    }
  }
  if (take) clips.push({ ...take, fadeIn, fadeOut });
  return { ...project, clips };
}
export function snapped(t: number, p: Pick<Project, 'bpm' | 'tempo' | 'snap'>, disable = false) {
  return clamp(!p.snap || disable ? t : snapTime(pulse(p), t, 4 / p.snap), 0, maxTime);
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
export { setPoint as withPoint } from './pointOps';
