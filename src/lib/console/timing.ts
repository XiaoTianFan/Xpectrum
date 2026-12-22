import { flat, straight, makeWarp, mapTime, stretchFrames, type Point } from '../processors/warp';
import { clamp, clipLength, maxTime, warpWindow, type Track, type Library, type Clip, type ClipWarp } from './model';

export function newWarp(sourceStart: number, sourceLength: number): ClipWarp {
  return {
    kind: 'stretch',
    mode: 'interval',
    algorithm: 'music',
    preserve: true,
    percent: 100,
    sourceStart,
    sourceLength,
    pins: straight(),
    curve: flat(),
  };
}

export function durationOf(edit: ClipWarp, rate = 48000) {
  return stretchFrames(edit, Math.round(edit.sourceLength * rate)) / rate;
}
export function mapping(edit: ClipWarp, rate: number) {
  const end = Math.max(1, Math.round(edit.sourceLength * rate));
  return makeWarp(edit, { start: 0, end }, rate, end);
}
export function atCurve(curve: Point[], x: number) {
  let lo = 0,
    hi = curve.length - 1;
  while (hi - lo > 1) {
    const i = (hi + lo) >>> 1;
    if (curve[i].x <= x) lo = i;
    else hi = i;
  }
  const a = curve[lo],
    b = curve[hi];
  return a.y + (b.y - a.y) * clamp((x - a.x) / (b.x - a.x), 0, 1);
}

// A split normally reuses the parent's exact PCM, even through a crossfade.
// On the first independent edit, isolate the corresponding source span and
// rebase both the source and target coordinates to the visible subclip.
export function editForClip(clip: Clip, lib: Library): ClipWarp {
  const prior = clip.warp;
  const length = clipLength(clip, lib);
  if (!prior) return newWarp(clip.offset, length);
  const { rate, count, output } = warpWindow(prior, lib.get(clip.source).buffer);
  if (!clip.offset && Math.abs(output / rate - length) < 0.5 / rate && Math.round(prior.sourceLength * rate) === count)
    return prior;
  const map = makeWarp(prior, { start: 0, end: count }, rate, count);
  const start = clip.offset,
    stop = start + length;
  const a = mapTime(map, start, true),
    b = mapTime(map, stop, true);
  const left = (start * rate) / output,
    right = (stop * rate) / output;
  const section = { ...prior, sourceStart: prior.sourceStart + a, sourceLength: Math.max(1 / rate, b - a) };
  const first = (a * rate) / count,
    last = (b * rate) / count;
  const lo = atCurve(prior.pins, first),
    hi = atCurve(prior.pins, last);
  const pins = prior.pins
    .filter((p) => p.x > first + 1e-8 && p.x < last - 1e-8)
    .map((p) => ({ x: (p.x - first) / (last - first), y: (p.y - lo) / (hi - lo) }));
  section.pins = [{ x: 0, y: 0 }, ...pins, { x: 1, y: 1 }];
  if (prior.mode === 'interval') section.percent = clamp((100 * length) / section.sourceLength, 12.5, 800);
  const curve = prior.curve
    .filter((p) => p.x > left + 1e-8 && p.x < right - 1e-8)
    .map((p) => ({ x: (p.x - left) / (right - left), y: p.y }));
  section.curve = [{ x: 0, y: atCurve(prior.curve, left) }, ...curve, { x: 1, y: atCurve(prior.curve, right) }];
  return setDurationPercent(section, section.percent);
}

export function setDurationPercent(edit: ClipWarp, value: number) {
  let lo = 12.5,
    hi = 800;
  if (edit.mode === 'curve') {
    lo = 25;
    hi = 400;
  } else {
    for (let i = 1; i < edit.pins.length; i++) {
      const p = edit.pins[i - 1],
        q = edit.pins[i];
      const factor = (q.x - p.x) / (q.y - p.y);
      lo = Math.max(lo, 12.5 * factor);
      hi = Math.min(hi, 800 * factor);
    }
  }
  return { ...edit, percent: clamp(value, lo, hi) };
}

