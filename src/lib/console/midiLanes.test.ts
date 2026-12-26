import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, mergeChanges, planChanges, sessionPlan } from './graph';
import { automationParameters, withLane, validLane } from './automation';
import { newProject, newTrack, changeTrack, type Project, type Track } from './model';
import { midiLatch, activeChords, midiMotion, omitLanes } from './midiLanes';
import {
  progressionPlayback,
  sparksDisplay,
  performedNotes,
  currentStep,
  chordDefault,
  sequenceDefault,
  sequenceNotes,
  melodyDefault,
  type MidiDevices,
} from './midiDevices';
import { varySequence } from './variation';
import { progressionDefault, composeDegrees } from './progression';
import { archive, readArchive } from './project';
import { Mixer } from './render';
function project(devices?: MidiDevices) {
  const p = newProject(),
    t = newTrack('instrument', 1);
  p.tracks.unshift(t);
  t.midiDevices = devices;
  return p;
}
const lane = (p: Project, key: string, ...points: number[][]) =>
  changeTrack(p, p.tracks[0].id, {
    mix: withLane(
      p.tracks[0].mix,
      key,
      points.map(([time, value]) => ({ time, value })),
    ),
  });
const notes = (p: Project) => performedNotes(p.tracks[0], p);
const sequence = {
  ...sequenceDefault,
  repeats: 1,
  count: 4,
  steps: [51, 53, 56, 58].map((pitch) => [{ pitch, chance: 100, length: 1, velocity: 100 }]),
};
test('the step clock reads automation before swing, including order, power and sparse transport updates', () => {
  const p = project({ recorded: false, sequence: { ...sequence, enabled: false } });
  const lib = new Map();
  const prev = sessionPlan(p, lib, 48000);
  assert.equal(notes(p).length, 0);
  let q = lane(p, 'midi.sequence.enabled', [0, 0], [0.125, 1]);
  q = lane(q, 'midi.sequence.mode', [0, 0], [0.25, 1]);
  q = lane(q, 'midi.sequence.transpose', [0, 0], [0.125, 12], [0.25, -12]);
  q = lane(q, 'midi.sequence.velocity', [0, 50]);
  q = lane(q, 'midi.sequence.swing', [0, 50]);
  q = lane(q, 'midi.sequence.gate', [0, 100]);
  const take = notes(q);
  assert.deepEqual(
    take.map((n) => n.pitch),
    [65, 41, 39],
  );
  assert.deepEqual(
    take.map((n) => n.start),
    [0.1875, 0.25, 0.4375],
  );
  assert.deepEqual(
    take.map((n) => n.duration),
    [0.0625, 0.1875, 0.0625],
  );
  assert.equal(take[0].velocity, 50);
  const s = q.tracks[0].midiDevices.sequence;
  assert.deepEqual(
    take.map((n) => currentStep(s, n.start, 120, 4, midiMotion(q.tracks[0].mix.curves).sequence)),
    [1, 1, 0],
  );
  const plan = sessionPlan(q, lib, 48000);
  const delta = structuredClone(planChanges(plan, prev));
  assert.deepEqual(mergeChanges(prev, delta), plan);
  assert.ok(plan.frames >= 0.5 * 48000);
  assert.ok(!JSON.stringify(delta).includes('midi.sequence.'));
  const gain = lane(q, 'gain', [0, -6]);
  assert.equal(notes(gain), take, 'an unrelated automation edit must reuse compiled MIDI');
  const dry = lane(q, 'midi.sequence.enabled', [0, 0]);
  assert.equal(notes(dry).length, 0);
  const mixed = new Mixer(plan, new Map(), 128);
  let peak = 0;
  for (let i = 0; i < plan.frames; i += 128) {
    mixed.process(i, 128);
    peak = Math.max(peak, ...mixed.master.left);
  }
  assert.ok(peak > 0);
});
test('MIDI source gates and manual chord automation apply at onset and stay off a printed track', () => {
  let p = project();
  const raw = (p.tracks[0].instrument.notes = [0, 0.3, 0.6].map((start, i) => ({
    id: String(i),
    start,
    duration: 0.16,
    pitch: 60,
    velocity: 90,
  })));
  p = lane(p, 'midi.recorded', [0, 0], [0.3, 1]);
  assert.deepEqual(notes(p), raw.slice(1));
  p = changeTrack(p, p.tracks[0].id, { midiDevices: { recorded: true, chords: chordDefault } });
  p = lane(p, 'midi.chords.shape', [0, 2], [0.6, 3]);
  p = lane(p, 'midi.chords.level', [0, 100], [0.6, 50]);
  assert.deepEqual(
    notes(p).map((n) => n.pitch),
    [60, 64, 67, 60, 63, 67],
  );
  assert.equal(notes(p).at(-1).velocity, 45);
  assert.equal(activeChords(p.tracks[0], 0.65).shape, 'minor');
  p = lane(p, 'midi.chords.enabled', [0, 1], [0.6, 0]);
  assert.deepEqual(
    notes(p).map((n) => n.pitch),
    [60, 64, 67, 60],
  );
  const strip = omitLanes(p.tracks[0].mix, 'midi.');
  assert.deepEqual(strip.curves, { gain: [], pan: [] });
});
test('Sparks uses per-step pitch and output, while phrase generation stays deterministic across renders', () => {
  let p = project({ recorded: false, melody: { ...melodyDefault, tokens: [9, 9, 9, 9], repeats: 2 } });
  p = lane(p, 'midi.melody.enabled', [0, 0], [0.25, 1]);
  p = lane(p, 'midi.melody.root', [0, 54], [0.5, 66]);
  p = lane(p, 'midi.melody.velocity', [0, 25]);
  assert.deepEqual(
    notes(p).map((n) => n.pitch),
    [54, 66, 66, 66, 66, 66, 66],
  );
  assert.ok(notes(p).every((n) => n.velocity < 30));
  p = lane(p, 'midi.melody.density', [0, 1], [1, 5]);
  p = lane(p, 'midi.melody.temperature', [0, 25], [1, 170]);
  const output = notes(p);
  assert.deepEqual(notes(structuredClone(p)), output);
  assert.ok(output.length);
});
test('changing chord colour, articulation and register generates valid voices across unequal shapes', () => {
  let p = project({
    recorded: false,
    chords: {
      ...chordDefault,
      enabled: false,
      mode: 'progression',
      progression: { ...progressionDefault, degrees: [0, 1, 2, 3], beats: 1, repeats: 1 },
    },
  });
  p = lane(p, 'midi.chords.enabled', [0, 1], [1.5, 0]);
  p = lane(p, 'midi.progression.colour', [0, 0], [0.5, 1], [1, 2]);
  p = lane(p, 'midi.progression.centre', [0, 45], [1, 80]);
  p = lane(p, 'midi.progression.strum', [0, -25], [1, 25]);
  p = lane(p, 'midi.progression.velocity', [0, 105], [1, 52]);
  const out = notes(p);
  assert.equal(out.length, 3 + 4 + 5);
  assert.ok(
    out.every((n, i) => n.start >= 0 && n.start < 1.5 && n.duration > 0 && (!i || out[i - 1].start <= n.start)),
  );
  assert.ok(out[0].pitch < out.at(-1).pitch);
  assert.ok(out[0].velocity > out.at(-1).velocity);
  const empty = lane(p, 'midi.progression.rhythm', [0, 1]);
  assert.ok(notes(empty).length);
});
test('the MIDI lane catalog validates every active scope and round-trips without confusing dormant controls', async () => {
  const p = project({
    recorded: true,
    sequence,
    melody: melodyDefault,
    chords: { ...chordDefault, mode: 'progression', progression: progressionDefault },
  });
  const t = p.tracks[0],
    signal = new AbortController().signal;
  const fields = automationParameters(t, t.mix).filter((f) => f.key.startsWith('midi.'));
  assert.ok(fields.length > 26);
  for (const f of fields) {
    assert.ok(validLane(f.key, [{ time: 0, value: f.value }], t), f.key + ' ' + f.value);
    assert.ok(!validLane(f.key, [{ time: 0.5, value: f.max + 1 }], t));
    if (f.toggle || f.discrete) assert.ok(!validLane(f.key, [{ time: 0, value: f.min + 0.5 }], t));
    t.mix = withLane(t.mix, f.key, [
      { time: 0, value: f.min },
      { time: 2, value: f.max },
    ]);
  }
  assert.ok(!validLane('midi.sequence.mode', [], newTrack('instrument', 1)));
  const data = await archive(p, new Map(), 'MIDI automation', signal, () => {});
  const q = await readArchive(data, signal, () => {});
  assert.deepEqual(q.project.tracks[0].mix.curves, t.mix.curves);
  assert.deepEqual(notes(q.project), notes(p));
  assert.deepEqual(buildPlan(q.project, new Map(), 48000), buildPlan(p, new Map(), 48000));
});
test('automating recorded MIDI alone retains stable arrays across subscriptions, fader moves and independent takes', () => {
  const p = project();
  const events = Array.from({ length: 3000 }, (_, i) => ({
    id: 'note' + i,
    start: i / 100,
    velocity: 100,
    pitch: 48 + (i % 12),
    duration: 0.05,
  }));
  p.tracks[0].instrument.notes = events;
  assert.equal(notes(lane(p, 'midi.recorded', [0, 1])), events);
  const gated = lane(p, 'midi.recorded', [0, 0], [15, 1]);
  const left = notes(gated);
  assert.equal(left.length, 1500);
  assert.equal(notes(gated), left);
  const q = project();
  q.tracks[0].instrument.notes = events.slice(0, 300);
  q.tracks[0].mix = gated.tracks[0].mix;
  assert.equal(notes(q).length, 0);
  assert.equal(notes(lane(gated, 'gain', [0, -6])), left);
  assert.equal(notes(lane(gated, 'midi.recorded', [0, 0], [1, 1])).length, 2900);
});

