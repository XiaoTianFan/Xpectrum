import type { MidiNote } from './instrument';
import { clamp, maxTime } from './model';

export const minDuration = 0.002;
export function noteBounds(notes: readonly MidiNote[]) {
  let first = maxTime,
    end = 0,
    low = 127,
    high = 0;
  for (const note of notes) {
    first = Math.min(first, note.start);
    end = Math.max(end, note.start + note.duration);
    low = Math.min(low, note.pitch);
    high = Math.max(high, note.pitch);
  }
  return { first, end, low, high };
}

export function quantize(seconds: number, grid: number) {
  return grid > 0 ? Math.round(seconds / grid) * grid : seconds;
}

// Clamp the entire selection once. Independent clamping would collapse
// the intervals of a chord dragged past the end of the keyboard.
export function moveNotes(notes: readonly MidiNote[], seconds: number, semitones: number): MidiNote[] {
  const { first, end, low, high } = noteBounds(notes);
  const offset = clamp(seconds, -first, maxTime - end);
  const shift = clamp(Math.round(semitones), -low, 127 - high);
  return notes.map((n) => ({ ...n, start: n.start + offset, pitch: n.pitch + shift }));
}
export function resizeNotes(notes: readonly MidiNote[], delta: number): MidiNote[] {
  return notes.map((n) => ({
    ...n,
    duration: clamp(n.duration + delta, Math.min(minDuration, n.duration), maxTime - n.start),
  }));
}
export function quantizeNotes(notes: readonly MidiNote[], grid: number) {
  return notes.map((n) => ({ ...n, start: clamp(quantize(n.start, grid), 0, maxTime - n.duration) }));
}
export function duplicateNotes(notes: readonly MidiNote[], at?: number): MidiNote[] {
  const { first, end } = noteBounds(notes);
  const start = at ?? end;
  if (start < 0 || start + (end - first) > maxTime) return [];
  return notes.map((n) => ({ ...n, id: crypto.randomUUID(), start: start + (n.start - first) }));
}

export function editedNotes(all: readonly MidiNote[], removed: ReadonlySet<string>, added: readonly MidiNote[]) {
  return all
    .filter((n) => !removed.has(n.id))
    .concat(added)
    .sort((a, b) => a.start - b.start);
}
