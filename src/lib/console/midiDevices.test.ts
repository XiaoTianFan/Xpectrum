import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, mergeChanges, planChanges, sessionPlan } from './graph';
import { archive, readArchive, validateSessionHeader, mixerTemplate } from './project';
import { Mixer } from './render';
import { newProject, newTrack, type Track, type Library, changeTrack, maxTime } from './model';
import { noteSummary, type MidiNote } from './instrument';
import {
  chordDefault,
  chordIntervals,
  chordVoices,
  chordReadout,
  replyStart,
  currentStep,
  melodyDefault,
  melodyNotes,
  patternEnd,
  performedInstrument,
  performedNotes,
  scales,
  sequenceNotes,
  shiftPerformance,
  starterSequence,
  stepTime,
  type Melody,
  type MidiDevices,
} from './midiDevices';
import { melodyNetwork, generateMelody, promptTokens } from './melody';
import { auditionProject } from './clipMatch';
import { changedSpan, spliceItems } from './arrayEdit';
import { captureDefaults, capturePlan } from './recordDefaults';
import { devices } from './devices';
import { readMidi, writeMidi } from './midiFile';

const ignore = () => {};
const signal = new AbortController().signal;
function note(pitch: number, start = 0, duration = 0.25): MidiNote {
  return { id: crypto.randomUUID(), pitch, start, duration, velocity: 85 };
}
function setup(devices?: MidiDevices) {
  const track = newTrack('instrument', 1, 'Strings');
  const project = newProject();
  const library: Library = new Map();
  project.tracks.unshift(track);
  track.instrument.notes = [note(60), note(67, 0.5)];
  track.midiDevices = devices;
  return { project, track, library };
}

test('browser inference matches the quantized PyTorch GRU on a held-out sequence', () => {
  const net = melodyNetwork();
  net([0, 0, 0, 0, 0, 4, 0, 0]);
  net([6, 5, 0, 0, 5, 4, 0, 0]);
  net([6, 5, 0, 0, 10, 4, 0, 0]);
  const actual = net([7, 6, 6, 0, 0, 4, 0, 0]);
  const reference = [
    -0.817482, -0.007678, -3.062551, -2.30097, -0.105252, 0.860974, 4.424, 3.827251, 3.570666, 4.171959, 3.039423,
    2.270337, 1.538724, 1.145301, -0.994253, -2.232345, -2.720024, -4.279767, -5.774673, -5.933801, -5.60862, -5.26913,
    -4.491282,
  ];
  assert.equal(actual.length, reference.length);
  for (let i = 0; i < actual.length; i++) assert.ok(Math.abs(actual[i] - reference[i]) < 0.00002, 'logit ' + i);
});

test('prompts use the last two measures, follow the top voice and represent ties and gaps', () => {
  const m: Melody = { ...melodyDefault, prompt: 'recorded' };
  assert.deepEqual(
    promptTokens([note(60, 0, 1), note(64, 0.25, 0.5), note(67, 1.75)], m, 120, 4),
    [9, 11, 1, 9, 0, 0, 0, 13],
  );
  const melody = [note(68), note(67, 8, 0.5), note(64, 9, 0.25), note(60, 10, 0.5)];
  const p = promptTokens(melody, m, 120, 4);
  assert.equal(p.length, 16);
  assert.equal(p[0], 13);
  assert.equal(p[8], 9);
  assert.notDeepEqual(generateMelody(m, 120, 4, melody), generateMelody({ ...m, prompt: 'fresh' }, 120, 4, melody));
  const sequence = generateMelody(m, 120, 4, melody);
  assert.deepEqual(sequence, generateMelody(m, 120, 4, melody));
  assert.notDeepEqual(sequence, generateMelody({ ...m, seed: m.seed + 1 }, 120, 4, melody));
});

test('seeded variation and density change rhythms while keeping every attack in scale', () => {
  const counts = [0, 0, 0, 0, 0];
  for (let seed = 1; seed <= 24; seed++) {
    for (let density = 0; density < 5; density++) {
      const m: Melody = {
        ...melodyDefault,
        density,
        seed,
        scale: 'dorian',
        root: 65,
        division: 1 + (seed % 4),
        tokens: new Array(32).fill(0),
        repeats: 1,
      };
      m.tokens = generateMelody(m, 110, 3);
      assert.ok(m.tokens[0] > 1);
      assert.ok(m.tokens.every((t, i) => t !== 1 || !!m.tokens[i - 1]));
      const notes = melodyNotes(m, { bpm: 110, beats: 3 });
      counts[density] += notes.length;
      assert.ok(notes.length > 0);
      for (const n of notes) {
        assert.ok(n.duration > 0);
        assert.ok((scales.dorian as readonly number[]).includes((n.pitch - 65 + 120) % 12));
      }
    }
  }
  for (let i = 1; i < 5; i++) assert.ok(counts[i] > counts[i - 1], JSON.stringify(counts));
});

