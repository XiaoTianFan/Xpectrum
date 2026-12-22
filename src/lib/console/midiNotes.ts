import { noteSummary, rememberReplacement, type MidiNote } from './instrument';
import { spliceItems } from './arrayEdit';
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
  // Most brush, velocity, keyboard and duration edits replace one event.
  // Only the equal-onset chord can change order. A shifted event or
  // unordered import still uses a full stable merge below.
  if (removed.size === 1 && added.length === 1 && noteSummary(all).ordered) {
    const note = added[0];
    let lo = 0,
      end = all.length;
    while (lo < end) {
      const i = (lo + end) >>> 1;
      if (all[i].start <= note.start) lo = i + 1;
      else end = i;
    }
    for (let i = end - 1; i >= 0 && all[i].start === note.start; i--) {
      if (!removed.has(all[i].id)) continue;
      const replacement = i === end - 1 ? [note] : [...all.slice(i + 1, end), note];
      const next = spliceItems(all, i, end, replacement);
      rememberReplacement(next, all, all[i], note);
      return next;
    }
  }
  return all
    .filter((n) => !removed.has(n.id))
    .concat(added)
    .sort((a, b) => a.start - b.start);
}
