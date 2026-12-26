import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from '../dsp/pcm';
import { Mixer } from './render';
import { Rack } from './inserts';
import {
  AudioEditBuffers,
  sessionPlan,
  transferChanges,
  buildPlan,
  planChanges,
  mergeChanges,
  type Plan,
} from './graph';
import { editedNotes } from './midiNotes';
import { newInstrument, noteSummary } from './instrument';
import {
  addTrack,
  changeTrack,
  newClip,
  newProject,
  newStrip,
  newTrack,
  type Library,
  type Point,
  type Project,
} from './model';

const rate = 48000;
function audio() {
  const pcm = new Float32Array(rate).fill(0.5);
  const t = newTrack('audio', 1);
  const project = addTrack(newProject(), t);
  project.clips.push(newClip(t.id, 1));
  const library: Library = new Map([
    [1, { id: 1, name: 'Source', version: 'v1', color: '#000000', buffer: PcmAudio.fromChannels([pcm], rate) }],
  ]);
  const bank = new Map([[1, [pcm]]]);
  const plan = (p: Project) => sessionPlan(p, library, rate);
  return { t, project, library, plan, bank };
}
function update(mixer: Mixer, next: Plan) {
  const delta = planChanges(next, mixer.plan);
  mixer.update(mergeChanges(mixer.plan, structuredClone(delta)));
}
test('Console previews reuse the clip schedule without disturbing live channels, including failed routing', () => {
  const { t, project, library, plan } = audio();
  const live = plan(project);
  const edited = changeTrack(project, t.id, { mix: { ...t.mix, curves: { pan: [{ time: 0, value: 25 }] } } });
  const peek = (p: Project) => sessionPlan(p, library, rate, 'preview');
  const preview = peek(edited);
  assert.equal(preview.channels[0].voices, live.channels[0].voices);
  assert.equal(preview.channels[1], live.channels[1]);
  assert.deepEqual(preview, buildPlan(edited, library, rate));
  assert.equal(plan(project), live);
  const invalid = changeTrack(edited, t.id, { output: 'missing' });
  assert.throws(() => peek(invalid), /invalid output/);
  assert.throws(() => plan(invalid), /invalid output/);
  assert.equal(plan(project), live);
  assert.deepEqual(plan(edited), preview);
});
test('live point edits bridge from the last audible trim, even across callbacks, interrupted edits and seeks', () => {
  for (const [lane, value, expected] of [
    ['gain', -90, 0],
    ['pan', 100, 0],
    ['mute', 1, 0],
    ['invert', 1, -0.5],
  ] as const) {
    const { t, project, plan, bank } = audio();
    const mixer = new Mixer(plan(project), bank, 128);
    const change = (points: Point[]) =>
      plan(changeTrack(project, t.id, { mix: { ...t.mix, curves: { ...t.mix.curves, [lane]: points } } }));
    mixer.process(0, 128);
    const target = change([{ time: 0, value }]);
    let prev = mixer.master.left[127];
    update(mixer, target);
    let start = 128;
    const play = (count: number) => {
      mixer.process(start, count);
      for (let i = 0; i < count; i++) {
        const next = mixer.master.left[i];
        assert.ok(
          Math.abs(next - prev) <= Math.abs(expected - 0.5) / 144 + 1e-9,
          lane + ' had a step at ' + (start + i),
        );
        prev = next;
      }
      start += count;
    };
    play(36);
    update(mixer, plan(project));
    play(29);
    update(mixer, target);
    play(128);
    play(16);
    assert.equal(prev, expected);
    update(mixer, plan(project));
    mixer.update(mixer.plan, true);
    mixer.process(100, 1);
    assert.equal(mixer.master.left[0], 0.5);
  }
});

