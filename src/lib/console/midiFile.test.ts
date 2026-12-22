import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMidi, writeMidi, midiFileLimit } from './midiFile';
import { type MidiNote, sliceMidiNote, withExpression } from './instrument';
import { duplicateNotes, editedNotes, moveNotes, noteBounds, quantizeNotes, resizeNotes } from './midiNotes';
import { layout, lineX, lineY, noteIndex, noteAt, pitchAt, timeAt, inRectangle } from './midiPaint';
import { maxTime } from './model';

const note = (pitch: number, start: number, duration: number, velocity = 96): MidiNote => ({
  id: crypto.randomUUID(),
  pitch,
  start,
  duration,
  velocity,
});
const file = (division: number, ...tracks: number[][]) => {
  const bytes = [
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    tracks.length > 1 ? 1 : 0,
    0,
    tracks.length,
    division >> 8,
    division & 255,
  ];
  for (const events of tracks) bytes.push(77, 84, 114, 107, 0, 0, 0, events.length + 4, ...events, 0, 255, 47, 0);
  return new Uint8Array(bytes);
};

test('type 1 MIDI merges tempo changes, running status and held notes in absolute time', () => {
  const bytes = file(
    96,
    [0, 255, 81, 3, 7, 161, 32, 96, 255, 81, 3, 15, 66, 64],
    [0, 144, 60, 120, 48, 64, 90, 48, 176, 64, 127, 0, 128, 60, 0, 24, 64, 0, 72, 176, 64, 0],
  );
  const [a, b] = readMidi(bytes, 2);
  assert.equal(a.start, 2);
  assert.equal(a.duration, 1.5);
  assert.equal(b.start, 2.25);
  assert.equal(b.duration, 1.25);
  assert.equal(b.pitch, 64);
  assert.equal(b.velocity, 90);
  assert.notEqual(a.id, b.id);
});

test('SMPTE notes ignore tempo and note-on zero acts as note-off', () => {
  const bytes = file((256 - 25) * 256 + 40, [0, 145, 30, 22, 0, 255, 81, 3, 15, 66, 64, 135, 104, 145, 30, 0]);
  assert.equal(readMidi(bytes)[0].duration, 1);
});

test('MIDI bend and CC1 follow their channel, including held notes, and survive export', () => {
  const bytes = file(
    96,
    [
      0, 144, 64, 112, 0, 145, 67, 96, 24, 224, 127, 127, 0, 176, 1, 74, 24, 176, 64, 127, 0, 128, 64, 0, 24, 224, 0, 0,
      0, 129, 67, 0, 24, 176, 64, 0,
    ],
  );
  const notes = readMidi(bytes);
  assert.equal(notes[0].duration, 0.5);
  assert.deepEqual(notes[0].expression, [
    { at: 0.25, bend: 2, modulation: 74 },
    { at: 0.75, bend: -2, modulation: 74 },
  ]);
  assert.equal(notes[1].expression, undefined);
  const roundtrip = readMidi(writeMidi(notes, 120, 4));
  assert.deepEqual(roundtrip[0].expression, notes[0].expression);
  assert.equal(roundtrip[1].expression, undefined);
});

test('trimming a gesture retains its initial state and stretching retimes it proportionately', () => {
  const start = withExpression(note(60, 2, 4), [
    { at: 2.5, bend: 1, modulation: 0 },
    { at: 4.5, bend: -1, modulation: 13 },
  ]);
  const end = sliceMidiNote(start, 3, 5);
  assert.equal(end.duration, 2);
  assert.equal(end.id, start.id);
  assert.deepEqual(end.expression, [
    { at: 0, bend: 1, modulation: 0 },
    { at: 0.75, bend: -1, modulation: 13 },
  ]);
  const stretched = { ...end, duration: 4 };
  const [after] = readMidi(writeMidi([stretched], 120, 4));
  assert.equal(after.start + after.expression[1].at * after.duration, 6);
  assert.equal(after.expression[1].modulation, 13);
  assert.equal(start.expression[0].at, 0.125);
});