test('swing, skips and forward, alternating, reversed and shuffled displays follow the actual sequencer clock', () => {
  for (const mode of ['forward', 'alternate', 'shuffle', 'reverse'] as const) {
    const s = { ...starterSequence('arp'), swing: 57, mode, start: 1, repeats: 4 };
    s.steps = s.steps.map((_, i) => [{ pitch: i + 45, length: 1, velocity: 100, chance: 100 }]);
    const notes = sequenceNotes(s, 90);
    assert.equal(notes.length, 64);
    assert.equal(currentStep(s, 0.99, 90, s.count), -1);
    for (const n of notes) {
      assert.equal(currentStep(s, n.start, 90, s.count), n.pitch - 45);
      assert.equal(currentStep(s, n.start + n.duration * 0.5, 90, s.count), n.pitch - 45);
    }
    const filtered = sequenceNotes({ ...s, muted: [0, 3] }, 90);
    assert.deepEqual(
      filtered,
      notes.filter((n) => ![45, 48].includes(n.pitch)),
    );
    assert.equal(currentStep(s, stepTime(s, 64, 90), 90, s.count), -1);
  }
  const s = { ...starterSequence('kit'), repeats: 32 };
  assert.deepEqual(sequenceNotes(s, 100), sequenceNotes({ ...s }, 100));
  assert.notDeepEqual(sequenceNotes(s, 100), sequenceNotes({ ...s, seed: 9 }, 100));
});

test('diatonic degrees, fixed voicings, inversions and MIDI boundaries are legal and deterministic', () => {
  const chord = { ...chordDefault, shape: 'diatonic7' as const };
  assert.deepEqual(
    chordVoices(62, 100, chord).map((v) => v.pitch),
    [62, 65, 69, 72],
  );
  assert.deepEqual(
    chordVoices(62, 100, { ...chord, inversion: 1 }).map((v) => v.pitch),
    [65, 69, 72, 74],
  );
  assert.deepEqual(chordVoices(62, 100, { ...chord, enabled: false }), [{ pitch: 62, velocity: 100 }]);
  for (const shape of Object.keys(chordIntervals) as (keyof typeof chordIntervals)[])
    for (const pitch of [0, 1, 59, 60, 113, 126, 127])
      for (let inversion = -3; inversion <= 3; inversion++)
        for (const spread of [0, 1, 2]) {
          const voices = chordVoices(pitch, 127, { ...chord, shape, inversion, spread, level: 125 });
          assert.equal(new Set(voices.map((n) => n.pitch)).size, chordIntervals[shape].length);
          assert.ok(voices.every((n) => n.pitch >= 0 && n.pitch <= 127 && n.velocity <= 127));
        }
});

function example() {
  const melody = { ...melodyDefault, tokens: generateMelody(melodyDefault, 120, 4) };
  return setup({ recorded: true, sequence: starterSequence('kit'), melody, chords: chordDefault });
}

test('recorded notes, sequencer and neural output feed chords in parallel and survive a sample-identical archive round trip', async () => {
  const { track, project, library } = example();
  const original = track.instrument.notes;
  const output = performedNotes(track, project);
  const num =
    sequenceNotes(track.midiDevices.sequence, 120).length + melodyNotes(track.midiDevices.melody, project).length + 2;
  assert.equal(output.length, num * 3);
  assert.ok(noteSummary(output).ordered);
  assert.equal(new Set(output.map((n) => n.id)).size, output.length);
  assert.equal(track.instrument.notes, original);
  assert.equal(performedNotes(track, project), output);
  const archiveFile = await archive(project, library, 'MIDI', signal, ignore);
  const restored = await readArchive(archiveFile, signal, ignore);
  assert.deepEqual(restored.project.tracks[0].midiDevices, track.midiDevices);
  assert.deepEqual(performedNotes(restored.project.tracks[0], restored.project), output);
  assert.equal(buildPlan(mixerTemplate(project), library, 48000).frames, 0);
  const plan = buildPlan(project, library, 48000);
  const render = (p: typeof plan) => {
    const mixer = new Mixer(p, new Map(), 4096);
    mixer.process(0, 4096);
    return mixer.master.left.slice(0, 4096);
  };
  const first = render(plan);
  assert.ok(first.some((n) => Math.abs(n) > 0.001));
  assert.deepEqual(render(buildPlan(restored.project, library, 48000)), first);
  assert.deepEqual(readMidi(writeMidi(output, 120, 4)).length, output.length);
});

