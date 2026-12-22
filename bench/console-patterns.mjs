// Performance of the MIDI services on the control thread. No audio device required.
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { newTrack } from '../src/lib/console/model.ts';
import { chordDefault, melodyDefault, performedNotes } from '../src/lib/console/midiDevices.ts';
import { changedSpan, spliceItems } from '../src/lib/console/arrayEdit.ts';
import { generateMelody } from '../src/lib/console/melody.ts';

const tempo = { bpm: 124, beats: 4 };
const track = newTrack('instrument', 1);
const n = Number(process.env.PATTERN_NOTES ?? 12000);
assert.ok(n >= 128 && n <= 50000 && Number.isInteger(n));
const original = Array.from({ length: n }, (_, i) => ({
  id: 'note-' + i,
  start: i * 0.125,
  duration: 0.18,
  pitch: 48 + (i % 20),
  velocity: 60 + (i % 50),
}));
const chords = { ...chordDefault, shape: 'diatonic7' };
track.instrument = { ...track.instrument, notes: original };
track.midiDevices = { recorded: true, chords };
const timings = {};
function measure(label, fn, trials, warm = 5) {
  const costs = [];
  for (let i = 0; i < trials + warm; i++) {
    const now = performance.now();
    fn(i);
    const cost = performance.now() - now;
    if (i >= warm) costs.push(cost);
  }
  costs.sort((a, b) => a - b);
  timings[label] = {
    p50ms: +costs[Math.floor(trials * 0.5)].toFixed(4),
    p95ms: +costs[Math.floor(trials * 0.95)].toFixed(4),
  };
}
const melody = { ...melodyDefault, prompt: 'recorded', tokens: Array(64).fill(0) };
measure(
  '64-step continuation',
  (seed) => {
    const tokens = generateMelody({ ...melody, seed }, tempo.bpm, tempo.beats, original);
    assert.equal(tokens.length, 64);
  },
  60,
);
measure(
  'New four-voice voicing',
  (i) => {
    const rendered = performedNotes(
      { ...track, midiDevices: { recorded: true, chords: { ...chords, level: 80 + (i % 5) } } },
      tempo,
    );
    assert.equal(rendered.length, 4 * n);
  },
  16,
  2,
);
let current = track;
let out = performedNotes(current, tempo);
measure(
  'Edit one held note and diff',
  (i) => {
    const notes = current.instrument.notes;
    const mid = Math.floor(n / 2);
    const revised = spliceItems(notes, mid, mid + 1, [{ ...notes[mid], pitch: 50 + (i % 25) }]);
    current = { ...current, instrument: { ...current.instrument, notes: revised } };
    const next = performedNotes(current, tempo);
    const { start, tail } = changedSpan(out, next);
    assert.equal(next.length - start - tail, 4);
    out = next;
  },
  100,
  10,
);
measure(
  '1,000 unchanged reads',
  () => {
    for (let i = 0; i < 1000; i++) assert.equal(performedNotes(current, tempo), out);
  },
  100,
);
console.log(n, 'input notes,', out.length, 'output notes');
console.table(timings);
if (global.gc) {
  // Keep the undo entries alive, just as the application would. Give the
  // engine a chance to collect weak cache entries between gestures.
  const history = [];
  await setImmediate();
  global.gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 12; i++) {
    const revision = { ...current, midiDevices: { recorded: true, chords: { ...chords, level: 70 + i } } };
    history.push(revision);
    assert.equal(performedNotes(revision, tempo).length, n * 4);
    await setImmediate();
  }
  global.gc();
  console.log(
    'Additional retained heap for',
    history.length,
    'undo entries (MiB)',
    ((process.memoryUsage().heapUsed - before) / 1048576).toFixed(2),
  );
  assert.equal(performedNotes(history[0], tempo)[1].velocity, 42);
  assert.equal(out.length, n * 4);
}