test('a percussion role in Sparks never disables or retunes an independent step sequencer', () => {
  const key = 'midi.sequence.transpose';
  const p = project({ recorded: false, sequence, melody: { ...melodyDefault, part: 'percussion' } });
  const t = p.tracks[0];
  const controls = automationParameters(t, t.mix);
  assert.equal(controls.find((c) => c.key === key)?.group, 'Step sequencer');
  assert.ok(!controls.some((c) => c.key === 'midi.melody.transpose'));
  const q = lane(p, key, [0, 0], [0.125, 2]);
  assert.equal(automationParameters(q.tracks[0], q.tracks[0].mix).find((c) => c.key === key)?.group, 'Step sequencer');
  assert.deepEqual(
    notes(q).map((n) => n.pitch),
    [51, 55, 58, 60],
  );
  assert.equal(midiLatch(q.tracks[0], key, 120, 0.125).value, 2);
});

test('readouts and agents see the last swung step, while values are sampled before swing', () => {
  let p = project({ recorded: false, sequence: { ...sequence, swing: 75 } });
  const key = 'midi.sequence.transpose';
  p = lane(p, key, [0, 0], [0.25, 12]);
  const latch = (time: number) => midiLatch(p.tracks[0], key, 120, time);
  assert.deepEqual(latch(0.2), { at: 0, value: 0 });
  assert.deepEqual(latch(0.21875), { at: 0.125, value: 6 });
  assert.deepEqual(latch(0.25), { at: 0.25, value: 12 });
  p = lane(p, 'midi.sequence.swing', [0, 0], [0.125, 50]);
  assert.deepEqual(latch(0.1875), { at: 0.125, value: 6 });
  assert.deepEqual(latch(0.17), { at: 0, value: 0 });
});

