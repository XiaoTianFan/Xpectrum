import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newInstrument,
  instrumentAutomation,
  instrumentDiscreteAutomation,
  synthDefaults,
  instrumentPresets,
  type SynthPatch,
  type InstrumentCurves,
  type MidiNote,
} from './instrument';
import { instrumentSchema } from './instrumentSchema';
import { Synth } from './synth';
import { ModalBody } from './synthBody';
import { motion, soften } from './synthMotion';

const sr = 48000;
const held: MidiNote = {
  id: crypto.randomUUID(),
  pitch: 66,
  start: 0,
  duration: 0.147,
  velocity: 107,
  expression: [
    { at: 0, bend: 0, modulation: 61 },
    { at: 0.53, bend: 0.68, modulation: 93 },
  ],
};
function render(patch: SynthPatch, curves?: InstrumentCurves, block = 128, n = 11747, note = held) {
  const synth = new Synth(sr);
  synth.configure({ patch, notes: [note] }, curves);
  const data = new Float64Array(2 * n);
  for (let at = 0; at < n; at += block) {
    const end = Math.min(n, at + block);
    synth.render(data.subarray(at, end), data.subarray(n + at, n + end), at, end - at);
  }
  return data;
}
function difference(a: Float64Array, b: Float64Array) {
  let error = 0;
  for (let i = 0; i < a.length; i++) error = Math.max(error, Math.abs(a[i] - b[i]));
  return error;
}
const patch: SynthPatch = {
  ...newInstrument('init').patch,
  a: 'saw',
  b: 'triangle',
  frameWave: 'wire',
  balance: 30,
  interval: 7,
  detune: 2.1,
  morph: 28,
  sub: 19,
  unison: 41,
  unisonTune: 13,
  ring: 21,
  bodyModel: 'hammer',
  body: 39,
  damping: 51,
  stiffness: 42,
  strike: 28,
  bodyTime: 4000,
  drive: 5.1,
  cutoff: 1900,
  resonance: 1.24,
  tracking: 38,
  velocityTone: 15,
  fm: 0.3,
  ratio: 2.01,
  noise: 11,
  noiseColor: -34,
  spread: 72,
  rate: 4,
  vibrato: 7,
  lfoFade: 160,
  drift: 6,
  depth1: 25,
  depth2: 21,
  depth3: 16,
  depth4: -17,
};

test('legacy patches retain neutral layers on import, while new selectors and ranges are checked', () => {
  const state = newInstrument('init');
  const legacy = Object.fromEntries(Object.entries(state.patch).filter(([key]) => !(key in synthDefaults)));
  assert.deepEqual(instrumentSchema.parse({ patch: legacy, notes: [] }), state);
  const old = render(legacy as SynthPatch);
  assert.equal(difference(render(state.patch), old), 0);
  for (const invalid of [
    { frameWave: 'unknown' },
    { bodyModel: 'invalid' },
    { polyphony: 0 },
    { strike: -1 },
    { bodyTime: 0 },
    { depth4: 101 },
    { source2: 'keyboard' },
    { dest4: 'cut-off' },
    { morph: NaN },
  ]) {
    assert.equal(instrumentSchema.safeParse({ patch: { ...legacy, ...invalid }, notes: [] }).success, false);
  }
  assert.equal(instrumentSchema.safeParse({ notes: [] }).success, false);
  assert.equal(new Set(instrumentPresets.map((p) => p.id)).size, instrumentPresets.length);
  assert.ok(instrumentPresets.filter((p) => p.group === 'Signature').length >= 12);
});

test('every extended continuous control affects sound and its automation matches direct entry', () => {
  const reference = render(patch);
  for (const { key, id, min, max } of instrumentAutomation) {
    if (!(key in synthDefaults)) continue;
    const value = key === 'auxAttack' ? 112 : key === 'auxDecay' ? 120 : (max - min) * 0.83 + min;
    const expected = render({ ...patch, [key]: value });
    const automated = render(patch, { [id]: [{ time: 0, value }] });
    assert.ok(difference(reference, expected) > 1e-7, key + ' should change the sounding patch');
    assert.ok(difference(automated, expected) < 1e-12, key + ' lane should match a static patch');
  }
});

test('matrix routing, material, LFO shape and morph table switches are sample-timed and partition invariant', () => {
  const baseline = render(patch);
  const at = 2071;
  for (const { key, id, choices, value } of instrumentDiscreteAutomation) {
    if (!(key in synthDefaults)) continue;
    const initial = value(patch);
    const target = (initial + 1) % choices.length;
    const curves = {
      [id]: [
        { time: 0, value: initial },
        { time: at / sr, value: target },
      ],
    };
    const a = render(patch, curves, 17),
      b = render(patch, curves, 2027);
    assert.equal(difference(a, b), 0, key + ' partition');
    assert.equal(difference(a.subarray(0, at), baseline.subarray(0, at)), 0, key + ' early switch');
    assert.ok(difference(a, baseline) > 1e-7, key + ' switch should be audible');
  }
});