test('a distant point edit preserves the playing ramp exactly and published curve slices stay immutable', () => {
  const { t, project, plan, bank } = audio();
  const gain = Array.from({ length: 5000 }, (_, i) => ({ time: i * 0.0006, value: i % 2 ? 6 : -24 }));
  t.mix.curves.gain = gain;
  const original = plan(project);
  const mixer = new Mixer(original, bank, 128),
    reference = new Mixer(original, bank, 128);
  for (const m of [mixer, reference]) m.process(0, 128);
  const next = gain.slice();
  next[4500] = { time: gain[4500].time, value: -4 };
  const active = plan(changeTrack(project, t.id, { mix: { ...t.mix, curves: { ...t.mix.curves, gain: next } } }));
  const delta = planChanges(active, original);
  assert.ok(JSON.stringify(delta).length < 500);
  update(mixer, active);
  assert.equal(original.channels[0].strip.curves.gain[4500].value, -24);
  for (const m of [mixer, reference]) m.process(128, 128);
  assert.deepEqual(mixer.master.left, reference.master.left);
  assert.deepEqual(mixer.master.right, reference.master.right);
});
test('sparse session plan is equivalent to recompilation across edits, changes of graph, solo, tails and undo', () => {
  const { t, project, plan, library } = audio();
  const aux = newTrack('aux', 1);
  let p = project;
  const history = [p];
  let received = structuredClone(plan(project));
  for (let i = 0; i < 72; i++) {
    const a = p.tracks[0];
    const fx = { ...a.mix.fx, echo: (i * 3) % 101, feedback: i % 80, delayMs: i + 1 };
    const curves = { ...a.mix.curves };
    if (i % 3 === 0) curves.gain = [{ time: 0, value: (i % 5) - 12 }];
    if (i % 7 === 0) curves.mute = curves.mute?.length ? [] : [{ time: 0.2, value: 0 }];
    if (i % 11 === 0) curves.solo = curves.solo?.length ? [] : [{ time: 0.8, value: 1 }];
    if (i === 3) p = addTrack(p, aux);
    if (i === 6) p = changeTrack(p, t.id, { sends: [{ to: aux.id, gain: -12, pre: true }] });
    if (i === 14) p = changeTrack(p, aux.id, { solo: true });
    if (i % 13 === 0) p = { ...p, range: { start: 0, end: 2 }, click: !p.click, loop: !p.loop };
    p = changeTrack(p, t.id, { mix: { ...a.mix, fx, curves }, mute: i % 9 < 4 });
    history.push(p);
    const current = plan(p);
    assert.deepEqual(current, buildPlan(p, library, rate));
    received = mergeChanges(received, structuredClone(planChanges(current, plan(history.at(-2)))));
    assert.deepEqual(received, current);
  }
  for (const item of history.reverse()) assert.deepEqual(plan(item), buildPlan(item, library, rate));
});

test('fractional echo retains the high end without changing integer taps, block boundaries or seek silence', () => {
  const delay = 120.5;
  const rack = new Rack(rate);
  const fx = { ...newStrip().fx, echo: 100, feedback: 0, delayMs: delay / 48 };
  const n = 4800;
  const render = (animated: boolean, block: number) => {
    const left = Float64Array.from({ length: n }, (_, i) => Math.sin((Math.PI * i) / 2)),
      right = new Float64Array(n);
    rack.configure(fx, true, animated ? { 'fx.delayMs': [{ time: 0, value: fx.delayMs }] } : undefined);
    for (let i = 0; i < left.length; i += block)
      rack.process(left.subarray(i), right.subarray(i), Math.min(block, n - i), false, i);
    assert.ok(right.every((x) => x === 0));
    return left;
  };
  const out = render(true, 128);
  assert.deepEqual(out, render(false, 77));
  const rms = Math.sqrt((out.slice(480).reduce((sum, x) => sum + x * x, 0) * 2) / (n - 480));
  assert.ok(Math.abs(20 * Math.log10(rms)) < 0.01, '12 kHz response ' + 20 * Math.log10(rms) + ' dB');
  rack.reset();
  const l = new Float64Array(128),
    r = new Float64Array(128);
  rack.process(l, r, 128, false, 0);
  assert.ok(l.every((x) => x === 0));
  rack.configure({ ...fx, delayMs: 2.5 }, true);
  l[0] = 1;
  rack.process(l, r, 128, false, 0);
  assert.equal(l[120], 1);
  assert.equal(
    l.reduce((v, x) => v + Math.abs(x), 0),
    1,
  );
});

