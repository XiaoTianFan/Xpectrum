import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newProject, newTrack, changeTrack } from './model';
import { newInstrument } from './instrument';
import { buildPlan, planChanges } from './graph';
import { samplerPreset } from './sampler';
import { makeSample } from './sampleData';
import { Mixer } from './render';
import { ConsoleProcessor } from './processor';
import { cycleSize, maxCycleFrames } from './instrumentLoop';

const rate = 48000,
  length = 10333;
function song(sampler = false) {
  const p = newProject(),
    track = newTrack('instrument', 1);
  p.range = { start: 0, end: length / rate };
  p.loop = true;
  track.instrument = newInstrument('grand');
  if (sampler) {
    const sample = makeSample('pulse', rate, [
      Float32Array.from({ length: 20000 }, (_, i) => 0.31 * Math.sin(i * 0.012)),
    ]);
    Object.assign(track.instrument, { sample, sampler: samplerPreset('clean', sample) });
  }
  track.instrument.notes = [60, 67, 72].map((pitch, i) => ({
    id: 'n' + i,
    pitch,
    velocity: 84,
    start: 0,
    duration: 0.4,
  }));
  track.mix.curves[sampler ? 'sampler.tune' : 'synth.cutoff'] = sampler
    ? [
        { value: 2, time: 0 },
        { value: 0, time: 0.17 },
      ]
    : [
        { value: 100, time: 0 },
        { value: 1200, time: 0.17 },
      ];
  p.tracks.unshift(track);
  return { p, track };
}
function through(mix: Mixer, first: number, count: number, step = 128) {
  const out = new Float64Array(count * 2);
  for (let i = 0; i < count; i += step) {
    const n = Math.min(step, count - i);
    mix.process(first + i, n);
    out.set(mix.master.left.subarray(0, n), i);
    out.set(mix.master.right.subarray(0, n), count + i);
  }
  return out;
}

function identical(a: ArrayLike<number>, b: ArrayLike<number>) {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) assert.fail('at ' + i + ' heard ' + a[i] + ' expected ' + b[i]);
}

for (const sample of [false, true])
  test('complete dry loops preserve ' + (sample ? 'sample' : 'synth') + ' timing, mixer tails and live faders', () => {
    const { p, track } = song(sample);
    Object.assign(track.mix.fx, { echo: 23, delayMs: 64, feedback: 32, mid: 4, ratio: 3, threshold: -25 });
    const plan = buildPlan(p, new Map(), rate);
    const raw = new Mixer(plan, new Map()),
      cached = new Mixer(plan, new Map());
    cached.loops(true);
    let calls = 0;
    const synth = cached.channels[0].synth;
    const original = synth.render.bind(synth);
    synth.render = (l, r, t, n) => {
      calls++;
      return original(l, r, t, n);
    };
    identical(through(cached, 0, length), through(raw, 0, length));
    const initial = calls;
    assert.ok(initial > 0);
    for (const step of [128, 137, 251, 64]) {
      identical(through(cached, 0, length, step), through(raw, 0, length, step));
      assert.equal(calls, initial);
    }
    const quieter = changeTrack(p, track.id, { mix: { ...track.mix, gain: -13 } });
    const moved = buildPlan(quieter, new Map(), rate);
    raw.update(moved);
    cached.update(moved);
    cached.loops(true);
    identical(through(cached, 0, length), through(raw, 0, length));
    assert.equal(calls, initial);
    const notes = track.instrument.notes.map((n) => ({ ...n, pitch: n.pitch + 7 }));
    const edit = changeTrack(p, track.id, { instrument: { ...track.instrument, notes } });
    const changed = buildPlan(edit, new Map(), rate);
    raw.update(changed);
    cached.update(changed);
    cached.loops(true);
    identical(through(cached, 0, length), through(raw, 0, length));
    assert.ok(calls > initial);
  });

