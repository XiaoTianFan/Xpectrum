import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, mergeChanges, planChanges, sessionPlan } from './graph';
import { automationParameters, withLane, validLane } from './automation';
import { newProject, newTrack, changeTrack, type Project, type Track } from './model';
import { activeChords, midiMotion, omitLanes } from './midiLanes';
import {
  performedNotes,
  currentStep,
  chordDefault,
  sequenceDefault,
  melodyDefault,
  type MidiDevices,
} from './midiDevices';
import { progressionDefault } from './progression';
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