test('future piano-roll edits retain the envelopes and oscillator phase of held voices, and are sent as a slice', () => {
  const synth = newTrack('instrument', 1);
  const take = newInstrument('init');
  take.notes = Array.from({ length: 1200 }, (_, i) => ({
    id: String(i),
    start: i * 0.09,
    duration: i ? 0.077 : 1,
    pitch: 50 + (i % 16),
    velocity: 99,
  }));
  synth.instrument = take;
  const project = addTrack(newProject(), synth),
    lib: Library = new Map();
  const original = sessionPlan(project, lib, rate);
  const reference = new Mixer(original, new Map(), 128);
  const mixer = new Mixer(structuredClone(original), new Map(), 128);
  const receiver = new AudioEditBuffers();
  let prior = original;
  for (let i = 0; i < 24; i++) {
    if (i === 7 || i === 11 || i === 14) {
      const all = prior.channels[0].instrument.notes;
      const point = all[100];
      const added = { ...point, velocity: 30 + i, expression: [{ at: 0, bend: 0.5, modulation: 80 }] };
      const notes = editedNotes(all, new Set([point.id]), [added]);
      assert.equal(noteSummary(notes).expressions, 1);
      const next = sessionPlan(changeTrack(project, synth.id, { instrument: { ...take, notes } }), lib, rate);
      const delta = planChanges(next, prior);
      assert.ok(JSON.stringify(delta).length < 520);
      mixer.update(mergeChanges(mixer.plan, structuredClone(delta), receiver));
      assert.deepEqual(mixer.plan, next);
      prior = next;
    }
    for (const m of [mixer, reference]) m.process(i * 128, 128);
    assert.deepEqual(mixer.master.left, reference.master.left);
    assert.deepEqual(mixer.master.right, reference.master.right);
  }
  const expected = new Mixer(prior, new Map(), 128);
  for (const m of [mixer, expected]) {
    m.update(m.plan, true);
    m.process(rate * 9, 128);
  }
  assert.deepEqual(mixer.master.left, expected.master.left);
  assert.equal(original.channels[0].instrument.notes[100].velocity, 99);
});

test('packed automation transfers survive whole-range drags, changed boundaries, sparse edits and undo', () => {
  const { t, project, plan, bank } = audio();
  const make = (gain: Point[]) =>
    plan(changeTrack(project, t.id, { mix: { ...t.mix, curves: { ...t.mix.curves, gain } } }));
  const origin = Array.from({ length: 1800 }, (_, i) => ({ time: i / 1800, value: -10 }));
  const first = make(origin);
  const pending = [first];
  const buffers = new AudioEditBuffers();
  const mixer = new Mixer(structuredClone(first), bank, 128);
  let prior = first;
  const commit = (current: Plan, packed: boolean) => {
    const revision = planChanges(current, prior);
    const transfers = transferChanges(revision);
    assert.equal(transfers.length, Number(packed));
    const delta = structuredClone(revision, { transfer: transfers });
    if (packed) assert.equal((transfers[0] as ArrayBuffer).byteLength, 0);
    const previous = mixer.plan;
    const applied = mergeChanges(previous, delta, buffers);
    assert.deepEqual(previous, prior);
    assert.deepEqual(applied, current);
    mixer.update(applied);
    prior = current;
  };
  let gain = origin;
  for (const [start, end] of [
    [0, 1800],
    [41, 1401],
    [41, 42],
    [41, 1401],
    [500, 795],
    [0, 1800],
  ]) {
    for (let j = 1; j <= 7; j++) {
      gain = gain.map((p, i) => (i >= start && i < end ? { time: p.time, value: p.value - 0.01 } : p));
      const current = make(gain);
      pending.push(current);
      commit(current, end - start >= 64);
      mixer.process(j * 128, 128);
      assert.ok(mixer.master.left.every(Number.isFinite));
    }
  }
  const changed = make(gain.slice(0, 200).concat(gain.slice(341)));
  commit(changed, false);
  commit(pending.pop(), true);
  commit(first, true);
  assert.equal(origin[400].value, -10);
  assert.deepEqual(mixer.plan, first);
});