test('MIDI export preserves overlapping unisons, velocities, absolute offsets and drum mapping', () => {
  const notes = [
    note(36, 0.1303, 0.8756),
    note(36, 0.164, 0.1249, 97),
    note(61, 0.331, 0.571, 62),
    note(77, 2.7, 0.99),
  ];
  const exported = writeMidi(notes, 123.75, 7);
  const loaded = readMidi(exported);
  assert.equal(loaded.length, notes.length);
  for (let i = 0; i < notes.length; i++) {
    const a = loaded[i],
      b = notes[i];
    assert.equal(a.pitch, b.pitch);
    assert.equal(a.velocity, b.velocity);
    assert.ok(Math.abs(a.start - b.start) < 0.0003 && Math.abs(a.duration - b.duration) < 0.0006);
  }
  const kit = writeMidi(notes.slice(0, 1), 120, 4, true);
  assert.ok(kit.includes(0x99) && kit.includes(0x89));
});

test('invalid, oversized and truncated MIDI data fail before creating events', () => {
  assert.throws(() => readMidi(new Uint8Array(midiFileLimit + 1)), /8 MB/);
  assert.throws(() => readMidi(file(96, [0, 70, 0])), /Invalid/);
  assert.throws(() => readMidi(file(0, [0, 144, 72, 1])), /Invalid/);
  assert.throws(() => readMidi(file(96, [0, 144, 72, 1]).subarray(0, 25)), /Invalid/);
  assert.throws(() => readMidi(file(96, [128, 128, 128, 128, 0, 144, 72, 1])), /Invalid/);
  assert.throws(() => readMidi(file(96, [])), /No MIDI notes/);
  assert.throws(() => writeMidi([note(69, 0, 0.1)], 0, 4));
  assert.throws(() => writeMidi([note(69, Infinity, 0.1)], 120, 4));
});

test('moving chords, resizing, snapping, duplicating and replacing preserve bounds and identities', () => {
  const original = [note(0, 0.11, 0.4), note(96, 0.26, 0.2)];
  assert.deepEqual(noteBounds(original), { first: 0.11, end: 0.51, high: 96, low: 0 });
  const left = moveNotes(original, -500, 55);
  assert.equal(left[0].start, 0);
  assert.equal(left[0].pitch, 31);
  assert.equal(left[1].pitch, 127);
  assert.ok(Math.abs(left[1].start - 0.15) < 1e-10);
  const right = moveNotes(original, 1e8, -2);
  assert.ok(Math.abs(noteBounds(right).end - maxTime) < 1e-8);
  assert.equal(right[1].pitch, 96);
  assert.deepEqual(duplicateNotes(right), []);
  const copies = duplicateNotes(original);
  assert.equal(copies[0].start, 0.51);
  assert.notEqual(copies[0].id, original[0].id);
  assert.equal(resizeNotes(original, -8)[0].duration, 0.002);
  const snapped = quantizeNotes(original, 0.125);
  assert.equal(snapped[0].start, 0.125);
  assert.equal(snapped[1].start, 0.25);
  assert.equal(snapped[1].duration, original[1].duration);
  const replaced = editedNotes(original, new Set([original[0].id]), copies);
  assert.equal(replaced.length, 3);
  assert.equal(replaced[0].id, original[1].id);
  assert.equal(original[0].start, 0.11);
});

test('roll viewport hit testing handles exact key rows, crossing sustains and drag selection', () => {
  const l = layout(
    { left: 50, center: 60, row: 16, scale: 125 },
    { width: 500, height: 280 },
    false,
    true,
    120,
    4,
    0.125,
  );
  const events = [note(60, 10, 45), note(64, 50.25, 0.25), note(67, 49, 0.75), note(45, 70, 2)];
  const visible = noteIndex(events)(l);
  assert.deepEqual(visible, events.slice(0, 2));
  const hit = { x: lineX(l, 50.3), y: lineY(l, 64) + 7 };
  assert.equal(pitchAt(l, hit.y), 64);
  assert.equal(timeAt(l, hit.x), 50.3);
  assert.equal(noteAt(l, visible, hit), events[1]);
  const box = { start: { x: l.keys, y: lineY(l, 65) }, end: { x: hit.x + 10, y: lineY(l, 59) } };
  assert.equal(inRectangle(l, visible, box).length, 2);
  assert.equal(noteAt(l, visible, { x: lineX(l, 50.25) + 1, y: l.height - 4 }), events[1]);
});
