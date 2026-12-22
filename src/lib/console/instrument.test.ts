import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newInstrument,
  instrumentEnd,
  instrumentPresets,
  instrumentAutomation,
  instrumentDiscreteAutomation,
  maxVoices,
  waveforms,
  type MidiNote,
  type InstrumentState,
  type InstrumentCurves,
} from './instrument';
import { instrumentSchema } from './instrumentSchema';
import { Synth } from './synth';
import { newProject, newTrack } from './model';
import { buildPlan } from './graph';
import { Mixer } from './render';
import { archive, readArchive } from './project';

const note = (pitch = 69, start = 0, duration = 0.3, velocity = 100): MidiNote => ({
  id: crypto.randomUUID(),
  start,
  pitch,
  duration,
  velocity,
});
const rate = 48000;
const energy = (samples: Float64Array) => samples.reduce((sum, x) => sum + x * x, 0);
const diff = (a: Float64Array, b: Float64Array) => a.reduce((max, x, i) => Math.max(max, Math.abs(x - b[i])), 0);
function render(state: InstrumentState, frames: number, block = 128, sr = rate, curves?: InstrumentCurves, start = 0) {
  const synth = new Synth(sr);
  synth.configure(state, curves);
  const left = new Float64Array(frames),
    right = new Float64Array(frames);
  for (let at = 0; at < frames; at += block) {
    const n = Math.min(frames - at, block);
    synth.render(left.subarray(at, at + n), right.subarray(at, at + n), start + at, n);
  }
  return { left, right };
}

test('all factory patches are valid, audible and distinct, including every mapped drum', () => {
  const signatures = new Set<string>();
  assert.ok(instrumentPresets.length >= 30);
  for (const preset of instrumentPresets) {
    const s = newInstrument(preset.id);
    s.notes = [note(s.patch.kit === 'off' ? 60 : 36)];
    instrumentSchema.parse(s);
    const { left, right } = render(s, rate * 0.55);
    const strength = energy(left) + energy(right);
    assert.ok(Number.isFinite(strength) && strength > 0.003, preset.id);
    signatures.add(strength.toFixed(8));
  }
  assert.equal(signatures.size, instrumentPresets.length);
  for (const kit of ['studio', 'circuit']) {
    const s = newInstrument(kit);
    for (let pitch = 35; pitch <= 81; pitch++) {
      s.notes = [note(pitch)];
      const { left, right } = render(s, 4096);
      const strength = energy(left) + energy(right);
      assert.ok(Number.isFinite(strength) && strength > 0.001, kit + ' ' + pitch);
    }
  }
});

test('sample-rate independent A4, velocity response, sample-accurate onset and tail', () => {
  const state = newInstrument('init');
  state.patch.filter = 'off';
  state.patch.sustain = 100;
  state.patch.sensitivity = 100;
  state.patch.release = 40;
  for (const sr of [22050, 44100, 48000, 96000]) {
    const initial = 537;
    state.notes = [note(69, initial / sr, 0.5, 127)];
    const length = initial + Math.round(0.54 * sr);
    const { left, right } = render(state, length + 100, 139, sr);
    assert.equal(energy(left.subarray(0, initial)), 0);
    assert.ok(left[initial + 1] > 0);
    assert.equal(energy(left.subarray(length)), 0);
    assert.equal(diff(left, right), 0);
    let cycles = 0;
    for (let i = initial; i < initial + sr * 0.5; i++) if (left[i] <= 0 && left[i + 1] > 0) cycles++;
    assert.ok(Math.abs(cycles - 220) <= 1);
    const quiet = { ...state, notes: [{ ...state.notes[0], velocity: 32 }] };
    assert.ok(energy(render(quiet, length, 139, sr).left) < 0.1 * energy(left));
  }
});

test('timeline and live key rendering share note positions, release and panic', () => {
  const state = newInstrument('grand');
  const id = 'live';
  const synth = new Synth(rate);
  synth.configure(state);
  const n = 4800;
  const l = new Float64Array(n * 2),
    r = new Float64Array(n * 2);
  synth.play({ type: 'on', id, pitch: 69, velocity: 100 });
  synth.render(l, r, 0, n);
  synth.play({ type: 'off', id, pitch: 69, velocity: 0 });
  synth.render(l.subarray(n), r.subarray(n), n, n);
  const scheduled = render({ ...state, notes: [note(69, 0, n / rate)] }, 2 * n);
  assert.ok(diff(l, scheduled.left) < 1e-4);
  assert.ok(diff(r, scheduled.right) < 1e-4);
  synth.play({ type: 'panic', id: '', pitch: 0, velocity: 0 });
  assert.equal(synth.render(new Float64Array(n), new Float64Array(n), 2 * n, n), false);
});

