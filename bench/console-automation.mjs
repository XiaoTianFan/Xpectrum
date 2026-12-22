// Measure one local edit through the same immutable model, revision,
// structured clone and running mixer as playback. Wall time excludes
// pointer dispatch and painting. XPECTRUM_BASE selects another checkout.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
const load = (name) => import(pathToFileURL(resolve(process.env.XPECTRUM_BASE || '.', 'src/lib', name + '.ts')));
const { sessionPlan, planChanges, mergeChanges, AudioEditBuffers } = await load('console/graph');
const { newProject, newTrack, newClip, changeTrack } = await load('console/model');
const { editCurve, visibleCurve } = await load('console/curveEdit');
const { PcmAudio } = await load('dsp/pcm');
const { Mixer } = await load('console/render');
const rate = 48000;
const median = (arr) => arr.slice().sort((a, b) => a - b)[Math.floor(arr.length / 2)];
const fmt = (arr) => median(arr).toFixed(4);
function run(count, key) {
  const project = newProject(),
    track = newTrack('audio', 1);
  const pcm = Float32Array.from({ length: rate }, (_, i) => 0.15 * Math.sin((2 * Math.PI * 528 * i) / rate));
  project.tracks.unshift(track);
  project.clips.push(newClip(track.id, 0, 0));
  const library = new Map([[0, { id: 0, buffer: PcmAudio.fromChannels([pcm], rate) }]]);
  track.mix.curves[key] = Array.from({ length: count }, (_, i) => ({ time: i * 0.01, value: 3 * Math.sin(i / 8) }));
  let plan = sessionPlan(project, library, rate),
    model = project;
  const receiver = AudioEditBuffers && new AudioEditBuffers();
  const mixer = new Mixer(structuredClone(plan), new Map([[0, [pcm]]]), 128);
  const ms = [],
    compose = [],
    clone = [],
    index = Math.floor(count * 0.55);
  let bytes = 0,
    msg;
  for (let i = 0; i < 50; i++) {
    const t = model.tracks[0],
      curve = t.mix.curves[key];
    const before = performance.now();
    const points = editCurve(
      curve,
      [],
      'point',
      index,
      curve[index],
      { time: curve[index].time, value: (i % 9) - 4 },
      0.005,
    );
    const after = performance.now();
    model = changeTrack(model, t.id, { mix: { ...t.mix, curves: { ...t.mix.curves, [key]: points } } });
    const next = sessionPlan(model, library, rate);
    const delta = planChanges(next, plan);
    const sent = performance.now();
    msg = structuredClone(delta);
    const received = performance.now();
    mixer.update(mergeChanges(mixer.plan, msg, receiver));
    mixer.process(i * 128, 128);
    const end = performance.now();
    assert.equal(mixer.plan.channels[0].strip.curves[key][index].value, (i % 9) - 4);
    if (i >= 10) {
      ms.push(end - before);
      compose.push(after - before);
      clone.push(received - sent);
    }
    plan = next;
  }
  bytes = Buffer.byteLength(JSON.stringify(msg));
  assert.deepEqual(mixer.plan, plan);
  const data = model.tracks[0].mix.curves[key];
  const zoom = [];
  for (let i = 0; i < 80; i++) {
    const s = performance.now();
    const p = visibleCurve(data, 0.02 * i, count * 0.01, 1200 / (count * 0.01));
    if (i >= 10) zoom.push(performance.now() - s);
    assert(p.plot.length > 0);
  }
  console.log(
    key,
    count,
    'points · median ms · edit',
    fmt(compose),
    'clone',
    fmt(clone),
    'total',
    fmt(ms),
    'plot',
    fmt(zoom),
    'revision JSON bytes',
    bytes,
  );
}
for (const count of [128, 10000, 50000]) run(count, 'gain');
run(50000, 'fx.mid');

const { newInstrument } = await load('console/instrument');
const { editedNotes } = await load('console/midiNotes');
function notes(count, chord = false) {
  let project = newProject();
  const t = newTrack('instrument', 1);
  t.instrument = newInstrument();
  t.instrument.notes = Array.from({ length: count }, (_, i) => ({
    id: 'note-' + i,
    start: chord ? Math.floor(i / 4) * 0.04 : i * 0.01,
    duration: 0.04,
    pitch: chord ? 72 - (i % 4) * 3 : 60 + (i % 12),
    velocity: 92,
  }));
  project.tracks.unshift(t);
  const lib = new Map();
  let plan = sessionPlan(project, lib, rate);
  const receiver = AudioEditBuffers && new AudioEditBuffers();
  const mixer = new Mixer(structuredClone(plan), new Map(), 128);
  const times = [],
    clone = [],
    compose = [];
  let msg;
  const index = Math.floor(count * 0.6);
  for (let i = 0; i < 40; i++) {
    const track = project.tracks[0],
      list = track.instrument.notes,
      orig = list[index];
    const start = performance.now();
    const nextNotes = editedNotes(list, new Set([orig.id]), [{ ...orig, velocity: 32 + i }]);
    const moved = performance.now();
    project = changeTrack(project, t.id, { instrument: { ...track.instrument, notes: nextNotes } });
    const next = sessionPlan(project, lib, rate);
    const delta = planChanges(next, plan);
    const sent = performance.now();
    msg = structuredClone(delta);
    const received = performance.now();
    mixer.update(mergeChanges(mixer.plan, msg, receiver));
    mixer.process(i * 128, 128);
    const end = performance.now();
    if (i >= 10) {
      times.push(end - start);
      clone.push(received - sent);
      compose.push(moved - start);
    }
    assert.equal(mixer.plan.channels[0].instrument.notes[index + (chord ? 3 : 0)].velocity, 32 + i);
    plan = next;
  }
  assert.deepEqual(mixer.plan, plan);
  console.log(
    chord ? 'Chords' : 'MIDI',
    count,
    'notes · median ms · edit',
    fmt(compose),
    'clone',
    fmt(clone),
    'total',
    fmt(times),
    'revision JSON bytes',
    Buffer.byteLength(JSON.stringify(msg)),
  );
}
for (const count of [10000, 50000]) notes(count);
notes(50000, true);