test('neutral automation preserves the stored Sparks phrase and all repeats of a progression', () => {
  const d: MidiDevices = {
    recorded: false,
    melody: { ...melodyDefault, tokens: [10, 1, 4, 12], prompt: 'recorded' },
    chords: {
      ...chordDefault,
      mode: 'progression',
      progression: { ...progressionDefault, repeats: 4, colour: 'ninth' },
    },
  };
  const p = project(d);
  let q = p;
  for (const par of automationParameters(p.tracks[0], p.tracks[0].mix)) {
    if (!par.key.startsWith('midi.')) continue;
    q = lane(q, par.key, [0, par.value]);
    assert.deepEqual(notes(q), notes(p), par.key);
  }
  const changed = lane(q, 'midi.melody.density', [0, 3], [1, 5]);
  const a = changed.tracks[0];
  assert.equal(sparksDisplay(a, p, 0).phrase, d.melody);
  assert.equal(sparksDisplay(a, p, 1).phrase.density, 4);
  assert.deepEqual(midiLatch(a, 'midi.melody.density', 120, 0.9), { at: 0, value: 3 });
  assert.deepEqual(midiLatch(a, 'midi.melody.density', 120, 1.4), { at: 1, value: 5 });
  const g = lane(q, 'midi.progression.centre', [0, 51], [6, 77]);
  const { voices } = progressionPlayback(d.chords, p.bpm, midiMotion(g.tracks[0].mix.curves));
  assert.equal(voices.length, 16);
  const played = notes(g);
  for (const [i, v] of voices.entries()) {
    assert.deepEqual(
      v.pitches,
      played.filter((n) => n.id.startsWith('progression-' + i + '-')).map((n) => n.pitch),
    );
  }
});