test('live send levels and pre/post taps glide in both directions even across revisions and resets', () => {
  for (const lane of ['gain', 'pre', 'manual']) {
    const { project, t, plan, bank } = audio();
    const aux = newTrack('aux', 1);
    // With a closed fader the pre-fader send is the only audible path.
    const p = addTrack(project, aux);
    const scene = (on: boolean, automated = true) =>
      plan(
        changeTrack(p, t.id, {
          sends: [{ to: aux.id, gain: 0, pre: lane !== 'manual' || on }],
          mix: {
            ...t.mix,
            gain: -90,
            curves: {
              ...t.mix.curves,
              ...(automated && lane !== 'manual'
                ? { ['send.' + aux.id + '.' + lane]: [{ time: 0, value: lane === 'pre' ? Number(on) : on ? 0 : -90 }] }
                : {}),
            },
          },
        }),
      );
    const mixer = new Mixer(scene(true, false), bank, 128);
    mixer.process(0, 128);
    let last = mixer.master.left[127],
      pos = 128;
    assert.equal(last, 0.5);
    const play = (n: number) => {
      mixer.process(pos, n);
      for (let k = 0; k < n; k++) {
        const sample = mixer.master.left[k];
        assert.ok(Math.abs(sample - last) < 0.00348, lane + ' step ' + (sample - last));
        last = sample;
      }
      pos += n;
    };
    update(mixer, scene(false));
    play(67);
    play(93);
    assert.ok(Math.abs(last) < 1e-9);
    update(mixer, scene(true));
    play(29);
    update(mixer, scene(false));
    play(90);
    play(128);
    assert.ok(Math.abs(last) < 1e-9);
    update(mixer, scene(true, false));
    play(100);
    play(90);
    play(80);
    assert.ok(Math.abs(last - 0.5) < 1e-9);
    update(mixer, scene(false));
    play(1);
    mixer.update(mixer.plan, true);
    mixer.process(0, 128);
    assert.equal(mixer.master.left[0], 0);
  }
});

test('MIDI chord edits preserve onset pitch order, coincident frames and sustain across seek boundaries', () => {
  const track = newTrack('instrument', 1);
  track.instrument = newInstrument();
  const notes = Array.from({ length: 1200 }, (_, i) => ({
    id: String(i),
    start: Math.floor(i / 4) * 0.01 + (i % 4) * 1e-7,
    duration: 0.025,
    pitch: 65 - (i % 4) * 4,
    velocity: 70 + (i % 16),
  }));
  track.instrument.notes = notes;
  const p = addTrack(newProject(), track),
    lib: Library = new Map();
  let current = sessionPlan(p, lib, rate);
  const mixer = new Mixer(structuredClone(current), new Map(), 128);
  const buffers = new AudioEditBuffers();
  let all = notes;
  for (const i of [220, 223, 222, 221, 216, 222, 218, 217]) {
    const note = all[i];
    all = editedNotes(all, new Set([note.id]), [
      { ...note, duration: i % 2 ? 0.02 : 0.096, pitch: note.pitch + 5, velocity: 64 },
    ]);
    const next = sessionPlan(changeTrack(p, track.id, { instrument: { ...track.instrument, notes: all } }), lib, rate);
    mixer.update(mergeChanges(mixer.plan, structuredClone(planChanges(next, current)), buffers));
    current = next;
    const expected = new Mixer(next, new Map(), 128);
    for (const start of [0.535, 0.596]) {
      for (const m of [mixer, expected]) m.update(m.plan, true);
      for (let j = 0; j < 9; j++) {
        for (const m of [mixer, expected]) m.process(Math.round(start * rate) + 128 * j, 128);
        assert.deepEqual(mixer.master.left, expected.master.left);
        assert.deepEqual(mixer.master.right, expected.master.right);
      }
    }
  }
});