test('a live key, a patch change and a recording interrupt replay without leaving old notes in the cache', () => {
  const { p, track } = song();
  const plan = buildPlan(p, new Map(), rate);
  const processor = new ConsoleProcessor(rate, () => {});
  processor.command({ type: 'load', plan, bank: new Map() });
  processor.command({ type: 'play', frame: 0 });
  function run(n: number) {
    const a = new Float32Array(n);
    for (let pos = 0; pos < n; pos += 128) {
      const size = Math.min(128, n - pos);
      processor.process([new Float32Array(size)], [a.subarray(pos, pos + size), new Float32Array(size)]);
    }
    for (const v of a) assert.ok(Number.isFinite(v));
    return a;
  }
  const first = run(length);
  identical(first, run(length));
  const pos = 1048;
  run(pos);
  const midi = { id: 'held', velocity: 113, pitch: 76 };
  processor.command({ type: 'midi', track: track.id, event: { ...midi, type: 'on' } });
  const held = run(length);
  assert.notDeepEqual(held.slice(-pos), first.slice(0, pos));
  processor.command({ type: 'midi', track: track.id, event: { ...midi, type: 'off' } });
  run(4 * length - pos);
  identical(first, run(length));
  run(pos);
  const edited = changeTrack(p, track.id, { instrument: { ...track.instrument, notes: [] } });
  edited.range = null;
  edited.loop = false;
  const changed = buildPlan(edited, new Map(), rate);
  processor.command({ type: 'mix', plan: planChanges(changed, plan) });
  assert.ok(run(1000).every((x) => x === 0));
  processor.command({ type: 'load', plan, bank: new Map() });
  processor.command({ type: 'play', frame: 0 });
  run(2 * length);
  processor.command({
    type: 'take',
    take: { origin: 0, lead: 0, length: 0, correction: 0, inputs: [0], backing: true },
    pool: [[new Float32Array(4 * length)]],
  });
  const recorded = run(length * 2);
  assert.notDeepEqual(recorded.slice(length), first);
});
test('short-loop storage has a fixed ceiling, releases on long ranges and skips empty instruments', () => {
  const { p, track } = song();
  p.range.end = 2;
  track.instrument.notes[0].duration = 40;
  for (let i = 2; i <= 32; i++) {
    const t = newTrack('instrument', i);
    t.instrument = track.instrument;
    p.tracks.unshift(t);
  }
  p.tracks.unshift(newTrack('instrument', 34));
  const mix = new Mixer(buildPlan(p, new Map(), rate), new Map());
  mix.loops(true);
  assert.equal(mix.channels.filter((c) => c.cycle).length, Math.floor(maxCycleFrames / cycleSize(rate * 2)));
  assert.ok(!mix.channels[0].cycle);
  const long = new Mixer(buildPlan({ ...p, range: { start: 0, end: 11 } }, new Map(), rate), new Map());
  long.loops(true);
  assert.ok(!long.channels.some((c) => c.cycle));
});

test('sampler reports playback cursors for the open sampler during repeat and stops observing when closed', () => {
  const { p, track } = song(true);
  const plan = buildPlan(p, new Map(), rate);
  const coords: number[] = [],
    reference: number[] = [];
  const processor = new ConsoleProcessor(rate, (e) => {
    if (e.type === 'clock' && e.sample) {
      assert.equal(e.sample.track, track.id);
      coords.push(e.sample.frames[0]);
      reference.push(e.position);
    }
  });
  const outputs = [new Float32Array(128), new Float32Array(128)];
  const play = (n: number) => {
    for (let i = 0; i < n; i++) processor.process([], outputs);
  };
  processor.command({ type: 'load', plan, bank: new Map() });
  processor.command({ type: 'play', frame: 0 });
  play(5);
  assert.deepEqual(coords, []);
  processor.command({ type: 'sampleView', track: track.id });
  play(160);
  assert.ok(coords.length > 10);
  assert.ok(coords.every((n) => n >= 0 && n < 20000));
  assert.ok(coords.filter((n, i) => i && n < coords[i - 1]).length >= 1);
  // The programmed glide goes from two semitones above unity to
  // unity. Replayed position checkpoints stay within half a block
  // of 1024 frames, plus the corresponding pitch difference.
  for (let i = 0; i < coords.length; i++) {
    assert.ok(
      coords[i] >= reference[i] - 512 && coords[i] <= reference[i] * 2 ** (2 / 12) + 128,
      coords[i] + ' vs ' + reference[i],
    );
  }
  processor.command({ type: 'sampleView' });
  const count = coords.length;
  play(20);
  assert.equal(coords.length, count);
});
