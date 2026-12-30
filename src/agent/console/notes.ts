import {pulse} from '../../lib/console/tempo';
import { check } from '../jobs';
import { type Context, bind, instrument, only, setTrack, validRange } from './context';
import type { Op } from './schema';
import { editedNotes, quantize } from '../../lib/console/midiNotes';
import { note } from '../../lib/console/instrumentSchema';
import { type MidiNote, noteLimit, noteSummary, expressionLimit } from '../../lib/console/instrument';
import { printLimitFor, printPerformanceTo } from '../../lib/console/midiEditing';

export function notes(c: Context, a: Op<'notes'>) {
  const t = instrument(c, a.track);
  const { mode, notes, ids, range } = a;
  const mandatory = ['op', 'track', 'mode'];
  if (mode === 'print') {
    only(a, ...mandatory, 'alias');
    const error = printLimitFor(t, c.project);
    check(!error, error);
    const { project, destination } = printPerformanceTo(t, c.project);
    c.project = project;
    bind(c, a.alias, destination.id);
    return {
      track: destination.id,
      count: destination.instrument.notes.length,
      summary: t.name + ' · Print MIDI to a new track and mute the original',
    };
  }
  const old = t.instrument.notes;
  let next: MidiNote[];
  let count = 0;
  if (mode === 'append' || mode === 'replace' || mode === 'update') {
    only(a, ...mandatory, 'notes');
    check(notes?.length, 'Supply notes.');
    const changes = notes.map((n) => {
      if (mode === 'update') check(n.id, 'Each replacement note needs its existing ID.');
      const current = { ...n, id: n.id ?? crypto.randomUUID() };
      check(note.safeParse(current).success, 'Invalid note or unordered expression points.');
      return current;
    });
    const keys = new Set(changes.map((n) => n.id));
    check(keys.size === changes.length, 'Duplicate note ID.');
    const overlap = old.filter((n) => keys.has(n.id)).length;
    if (mode === 'append') check(!overlap, 'A note with this ID already exists.');
    if (mode === 'update') check(overlap === changes.length, 'A note being updated no longer exists.');
    next = editedNotes(mode === 'replace' ? [] : old, keys, changes);
    count = changes.length;
  } else {
    only(
      a,
      ...mandatory,
      'ids',
      'range',
      ...(mode === 'quantize' ? ['division', 'strength'] : mode === 'transpose' ? ['semitones'] : []),
    );
    if (range) validRange(range);
    check(!(ids && range), 'Specify note IDs or a time range.');
    if (mode === 'transpose') check(a.semitones, 'Specify a nonzero semitone change.');
    const grid = 1 / (a.division ?? 4);
    const chosen = ids && new Set(ids);
    const remove = new Set<string>();
    const changes: MidiNote[] = [];
    for (const n of old) {
      if ((chosen && !chosen.has(n.id)) || (range && (n.start < range.start || n.start >= range.end))) continue;
      remove.add(n.id);
      if (mode === 'remove') continue;
      const after =
        mode === 'transpose'
          ? { ...n, pitch: n.pitch + a.semitones }
          : { ...n, start: n.start + ((quantize(n.start, grid, pulse(c.project)) - n.start) * (a.strength ?? 100)) / 100 };
      check(
        after.pitch >= 0 && after.pitch <= 127 && after.start + after.duration <= 86400,
        'Note would leave the timeline or MIDI pitch range.',
      );
      changes.push(after);
    }
    count = remove.size;
    check(count && (!ids || count === ids.length), 'No matching notes, duplicate or unknown IDs.');
    next = editedNotes(old, remove, changes);
  }
  check(
    next.length <= noteLimit && noteSummary(next).expressions <= expressionLimit,
    'Note or expression limit exceeded.',
  );
  setTrack(c, t, {
    instrument: { ...t.instrument, notes: next },
    live: true,
    ...(mode === 'replace' && { warp: undefined }),
  });
  return { track: t.id, count, total: next.length, summary: t.name + ' · ' + mode + ' · ' + count + ' MIDI notes' };
}