test('fractional echo preserves stereo timing and level through the circular wrap at 48 kHz', () => {
  // Start an impulse pair just before the ring wraps, so the delay window
  // must stitch together both ends of the buffer. Measure complex response
  // against the ideal delay across the band, including near the maximum.
  for (const delay of [72.5, 75.031, 119.391, 119.875, 1.5 * rate - 0.25]) {
    const rack = new Rack(rate);
    const lead = Math.floor(1.5 * rate + 16) - 4;
    const length = lead + Math.ceil(delay) + 48;
    const left = new Float64Array(length),
      right = new Float64Array(length);
    left[lead] = 1;
    right[lead + 3] = -0.75;
    rack.configure({ ...newStrip().fx, echo: 100, feedback: 0, delayMs: (delay * 1000) / rate }, true);
    for (let i = 0; i < length; i += 128)
      rack.process(left.subarray(i), right.subarray(i), Math.min(128, length - i), false, i);
    for (const hz of [0, 100, 1000, 6000, 12000, 16000, 18000, 20000]) {
      let a = 0,
        b = 0;
      for (let i = Math.floor(delay) - 20; i < delay + 20; i++) {
        const x = left[lead + i];
        assert.ok(Math.abs(right[lead + 3 + i] + 0.75 * x) < 1e-7);
        const w = ((i - delay) * 2 * Math.PI * hz) / rate;
        a += x * Math.cos(w);
        b += x * Math.sin(w);
      }
      const db = 20 * Math.log10(Math.hypot(a, b));
      assert.ok(Math.abs(db) < 0.012, hz + ' Hz at ' + delay + ' samples, error ' + db + ' dB');
      assert.ok(Math.abs(Math.atan2(b, a)) < 0.001, hz + ' Hz phase error');
    }
  }
});

test('continuous echo sweeps follow fractional time without moving stereo peaks at block or ring boundaries', () => {
  const rack = new Rack(rate);
  const length = 2 * rate;
  const from = 120.5,
    to = 217.375;
  rack.configure({ ...newStrip().fx, echo: 100, feedback: 0, delayMs: from / 48 }, true, {
    'fx.delayMs': [
      { time: 0, value: from / 48 },
      { time: 2, value: to / 48 },
    ],
  });
  // A swept tone's phase is the phase of the input at the moving read
  // time. Separate frequencies catch channel swaps and off-by-one taps.
  const omegaL = (2 * Math.PI * 12000) / rate,
    omegaR = (2 * Math.PI * 20000) / rate;
  const left = Float64Array.from({ length }, (_, i) => Math.cos(omegaL * i));
  const right = Float64Array.from({ length }, (_, i) => Math.sin(omegaR * i));
  for (let i = 0; i < length; i += 113)
    rack.process(left.subarray(i), right.subarray(i), Math.min(length - i, 113), false, i);
  let errL = 0,
    errR = 0;
  for (let i = 256; i < length; i++) {
    const at = i - (from + ((to - from) * i) / length);
    errL = Math.max(errL, Math.abs(left[i] - Math.cos(omegaL * at)));
    errR = Math.max(errR, Math.abs(right[i] - Math.sin(omegaR * at)));
  }
  assert.ok(errL < 0.0002, '12 kHz maximum amplitude error ' + errL);
  assert.ok(errR < 0.0013, '20 kHz maximum amplitude error ' + errR);
});
