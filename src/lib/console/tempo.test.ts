import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from '../dsp/pcm';
import { mapTime } from '../processors/warp';
import { beatAt, bpmAt, afterBeats, timeAt, validTempo, type TempoPoint } from './tempo';
import { followAudio, followPlacements, setTempo, showTempo } from './tempoEdit';
import { archive, readArchive, validateSessionHeader } from './project';
import { applyClipWarp, mapping, newWarp, movePin, setDurationPercent } from './timing';
import { newTrack, newProject, newClip, snapped, splitClip, clipLength, type Library } from './model';
import { sessionPlan, buildPlan } from './graph';
import { ConsoleProcessor } from './processor';
import { starterSequence, performedNotes, patternEnd, melodyDefault, currentStep, stepTime } from './midiDevices';
import { writeMidi, readMidi } from './midiFile';

const clock: TempoPoint[] = [
  { time: 0, bpm: 60, shape: 'ramp' },
  { time: 4, bpm: 180, shape: 'step' },
  { time: 6, bpm: 90, shape: 'ramp' },
  { time: 8, bpm: 60, shape: 'step' },
];
function near(x: number, y: number, e = 1e-8) {
  assert.ok(Math.abs(x - y) < e, x + ' vs ' + y);
}
function music() {
  const p = newProject();
  const t = newTrack('instrument', 1);
  p.tracks.unshift(t);
  t.instrument.notes = [
    {
      id: crypto.randomUUID(),
      pitch: 60,
      velocity: 110,
      start: 0.5,
      duration: 4,
      expression: [{ at: 0.5, bend: 1, modulation: 45 }],
    },
  ];
  return { p, t };
}

test('tempo is integrated in seconds, continuous in beats, invertible and safe beyond the last knot', () => {
  assert.equal(beatAt(clock, 4), 8);
  assert.equal(beatAt(clock, 6), 14);
  assert.equal(bpmAt(clock, 2), 120);
  assert.equal(bpmAt(clock, 6), 90);
  assert.equal(bpmAt(clock, 6 - 1e-6), 180);
  for (let i = -300; i <= 12000; i++) near(timeAt(clock, beatAt(clock, i / 999)), i / 999);
  const shallow = [
    { ...clock[0], bpm: 128 },
    { ...clock[1], bpm: 128.0000001 },
  ];
  near(timeAt(shallow, beatAt(shallow, 0.01)), 0.01);
  near(timeAt(clock, beatAt(clock, 86400)), 86400);
  assert.equal(validTempo([clock[1]], 86400), false);
  assert.equal(validTempo([clock[0], clock[0]], 86400), false);
  near(snapped(1.94, { tempo: clock, bpm: 60, snap: 4 }), 2);
});

test('tempo edits preserve beats of recorded MIDI, expression, generators and automation', () => {
  const { p, t } = music(),
    lib: Library = new Map();
  t.mix.curves.gain = [{ time: 2.5, value: -12 }];
  t.midiDevices = {
    recorded: true,
    sequence: { ...starterSequence('arp'), enabled: true, start: 1, repeats: 2, swing: 30 },
    melody: { ...melodyDefault, enabled: true, start: 3, tokens: [9, 1, 10, 1], repeats: 1 },
  };
  const before = performedNotes(t, p);
  const first = sessionPlan(p, lib, 48000);
  const q = setTempo(p, lib, clock),
    changed = q.tracks[0],
    after = performedNotes(changed, q);
  assert.equal(after.length, before.length);
  assert.ok(after.length > 6);
  for (const n of before) {
    const actual = after.find((x) => x.id === n.id);
    near(beatAt(clock, actual.start), 2 * n.start);
    if (n.id === t.instrument.notes[0].id) {
      near(beatAt(clock, actual.start + actual.duration), 2 * (n.start + n.duration));
      near(beatAt(clock, actual.start + actual.expression[0].at * actual.duration), 5);
    }
  }
  near(beatAt(clock, changed.mix.curves.gain[0].time), 5);
  const seq = changed.midiDevices.sequence;
  for (let i = 0; i < seq.count; i++)
    assert.equal(currentStep(seq, stepTime(seq, i, clock) + 1e-6, clock, seq.count), i);
  near(beatAt(clock, patternEnd(changed.midiDevices, clock)), patternEnd(t.midiDevices, 120) * 2);
  assert.notEqual(first, sessionPlan(q, lib, 48000));
  assert.equal(sessionPlan(q, lib, 48000).tempo, clock);
  const hidden = showTempo(q, false);
  assert.equal(hidden.tempo, clock);
  assert.equal(hidden.tempoHidden, true);
  assert.equal(performedNotes(changed, hidden), after);
  const flat = setTempo(q, lib, 120).tracks[0];
  near(flat.instrument.notes[0].duration, 4);
  near(flat.instrument.notes[0].expression[0].at, 0.5);
  near(flat.midiDevices.sequence.start, 1);
});