test('modal stiffness leaves the fundamental in tune, strike nodes suppress even modes, damping shortens upper modes', () => {
  const bank = new ModalBody();
  bank.profile({ ...patch, stiffness: 0, strike: 50 }, 60, 100);
  assert.equal(bank.ratio[0], 1);
  assert.equal(bank.ratio[7], 8);
  assert.ok(Math.abs(bank.level[1]) + Math.abs(bank.level[3]) < 1e-12);
  bank.profile({ ...patch, stiffness: 85 }, 60, 100);
  assert.equal(bank.ratio[0], 1);
  assert.ok(bank.ratio[7] > 8.5);
  assert.ok(bank.decay(patch, 0, 500) > bank.decay(patch, 5, 500));
  const soft = bank.level[6] / bank.level[0];
  bank.profile({ ...patch, stiffness: 85 }, 60, 127);
  assert.ok(Math.abs(bank.level[6] / bank.level[0]) > Math.abs(soft));
});

test('the morph endpoints include detuned voices and the ring carrier', () => {
  const wet = { ...patch, morph: 100, depth1: 0, body: 0, unison: 77, ring: 53 };
  const direct = { ...wet, a: wet.frameWave, morph: 0 };
  assert.ok(difference(render(wet), render(direct)) < 1e-11);
});

test('damped modes above the sample-rate limit are muted before summing', () => {
  const bank = new ModalBody();
  const p = { ...patch, stiffness: 0, bodyModel: 'hammer' as const };
  const step = 0.31;
  bank.tune(p, 120, 122, step, 0, 1, 48);
  const samples = new Float64Array(48);
  bank.fill(samples, 48, step, 0);
  for (let i = 0; i < 48; i++) {
    const gain = bank.level[0] * (1 + (i / 48) * (bank.decay(p, 0, 1) - 1));
    const expected = gain * Math.sin(2 * Math.PI * i * step);
    assert.ok(Math.abs(samples[i] - expected) < 2e-6);
  }
});

test('the antiderivative drive reduces folded harmonics and remains continuous around the knee', () => {
  const cubic = (x: number) => (Math.abs(x) < 1 ? x - (x * x * x) / 3 : (Math.sign(x) * 2) / 3);
  for (const x of [-2, -1, -0.8, -0.1, 0, 0.1, 0.8, 1, 2]) assert.ok(Math.abs(soften(x, x) - cubic(x)) < 1e-12);
  // At 10 kHz the third and all higher distortion products fold below
  // Nyquist. Compare power outside the fundamental at matched level.
  const ratio = (adaa: boolean) => {
    let total = 0,
      s = 0,
      c = 0;
    const n = 2400,
      w = (2 * Math.PI * 10000) / sr;
    for (let i = 0; i < n; i++) {
      const x = 2.7 * Math.sin(w * i);
      const y = adaa ? soften(x, 2.7 * Math.sin(w * (i - 1))) : cubic(x);
      total += y * y;
      s += y * Math.sin(w * i);
      c += y * Math.cos(w * i);
    }
    return (total * n) / (2 * (c * c + s * s)) - 1;
  };
  assert.ok(ratio(true) < ratio(false) * 0.55);
});

test('sample and hold is seeded per key and smooth noise is continuous across cycle boundaries', () => {
  assert.equal(motion('random', 0.27, 137), motion('random', 0.97, 137));
  assert.notEqual(motion('random', 0.27, 137), motion('random', 1.1, 137));
  assert.notEqual(motion('random', 0.27, 137), motion('random', 0.27, 138));
  assert.ok(Math.abs(motion('smooth', 0.999999, 137) - motion('smooth', 1, 137)) < 1e-9);
});

test('a live advanced patch with wheel and bends follows the captured performance', () => {
  const synth = new Synth(sr);
  synth.configure({ patch, notes: [] });
  const n = 11747,
    hold = Math.round(held.duration * sr),
    change = Math.round(0.53 * hold);
  const data = new Float64Array(n * 2);
  const event = { id: held.id, pitch: held.pitch, velocity: held.velocity, channel: 3 };
  const play = (a: number, b: number) => synth.render(data.subarray(a, b), data.subarray(n + a, n + b), a, b - a);
  synth.play({ ...event, type: 'on', bend: 0, modulation: 61 });
  play(0, change);
  synth.play({ ...event, type: 'control', bend: 0.68, modulation: 93 });
  play(change, hold);
  synth.play({ ...event, type: 'off' });
  play(hold, n);
  assert.ok(difference(data, render(patch)) < 0.0002);
});