test('live MIDI wheel gestures are channel-local and reproduce the recorded pitch and vibrato', () => {
  const state = newInstrument('init');
  const key = note(69, 0, 0.5);
  const synth = new Synth(rate);
  synth.configure(state);
  const n = rate / 4;
  const x = new Float64Array(2 * n),
    y = new Float64Array(2 * n);
  const live = { id: key.id, pitch: key.pitch, velocity: key.velocity, channel: 2 };
  synth.play({ ...live, type: 'on' });
  synth.play({ ...live, type: 'control', channel: 7, bend: -2, modulation: 127 });
  synth.render(x, y, 0, n);
  synth.play({ ...live, type: 'control', bend: 2, modulation: 95 });
  synth.render(x.subarray(n), y.subarray(n), n, n);
  const dry = render({ ...state, notes: [key] }, 2 * n).left;
  assert.equal(diff(x.subarray(0, n), dry), 0);
  assert.ok(diff(x.subarray(n), dry.subarray(n)) > 0.02);
  key.expression = [{ at: 0.5, bend: 2, modulation: 95 }];
  const performance = render({ ...state, notes: [key] }, 2 * n, 65);
  assert.ok(diff(x, performance.left) < 1e-5);
});

test('a wheel already held at note-on uses the same scale live and in a saved performance', () => {
  const state = newInstrument('flute');
  const key = note(65, 0, 0.5);
  const synth = new Synth(rate);
  synth.configure(state);
  const wheel = { bend: 0.75, modulation: 112 };
  synth.play({ ...key, ...wheel, channel: 3, type: 'on' });
  const x = new Float64Array(rate / 3),
    y = x.slice();
  synth.render(x, y, 0, x.length);
  key.expression = [{ at: 0, ...wheel }];
  const printed = render({ ...state, notes: [key] }, x.length, 123);
  assert.ok(diff(x, printed.left) < 1e-8);
  assert.ok(diff(y, printed.right) < 1e-8);
});

test('multichannel output stays identical across callback sizes, sparse edits and discrete switches', () => {
  const state = newInstrument('grand');
  state.notes = Array.from({ length: 14 }, (_, i) => note(48 + i * 3, i * 0.003121, 0.12 + i * 0.00128));
  const curves = {
    'synth.cutoff': [
      { time: 0, value: 380 },
      { time: 0.34, value: 16500 },
    ],
    'synth.pitch': [
      { time: 0, value: 0 },
      { time: 0.08, value: -5 },
      { time: 0.35, value: 12 },
    ],
    'synth.a': [
      { time: 0, value: 5 },
      { time: 2123 / rate, value: 2 },
      { time: 0.301, value: 6 },
    ],
    'synth.b': [
      { time: 0, value: 0 },
      { time: 0.04, value: 4 },
    ],
    'synth.kit': [
      { time: 0, value: 0 },
      { time: 0.09, value: 1 },
      { time: 0.13, value: 0 },
    ],
    'synth.filter': [
      { time: 0, value: 3 },
      { time: 0.24, value: 1 },
    ],
    'synth.polyphony': [
      { time: 0, value: 32 },
      { time: 0.108, value: 4 },
      { time: 0.202, value: 12 },
    ],
  };
  const reference = render(state, 19000, 128, rate, curves);
  for (const block of [17, 2037, 4096]) {
    const output = render(state, 19000, block, rate, curves);
    assert.equal(diff(output.left, reference.left), 0);
    assert.equal(diff(output.right, reference.right), 0);
  }
  const s = newInstrument('init');
  s.notes = [note()];
  const constant = render(s, 5000);
  const switched = render(s, 5000, 205, rate, {
    'synth.a': [
      { time: 0, value: 0 },
      { time: 2123 / rate, value: waveforms.indexOf('square') },
    ],
  });
  assert.equal(diff(constant.left.subarray(0, 2123), switched.left), 0);
  assert.ok(diff(constant.left.subarray(2123), switched.left.subarray(2123)) > 0.03);
  assert.ok(Math.abs(switched.left[2123] - switched.left[2122]) < 1e-9);
});