test('a MIDI file preserves the variable clock and the sound of a performance', () => {
  const notes = Array.from({ length: 70 }, (_, i) => ({
    id: crypto.randomUUID(),
    pitch: 60 + (i % 7),
    velocity: 90,
    start: timeAt(clock, i * 0.35),
    duration: 0.034,
  }));
  const bytes = writeMidi(notes, clock, 4);
  const out = readMidi(bytes);
  assert.equal(notes.length, out.length);
  const imported = readMidi(bytes, 1, clock);
  for (let i = 0; i < notes.length; i++) {
    near(out[i].start, notes[i].start, 0.00095);
    near(out[i].duration, notes[i].duration, 0.0012);
    near(imported[i].start, afterBeats(clock, 1, i * 0.35), 0.00001);
  }
});

test('the worklet click starts at the actual integrated beat frames across steps and ramps', () => {
  const p = newProject();
  p.bpm = 60;
  p.tempo = clock;
  p.click = true;
  const plan = buildPlan(p, new Map(), 48000);
  plan.frames = plan.end = 10 * plan.rate;
  const processor = new ConsoleProcessor(plan.rate, () => {});
  processor.command({ type: 'load', bank: new Map(), plan });
  processor.command({ type: 'play', frame: 0 });
  const all = new Float32Array(plan.frames);
  const scratch = new Float32Array(128);
  for (let i = 0; i < plan.frames; i += 128) processor.process([], [all.subarray(i, i + 128), scratch]);
  for (let beat = 0; beat < 18; beat++) {
    const frame = Math.round(timeAt(clock, beat) * plan.rate);
    assert.equal(all[frame], 0);
    assert.ok(all[frame + 1] > 0.01);
  }
  assert.equal(all[48001], 0);
});

function audio() {
  const p = newProject();
  const t = newTrack('audio', 1, 'Source', undefined, 0);
  const fixed = newTrack('audio', 2);
  const buffer = PcmAudio.fromChannels([new Float32Array(80000)], 8000);
  const lib: Library = new Map([
    [0, { id: 0, name: 'Clicks.wav', color: t.color, version: crypto.randomUUID(), buffer }],
  ]);
  p.tracks.unshift(t, fixed);
  p.clips = [{ ...newClip(t.id, 0, 0.5), offset: 1, length: 8 }, newClip(fixed.id, 0, 2)];
  return { p, t, lib };
}
test('audio opt-in conforms once from original PCM, follows edits, and survives the native project format', async () => {
  const { p, t, lib } = audio();
  const armed = followAudio(p, lib, t.id, { mode: 'music', bpm: 120 });
  assert.equal(armed.clips[0].warp, undefined);
  const q = setTempo(armed, lib, clock),
    c = q.clips[0];
  assert.equal(q.clips[1], p.clips[1]);
  near(beatAt(clock, c.start), 1);
  near(beatAt(clock, c.start + clipLength(c, lib)), 17, 0.0003);
  assert.equal(c.warp.sourceStart, 1);
  const map = mapping(c.warp, 8000);
  for (let i = 0; i <= 800; i++) near(c.start + mapTime(map, i / 100), timeAt(clock, 1 + (2 * i) / 100), 0.0003);
  assert.ok(c.warp.preserve);
  for (const mode of ['tape', 'rhythm', 'music'] as const) {
    const another = followAudio(q, lib, t.id, { mode, bpm: 120 });
    const next = another.clips[0];
    assert.equal(next.warp.preserve, mode !== 'tape');
    assert.equal(next.warp.algorithm, mode === 'rhythm' ? 'rhythm' : 'music');
    assert.deepEqual(next.warp.pins, c.warp.pins);
  }
  const signal = new AbortController().signal;
  const file = await archive(q, lib, 'Tempo', signal, () => {});
  const { project: read } = await readArchive(file, signal, () => {});
  assert.deepEqual(read.tempo, clock);
  assert.equal(read.tracks[0].followTempo.mode, 'music');
  assert.equal(read.clips[0].tempoBase.offset, 1);
  assert.throws(() => validateSessionHeader({ title: 'Tempo', project: { ...q, tempo: [clock[2]] }, documents: [] }));
  const restored = setTempo(q, lib, 120).clips[0];
  near(restored.start, 0.5);
  near(restored.offset, 1);
  assert.equal(restored.warp, undefined);
  near(clipLength(restored, lib), 8);
  const cut = splitClip(q, lib, c.id, 2);
  const fragments = followAudio(cut, lib, t.id).clips.filter((x) => x.track === t.id);
  assert.equal(fragments.length, 2);
  near(fragments[0].offset, 1);
  near(clipLength(fragments[0], lib), 1, 0.0005);
  near(fragments[1].offset, 2, 0.0005);
  const moved = followPlacements(q, { ...q, clips: [{ ...c, start: 9 }] }, lib);
  near(clipLength(moved.clips[0], lib), 16, 0.0001);
});
test('tempo follow preserves existing manual stretch pins and rejects impossible DSP ratios', () => {
  const { p, t, lib } = audio();
  const prior = newWarp(0, 10);
  prior.pins.splice(1, 0, { x: 0.5, y: 0.56 });
  p.clips[0].warp = prior;
  const q = followAudio(setTempo(p, lib, clock), lib, t.id, { mode: 'music', bpm: 120 });
  const result = followAudio(q, lib, t.id);
  assert.equal(result.clips[0].warp, prior);
  near(result.clips[0].offset, 1);
  assert.throws(() => followAudio(setTempo(p, lib, 20), lib, t.id, { mode: 'music', bpm: 350 }), /8×/);
});