test('local wheels bend every live chord voice and leave the timeline and hardware channels alone', () => {
  const chord = [60, 64, 67];
  const count = 4096;
  function perform(pitches: number[], others: boolean, wheels: boolean) {
    const synth = new Synth(sr);
    const mix = new Float64Array(count);
    const right = new Float64Array(count);
    synth.configure({ patch, notes: others ? [held] : [] });
    for (const pitch of pitches) synth.play({ type: 'on', id: 'local' + pitch, pitch, velocity: 107, channel: -1 });
    if (others) synth.play({ type: 'on', id: 'midi', pitch: 71, velocity: 97, channel: 0 });
    synth.render(mix, right, 0, 1024);
    if (wheels) synth.play({ type: 'control', id: '', pitch: 0, velocity: 0, channel: -1, bend: 2, modulation: 127 });
    synth.render(mix.subarray(1024), right.subarray(1024), 1024, count - 1024);
    return mix;
  }
  const background = perform([], true, false);
  assert.equal(difference(perform([], true, true), background), 0);
  for (const pitch of chord) {
    const voice = perform([pitch], false, true);
    assert.ok(difference(voice, perform([pitch], false, false)) > 0.01);
    for (let i = 0; i < count; i++) background[i] += voice[i];
  }
  assert.ok(difference(perform(chord, true, true), background) < 1e-10);
});

test('silent layers can enter from automated matrix assignments, including newly allocated voices', () => {
  const state = newInstrument('init');
  state.patch.polyphony = 1;
  const body = instrumentDiscreteAutomation.find((p) => p.key === 'dest1').choices.indexOf('body');
  const velocity = instrumentDiscreteAutomation.find((p) => p.key === 'source1').choices.indexOf('velocity');
  const at = 2032 / sr;
  const curves = {
    'synth.dest1': [
      { time: 0, value: 1 },
      { time: at, value: body },
    ],
    'synth.source1': [{ time: 0, value: velocity }],
    'synth.depth1': [{ time: 0, value: 88 }],
    'synth.polyphony': [
      { time: 0, value: 1 },
      { time: at, value: 8 },
    ],
  };
  state.notes = Array.from({ length: 6 }, (_, i) => ({ ...held, id: String(i), pitch: 60 + i, start: i ? at : 0 }));
  const synth = new Synth(sr);
  synth.configure(state, curves);
  const left = new Float64Array(8192),
    right = new Float64Array(8192);
  synth.render(left, right, 0, left.length);
  assert.ok(left.every(Number.isFinite) && right.every(Number.isFinite));
  assert.ok(Math.max(...left.subarray(4096)) > 0.04);
});

test('changing an LFO rate preserves phase through a sustained note', () => {
  const voice = { ...held, pitch: 69, velocity: 127, duration: 2, expression: undefined };
  // 0.25 seconds at 3 Hz reaches 0.75 cycles. A reset to 5 Hz would
  // instead jump to 1.25 cycles, the other pole of a 100% tremolo.
  for (const route of [false, true]) {
    const base = {
      ...newInstrument('init').patch,
      filter: 'off' as const,
      sustain: 100,
      tremolo: route ? 0 : 100,
      rate: 3,
      lfo2Rate: 3,
      motionB: 'sine' as const,
      source1: 'lfo2' as const,
      dest1: 'level' as const,
      depth1: route ? -100 : 0,
    };
    const control = route ? 'synth.lfo2Rate' : 'synth.rate';
    const t = 12000;
    const a = render(base, undefined, 128, t + 96, voice);
    const b = render(
      base,
      {
        [control]: [
          { time: (t - 1) / sr, value: 3 },
          { time: t / sr, value: 5 },
        ],
      },
      128,
      t + 96,
      voice,
    );
    assert.ok(difference(a, b) < 0.0002);
  }
});

test('wheel lanes add to per-note expression, respect MIDI limits and leave the recording intact', () => {
  const before = structuredClone(held.expression);
  for (const [bend, mod] of [
    [2, 127],
    [-2, -127],
    [0.45, 6],
    [-1, -12],
  ]) {
    const note = {
      ...held,
      expression: held.expression.map((v) => ({
        ...v,
        bend: Math.max(-2, Math.min(v.bend + bend, 2)),
        modulation: Math.max(0, Math.min(127, v.modulation + mod)),
      })),
    };
    const result = render(patch, {
      'synth.bendOffset': [{ time: 0, value: bend }],
      'synth.modOffset': [{ time: 0, value: mod }],
    });
    const expected = render(patch, undefined, 17, 11747, note);
    assert.ok(difference(result, expected) < 1e-9);
  }
  const curves = {
    'synth.bendOffset': [
      { time: 0, value: -1 },
      { time: 0.097, value: 1 },
    ],
    'synth.modOffset': [
      { time: 0, value: 12 },
      { time: 0.101, value: -63 },
    ],
  };
  const normal = render(patch, curves);
  assert.deepEqual(normal, render(patch, curves, 61));
  assert.ok(difference(normal, render(patch)) > 0.01);
  assert.deepEqual(held.expression, before);
});