// Dragging an internal pin changes the two neighbouring intervals only.
// Dragging the last pin keeps all earlier anchors at their absolute times.
export function movePin(edit: ClipWarp, index: number, duration: number): ClipWarp {
  if (index <= 0 || index >= edit.pins.length) return edit;
  const pins = edit.pins.slice();
  const current = (edit.sourceLength * edit.percent) / 100;
  const prev = pins[index - 1],
    pin = pins[index],
    next = pins[index + 1];
  const dx = (pin.x - prev.x) * edit.sourceLength;
  let min = prev.y * current + dx / 8,
    max = prev.y * current + dx * 8;
  if (next) {
    const end = (next.x - pin.x) * edit.sourceLength;
    min = Math.max(min, next.y * current - end * 8);
    max = Math.min(max, next.y * current - end / 8);
    pins[index] = { x: pin.x, y: clamp(duration, min, max) / current };
    return { ...edit, pins };
  }
  const total = clamp(duration, min, max);
  for (let i = 1; i < index; i++) pins[i] = { x: pins[i].x, y: (pins[i].y * current) / total };
  return { ...edit, percent: clamp((total / edit.sourceLength) * 100, 12.5, 800), pins };
}

export function addPin(edit: ClipWarp, at: number) {
  const y = clamp(at, 0, 1);
  const index = edit.pins.findIndex((p) => p.y >= y);
  if (index < 1 || edit.pins.length >= 10000) return { edit, index: Math.max(0, index) };
  const a = edit.pins[index - 1],
    b = edit.pins[index];
  const epsilon = Math.max(1e-7, 0.0001 / (edit.sourceLength * edit.percent * 0.01));
  if (y - a.y < epsilon) return { edit, index: index - 1 };
  if (b.y - y < epsilon) return { edit, index };
  const x = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
  const pins = edit.pins.slice();
  pins.splice(index, 0, { x, y });
  return { edit: { ...edit, pins }, index };
}

export function applyClipWarp(clip: Clip, edit: ClipWarp, lib: Library, reset = false): Clip {
  const media = lib.get(clip.source);
  const { rate, count, output } = warpWindow(edit, media.buffer);
  const after = (reset ? count : output) / rate;
  if (!count || !after || edit.sourceLength < 1 / 96000) throw new Error('Select a longer clip to stretch.');
  if (after + clip.start > maxTime || output * media.buffer.numberOfChannels > 160_000_000)
    throw new Error('The stretched clip would be too long. Shorten it or split it first.');
  const length = reset && edit.sourceStart + after < media.buffer.duration - 0.5 / rate ? after : null;
  return {
    ...clip,
    warp: reset ? undefined : edit,
    offset: reset ? edit.sourceStart : 0,
    length,
    fadeIn: Math.min(clip.fadeIn, after),
    fadeOut: Math.min(clip.fadeOut, after),
  };
}

export function midiWarp(track: Track) {
  const notes = track.instrument?.notes;
  if (!notes?.length) return;
  let first = Infinity,
    last = -Infinity;
  for (const n of notes) {
    first = Math.min(first, n.start);
    last = Math.max(last, n.start + n.duration);
  }
  const prior = track.warp;
  if (!prior) return newWarp(first, last - first);
  // Keep the map when the whole MIDI clip moves. New performances can
  // extend the span. Rebase at the same pin positions without re-warping.
  const span = last - first;
  if (Math.abs(durationOf(prior) - span) > 0.5 / 48000)
    return {
      ...newWarp(first, span),
      pins: prior.pins.map((p) => ({ x: p.y, y: p.y })),
      algorithm: prior.algorithm,
      mode: prior.mode,
    };
  return { ...prior, sourceStart: first };
}

export function applyMidiWarp(track: Track, edit: ClipWarp, reset = false): Track {
  const previous = midiWarp(track);
  if (!previous) return track;
  const old = mapping(previous, 48000);
  const next = reset ? undefined : mapping(edit, 48000);
  const at = (t: number) => Math.max(0, edit.sourceStart + mapTime(next, mapTime(old, t - previous.sourceStart, true)));
  const notes = track.instrument.notes.map((n) => {
    const start = at(n.start),
      end = at(n.start + n.duration);
    if (end > maxTime) throw new Error('These notes would exceed the timeline.');
    const duration = Math.max(1 / 96000, end - start);
    const expression = n.expression
      ?.map((p) => ({ ...p, at: clamp((at(n.start + p.at * n.duration) - start) / duration, 0, 1 - 1e-10) }))
      .filter((p, i, all) => !i || p.at > all[i - 1].at);
    return { ...n, start, duration, ...(expression && { expression }) };
  });
  return { ...track, live: true, warp: reset ? undefined : edit, instrument: { ...track.instrument, notes } };
}