test('a pin edited on a following lane keeps its beat through tempo changes and a reset removes only manual timing', () => {
  const { p, t, lib } = audio();
  const q = setTempo(followAudio(p, lib, t.id, { mode: 'rhythm', bpm: 120 }), lib, 60);
  const clip = q.clips[0];
  near(clipLength(clip, lib), 16);
  const edit = movePin(
    {
      ...clip.warp,
      pins: [
        { x: 0, y: 0 },
        { x: 0.5, y: 0.5 },
        { x: 1, y: 1 },
      ],
    },
    1,
    6,
  );
  const moved = applyClipWarp(clip, edit, lib);
  const result = followPlacements(q, { ...q, clips: [moved] }, lib);
  near(clipLength(result.clips[0], lib), 16);
  const next = setTempo(result, lib, 120).clips[0];
  near(clipLength(next, lib), 8);
  near(mapTime(mapping(next.warp, 8000), 4), 3);
  const reset = applyClipWarp(result.clips[0], edit, lib, true);
  const restored = followPlacements(result, { ...result, clips: [reset] }, lib);
  near(clipLength(restored.clips[0], lib), 16);
  near(mapTime(mapping(restored.clips[0].warp, 8000), 4), 8);
  const fixed = followAudio(restored, lib, t.id);
  near(clipLength(fixed.clips[0], lib), 8);
  near(fixed.clips[0].offset, 1);
  assert.equal(fixed.clips[0].warp, undefined);
});

test('hand stretching through a ramp round-trips without accumulating the tempo transformation', async () => {
  const { p, t, lib } = audio();
  const q = setTempo(followAudio(p, lib, t.id, { mode: 'music', bpm: 120 }), lib, clock);
  const clip = q.clips[0];
  const edit = setDurationPercent(clip.warp, clip.warp.percent * 1.05);
  const changed = applyClipWarp(clip, edit, lib);
  const result = followPlacements(q, { ...q, clips: [changed] }, lib);
  const back = setTempo(setTempo(result, lib, 90), lib, clock);
  const beforeMap = mapping(edit, 8000),
    afterMap = mapping(back.clips[0].warp, 8000);
  for (let x = 0; x <= 8; x += 0.01) near(mapTime(afterMap, x), mapTime(beforeMap, x), 0.00065);
  const signal = new AbortController().signal;
  const file = await archive(back, lib, 'Warp', signal, () => {});
  const { project } = await readArchive(file, signal, () => {});
  assert.deepEqual(project.clips[0].tempoBase.warp.pins, back.clips[0].tempoBase.warp.pins);
});

test('local tempo edits keep prepared waveforms outside the affected interval and invalidate a ramp from its start', () => {
  const { p, t, lib } = audio();
  const step = (time: number, bpm: number): TempoPoint => ({ time, bpm, shape: 'step' });
  const pulse = [step(0, 90), step(20, 100), step(30, 120)];
  p.bpm = 90;
  p.tempo = pulse;
  p.clips = [
    { ...p.clips[0], length: 3 },
    { ...newClip(t.id, 0, 41), length: 5 },
    { ...newClip(t.id, 0, 33), length: 5 },
  ];
  const a = followAudio(p, lib, t.id, { bpm: 132, mode: 'rhythm' });
  const b = setTempo(a, lib, [pulse[0], step(20, 110), pulse[2]]);
  assert.equal(b.clips[0], a.clips[0]);
  assert.notEqual(b.clips[1].start, a.clips[1].start);
  assert.equal(b.clips[1].warp, a.clips[1].warp);
  near(b.clips[1].tempoBase.origin, b.clips[1].start);
  const c = setTempo(b, lib, [{ ...pulse[0], shape: 'ramp' }, step(20, 110), pulse[2]]);
  assert.notEqual(c.clips[0].warp, a.clips[0].warp);
  near(beatAt(c.tempo, c.clips[0].start), beatAt(a.tempo, a.clips[0].start));
  const d = setTempo(c, lib, [{ ...pulse[0], shape: 'ramp' }, step(20, 115), pulse[2]]);
  assert.notEqual(d.clips[0].warp, c.clips[0].warp);
  assert.equal(d.clips[1].warp, c.clips[1].warp);
  // The earlier recording really does cross the step after moving.
  assert.ok(d.clips[2].start < 30);
  assert.notEqual(d.clips[2].warp, c.clips[2].warp);
});