test('plan deltas reflect live MIDI editing, tempo, releases and rests while preserving the no-op fast path', () => {
  const { track, project, library } = setup();
  assert.equal(performedInstrument(track, project), track.instrument);
  const a = sessionPlan(project, library, 48000);
  const sequence = { ...starterSequence('pulse'), repeats: 1, count: 64 };
  const d = { recorded: false, sequence };
  const next = changeTrack(project, track.id, { midiDevices: d });
  const b = sessionPlan(next, library, 48000);
  assert.equal(b.frames, 8 * 48000);
  assert.equal(b.channels.find((c) => c.id === track.id).instrument.notes.length, 8);
  assert.equal(patternEnd(d, 60), 16);
  assert.equal(sessionPlan({ ...next, bpm: 60 }, library, 48000).frames, 16 * 48000);
  const revision = planChanges(b, a);
  assert.deepEqual(mergeChanges(a, revision).channels[0].instrument.notes, b.channels[0].instrument.notes);
  assert.equal(performedNotes({ ...track, midiDevices: { recorded: false } }, project).length, 0);
});

test('moving a pattern clip shifts all MIDI inputs equally and clamps to project bounds', () => {
  const { track, project } = example();
  const before = performedNotes(track, project);
  const moved = { ...track, ...shiftPerformance(track, 2.5, project) };
  const after = performedNotes(moved, project);
  assert.equal(before.length, after.length);
  for (let i = 0; i < before.length; i++) assert.ok(Math.abs(after[i].start - before[i].start - 2.5) < 1e-8);
  const end = { ...track, ...shiftPerformance(track, maxTime, project) };
  assert.ok(noteSummary(performedNotes(end, project)).end <= maxTime + 1e-8);
  const atZero = { ...moved, ...shiftPerformance(moved, -20, project) };
  assert.equal(atZero.midiDevices.sequence.start, 0);
  assert.equal(track.instrument.notes[0].start, 0);
});

test('archive validation bounds the expansion of untrusted sequences and rejects MIDI routing on non-instruments', () => {
  const { track, project } = example();
  const verify = (t: Track) =>
    validateSessionHeader({ title: 'bounded', project: changeTrack(project, t.id, t), documents: [] });
  verify(track);
  const d = track.midiDevices;
  for (const bad of [
    { ...d, sequence: { ...d.sequence, division: 0 } },
    { ...d, sequence: { ...d.sequence, repeats: 10000 } },
    { ...d, sequence: { ...d.sequence, steps: [new Array(10).fill(d.sequence.steps[0][0])] } },
    { ...d, melody: { ...d.melody, tokens: [1, 0, 0, 0] } },
    { ...d, melody: { ...d.melody, temperature: 0 } },
    { ...d, melody: { ...d.melody, tokens: [2, 3, 4, 23] } },
    { ...d, chords: { ...d.chords, key: 12 } },
  ])
    assert.throws(() => verify({ ...track, midiDevices: bad }));
  assert.throws(() => verify({ ...project.tracks[1], midiDevices: d }));
});

test('one-touch recording always recomputes armed destinations, maps, origin, count-in and punch bounds', () => {
  const p = newProject();
  const left = newTrack('audio', 1),
    right = newTrack('audio', 2);
  left.armed = true;
  right.armed = true;
  right.input = '1';
  p.tracks.unshift(left, right);
  p.range = { start: 0.45, end: 1.25 };
  const options = { ...captureDefaults(), bars: 2, through: true, monitor: true, punch: true, replace: true, cue: 1 };
  const io = { ...devices(), inputMap: '0' };
  const take = capturePlan(p, true, 2, 'A', options, io);
  assert.deepEqual(
    take.targets.map((t) => t.map),
    ['0', '1'],
  );
  assert.equal(take.monitorMap, '1');
  assert.equal(take.origin, 0.45);
  assert.equal(take.length, 0.8);
  assert.ok(take.replace && take.through && take.timed && take.bars === 2);
  left.armed = false;
  p.range = null;
  const next = capturePlan(p, true, 2, 'B', options, io);
  assert.equal(next.targets[0].lane, right.id);
  assert.equal(next.length, 0);
  assert.equal(next.origin, 2);
  const editor = capturePlan(p, false, 2, 'C', options, io);
  assert.equal(editor.targets[0].lane, undefined);
  assert.ok(!editor.backing && !editor.replace && !editor.through);
  assert.equal(editor.origin, 0);
});

test('an isolated audio alignment audition suppresses MIDI generators', () => {
  const { project, library } = setup({ recorded: true, sequence: starterSequence('arp'), chords: chordDefault });
  const audition = auditionProject(project, new Set(), new Map());
  assert.equal(buildPlan(audition, library, 48000).frames, 0);
  assert.ok(buildPlan(project, library, 48000).frames > 48000);
});