test('automated seeds change at repeat boundaries and survive save, reopening and random transport access', async () => {
  const seq = { ...sequence, mode: 'shuffle' as const, variation: 91, repeats: 3 };
  const start = project({ recorded: false, sequence: seq });
  const key = 'midi.sequence.seed';
  const p = lane(start, key, [0, seq.seed], [0.16, 0xffffffff], [0.78, seq.seed]);
  const motion = midiMotion(p.tracks[0].mix.curves);
  const original = sequenceNotes(seq, 120);
  const second = sequenceNotes(varySequence(seq, 0xffffffff, 91), 120);
  const mid = (n: { start: number }) => n.start >= 0.5 && n.start < 1;
  assert.deepEqual(notes(p).filter(mid), second.filter(mid));
  assert.deepEqual(
    notes(p).filter((n) => !mid(n)),
    original.filter((n) => !mid(n)),
  );
  assert.deepEqual(midiLatch(p.tracks[0], key, 120, 0.45), { value: seq.seed, at: 0 });
  assert.deepEqual(midiLatch(p.tracks[0], key, 120, 0.5), { value: 0xffffffff, at: 0.5 });
  for (const t of [1.05, 0.02, 0.75, 0.53, 0.12, 0.92]) {
    const compare = t >= 0.5 && t < 1 ? { ...seq, seed: 0xffffffff } : seq;
    assert.equal(currentStep(seq, t, 120, 4, motion.sequence), currentStep(compare, t, 120, 4));
  }
  const prog = { ...progressionDefault, repeats: 2, beats: 1, locks: [2] };
  const chords = { ...chordDefault, mode: 'progression' as const, progression: prog };
  const melody = { ...melodyDefault, tokens: [9, 3, 4, 8] };
  let q = project({ recorded: true, chords, melody });
  q = lane(q, 'midi.melody.seed', [0, melody.seed], [0.3, 13]);
  q = lane(q, 'midi.progression.seed', [0, prog.seed], [1.1, 244]);
  const t = q.tracks[0];
  assert.equal(sparksDisplay(t, q, 0).phrase, melody);
  assert.equal(sparksDisplay(t, q, 1).phrase.seed, 13);
  const { steps } = progressionPlayback(chords, q.bpm, midiMotion(t.mix.curves));
  assert.equal(steps[3].progression.degrees, prog.degrees);
  assert.deepEqual(steps[4].progression.degrees, composeDegrees({ ...prog, seed: 244 }, chords.scale));
  assert.equal(steps[4].progression.degrees[2], prog.degrees[2]);
  assert.deepEqual(notes(structuredClone(q)), notes(q));
});