test('extreme parameter sweeps and oversubscribed chord changes remain finite, with bounded tails', () => {
  const state = newInstrument('acid');
  state.patch.polyphony = maxVoices;
  state.notes = Array.from({ length: 92 }, (_, i) => note((i * 13) % 128, (i % 11) * 0.004, 0.06, 127));
  const curves: Record<string, { time: number; value: number }[]> = {};
  for (const p of [...instrumentAutomation, ...instrumentDiscreteAutomation]) {
    curves[p.id] = [
      { time: 0, value: p.min },
      { time: 0.05, value: p.max },
      { time: 0.101, value: p.min },
    ];
  }
  assert.ok(Math.abs(instrumentEnd(state, curves) - 8.1) < 0.001);
  const a = render(state, rate * 0.3, 128, rate, curves);
  assert.ok(a.left.every(Number.isFinite) && a.right.every(Number.isFinite));
  assert.equal(energy(a.left.subarray(rate * 0.15)), 0);
});

test('high saw notes omit harmonics above Nyquist instead of folding into the audible band', () => {
  const state = newInstrument('init');
  Object.assign(state.patch, { a: 'saw', filter: 'off', sustain: 100 });
  state.notes = [note(105, 0, 1, 127)]; // 3520 Hz
  const { left } = render(state, rate);
  const first = rate / 2;
  function bin(hz: number) {
    let x = 0,
      y = 0;
    for (let i = first; i < rate; i++) {
      const phase = (2 * Math.PI * hz * i) / rate;
      x += left[i] * Math.cos(phase);
      y += left[i] * Math.sin(phase);
    }
    return Math.hypot(x, y);
  }
  const fundamental = bin(3520);
  assert.ok(fundamental > 100);
  assert.ok(bin(7040) > fundamental * 0.1);
  for (const n of [7, 8, 9, 10, 11, 12, 13]) assert.ok(bin(rate - 3520 * n) < fundamental * 1e-5);
});

test('seeking into a sustained note recovers the correct oscillator phase and clears live voices', () => {
  const s = newInstrument('init');
  s.patch.filter = 'off';
  s.notes = [note(69, 0, 2)];
  const full = render(s, rate * 2);
  const at = 43591;
  const excerpt = render(s, 1600, 128, rate, undefined, at);
  assert.ok(diff(excerpt.left, full.left.subarray(at, at + 1600)) < 1e-7);
  const synth = new Synth(rate);
  synth.configure(s);
  synth.play({ type: 'on', id: '1', pitch: 45, velocity: 90 });
  synth.seek();
  const out = new Float64Array(1600);
  synth.render(out, new Float64Array(1600), at, 1600);
  assert.equal(diff(out, excerpt.left), 0);
});

test('instrument audio passes through the same routed mixer and offline render as other sources', () => {
  const project = newProject(),
    track = newTrack('instrument', 1),
    bus = newTrack('bus', 2);
  const engine = track.instrument;
  engine.notes = [note(48), note(55), note(60)];
  project.tracks.unshift(track, bus);
  track.output = bus.id;
  bus.mix.gain = 20 * Math.log10(0.5);
  const plan = buildPlan(project, new Map(), rate);
  const mix = new Mixer(plan, new Map());
  const dry = render(engine, 2048).left;
  mix.process(0, dry.length);
  assert.ok(
    diff(
      mix.master.left,
      dry.map((x) => x * 0.5),
    ) < 1e-7,
  );
  assert.ok(plan.frames >= Math.round(rate * instrumentEnd(engine)));
  bus.mute = true;
  const muted = new Mixer(buildPlan(project, new Map(), rate), new Map());
  muted.process(0, dry.length);
  assert.equal(energy(muted.master.left), 0);
});

test('sessions restore patch, notes and parameter lanes while mixer templates retain only the patch', async () => {
  const project = newProject(),
    track = newTrack('instrument', 1);
  track.instrument = newInstrument('nylon');
  track.instrument.notes = [note(59), note(62), note(72)];
  track.instrument.patch.cutoff = 1371;
  track.mix.curves['synth.cutoff'] = [
    { time: 0, value: 1220 },
    { time: 0.5, value: 8911 },
  ];
  track.mix.curves['synth.a'] = [{ time: 0.2, value: 1 }];
  project.tracks.unshift(track);
  const signal = new AbortController().signal;
  const save = (template = false) => archive(project, new Map(), 'Keys', signal, () => {}, template);
  const load = async (template = false) =>
    (await readArchive(await save(template), signal, () => {})).project.tracks[0];
  const loaded = await load();
  assert.deepEqual(loaded.instrument, track.instrument);
  assert.deepEqual(loaded.mix.curves, track.mix.curves);
  assert.deepEqual((await load(true)).instrument, { patch: track.instrument.patch, notes: [] });
  track.instrument.notes.push(track.instrument.notes[0]);
  await assert.rejects(save());
  track.instrument.notes.pop();
  track.mix.curves['synth.a'] = [{ time: 0, value: 0.2 }];
  await assert.rejects(save());
});