test('chord edits preserve untouched note groups, expression, reverse edits and instrument isolation', () => {
  const chords = { ...chordDefault, shape: 'diatonic7' as const, inversion: 2, spread: 1 as const };
  const { track, project } = setup({ recorded: true, chords });
  const original = Array.from({ length: 512 }, (_, i) => note(48 + (i % 12), i * 0.125, 0.2));
  const take = (notes: MidiNote[]) => performedNotes({ ...track, instrument: { ...track.instrument, notes } }, project);
  const source = take(original);
  const edit = { ...original[30], pitch: 65, expression: [{ at: 0.5, bend: 0.3, modulation: 0 }] };
  const changed = spliceItems(original, 30, 31, [edit]);
  const after = take(changed);
  const { start, tail } = changedSpan(source, after);
  assert.equal(start, 30 * 4);
  assert.equal(tail, (original.length - 31) * 4);
  assert.equal(after[start - 1], source[start - 1]);
  assert.equal(after[start + 4], source[start + 4]);
  const pitches = chordVoices(edit.pitch, edit.velocity, chords);
  for (let k = 0; k < 4; k++) {
    assert.equal(after[start + k].expression, edit.expression);
    assert.equal(after[start + k].pitch, pitches[k].pitch);
    assert.equal(after[start + k].velocity, pitches[k].velocity);
  }
  assert.deepEqual(take(original), source);
  assert.equal(take([note(42)]).length, 4);
  assert.deepEqual(take(changed), after);
  const shorter = take(spliceItems(changed, 8, 10, []));
  assert.deepEqual(shorter, [...after.slice(0, 8 * 4), ...after.slice(10 * 4)]);
});

test('neural replies start after the whole prompt and chord readout preserves the played root through inversions', () => {
  const { track, project } = setup({
    recorded: true,
    chords: { ...chordDefault, inversion: 1 },
    melody: { ...melodyDefault, prompt: 'recorded', enabled: false },
  });
  assert.equal(replyStart(track, project), 2);
  const notes = performedNotes(track, project);
  assert.notEqual(notes[0].pitch, 60);
  const read = chordReadout(notes);
  assert.equal(read(0), 60);
  assert.equal(read(0.55), 67);
  assert.equal(read(20), undefined);
  const seq: Track = {
    ...track,
    midiDevices: {
      recorded: false,
      sequence: { ...starterSequence('arp'), start: 2.5, repeats: 4 },
      melody: { ...melodyDefault, prompt: 'sequence' },
    },
  };
  assert.equal(replyStart(seq, project), 10.5);
  assert.equal(replyStart(seq, { ...project, bpm: 60 }), 18.5);
});

test('edits amid a running sequencer and Sparks preserve every unedited voice and its timing', () => {
  const track = newTrack('instrument', 1);
  const tempo = { bpm: 120, beats: 4 };
  const raw: MidiNote[] = Array.from({ length: 180 }, (_, i) => ({
    id: 'n' + i,
    start: i / 8,
    duration: 0.2,
    pitch: 60,
    velocity: 90,
  }));
  track.instrument = { ...track.instrument, notes: raw };
  track.midiDevices = {
    recorded: true,
    sequence: { ...starterSequence('kit'), repeats: 8 },
    melody: { ...melodyDefault, tokens: [2, 1, 3, 4, 1, 0, 3, 5], repeats: 8 },
    chords: { ...chordDefault, shape: 'major7' },
  };
  const initial = performedInstrument(track, tempo);
  const pivot = 16;
  const next = spliceItems(raw, pivot, pivot + 1, [
    { ...raw[pivot], pitch: 67, expression: [{ at: 0.2, modulation: 25, bend: 0.4 }] },
  ]);
  const revised = { ...track, instrument: { ...track.instrument, notes: next } };
  const on = performedInstrument(revised, tempo);
  assert.equal(performedInstrument({ ...revised, name: 'changed' }, tempo), on);
  const { start, tail } = changedSpan(initial.notes, on.notes);
  assert.equal(on.notes.length - start - tail, 4);
  assert.equal(on.notes[start].id, raw[pivot].id);
  assert.equal(noteSummary(on.notes).expressions, 4);
  assert.deepEqual(on.notes, performedNotes(structuredClone(revised), tempo));
  assert.deepEqual(initial.notes, performedNotes(track, tempo));
  const shifted = spliceItems(next, pivot, pivot + 1, [{ ...next[pivot], start: 1.86 }]);
  const moved = { ...revised, instrument: { ...track.instrument, notes: shifted } };
  assert.deepEqual(performedNotes(moved, tempo), performedNotes(structuredClone(moved), tempo));
  assert.deepEqual(
    performedNotes(track, { ...tempo, bpm: 133 }),
    performedNotes(structuredClone(track), { ...tempo, bpm: 133 }),
  );
});
