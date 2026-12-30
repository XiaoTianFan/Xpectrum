import './form.ts';
import { audio, inst, sampler, fx, track, send, n, gesture, w } from './score.ts';
import { glass, breath, paper, water, film, ink, reed, poem, kit, taps, vault } from './ensemble.ts';
import { sliceAt } from '../../src/lib/console/sampler.ts';
import type { Track } from '../../src/lib/console/model.ts';

// The window has two sides. The close and distant microphones, the
// moving water, and three actual fractures stay separate and cuttable.
export const fog = audio('fog', 'Breath · On the pane', '#146f67', -9);
export const rush = audio('rush', 'Breath · Pursuit', '#a33e43', -6);
export const pour = audio('pour', 'Water · Narrow neck', '#2b62a5', -5);
export const rain = audio('pane', 'Rain · Skylight', '#36507e', -4);
export const shards = audio('shards', 'Glass · Three fractures', '#a14326', -8);
export const table = inst('Table · 12 objects', '#91542a', 1, 'init');
sampler(table, 'knocks', 'pads', {
  gain: -3.6,
  attack: 0.18,
  fade: 7,
  filter: 'low',
  cutoff: 12700,
  release: 48,
  drive: 2,
  voices: 12,
  sensitivity: 82,
});
const keys: [string, number, number, boolean?][] = [
  ['Heel', -18, -8],
  ['Neck', -5, -22],
  ['Belly', -12, 11],
  ['Rim', 1, 24],
  ['Split', -12, -24],
  ['Spin', -3, 23],
  ['Scatter', -8, -10, true],
  ['Dust', 4, 37],
  ['Lip', -6, -41],
  ['Throat', -13, 12],
  ['Hitch', -2, -5],
  ['Squeak', -12, 27, true],
];
table.instrument.sampler.slices = keys.map(([label, tune, pan, reverse = false], i) => ({
  ...sliceAt(16000 * i),
  label,
  tune,
  pan,
  reverse,
}));
export const rim = inst('Glass · Wet finger', '#137968', -1.8, 'init');
sampler(rim, 'rim', 'clean', {
  root: 81,
  fine: -8,
  attack: 84,
  decay: 3820,
  sustain: 86,
  release: 671,
  gain: -8.7,
  filter: 'low',
  cutoff: 4900,
  fade: 80,
  sensitivity: 67,
  voices: 7,
  startMod: 14,
});
export const low = inst('Bass clarinet · Chalumeau', '#754782', -1.6, 'init');
sampler(low, 'clarinet', 'clean', {
  root: 50,
  fine: 1,
  attack: 18,
  decay: 4160,
  sustain: 76,
  release: 187,
  gain: -6.9,
  filter: 'low',
  cutoff: 3800,
  fade: 47,
  sensitivity: 73,
  voices: 5,
  drive: 1.6,
});
export const wall = track('Singing wall', '#136e71', 0, 'aux');
export const additions = {
  air: [fog, rush, rain],
  body: [rim, pour, shards],
  players: [low],
  drums: [table],
};
fx(fog, {
  highpass: 119,
  body: -2,
  bodyHz: 347,
  midHz: 1061,
  mid: -1.3,
  treble: 1.9,
  threshold: -23,
  ratio: 1.8,
  knee: 6,
  attack: 17,
  release: 130,
  makeup: 1,
});
fx(rush, {
  highpass: 137,
  midHz: 1397,
  mid: -2,
  presence: -1.3,
  threshold: -17,
  ratio: 2.4,
  attack: 9,
  knee: 5,
  release: 117,
  makeup: 0.6,
});
fx(pour, {
  highpass: 152,
  presence: -1.6,
  mid: -2.1,
  midHz: 2341,
  threshold: -21,
  ratio: 2.8,
  attack: 5,
  release: 83,
  knee: 6,
  makeup: 2,
});
fx(rain, {
  highpass: 64,
  body: 1.5,
  bodyHz: 291,
  mid: -1.4,
  midHz: 635,
  treble: -1.1,
  threshold: -21,
  ratio: 2,
  attack: 16,
  knee: 6,
  release: 240,
  makeup: 1.2,
});
fx(shards, {
  highpass: 183,
  mid: -4,
  midHz: 3188,
  midQ: 2.7,
  treble: -1.5,
  threshold: -20,
  ratio: 3.5,
  attack: 1.6,
  knee: 8,
  release: 119,
  makeup: 1,
});
fx(table, {
  highpass: 42,
  body: 1.2,
  bodyHz: 172,
  mid: -2.4,
  midHz: 2760,
  treble: -1,
  threshold: -13,
  ratio: 2.4,
  attack: 11,
  knee: 5,
  release: 104,
  makeup: 1,
});
fx(low, { highpass: 54, body: -1.3, bodyHz: 171, mid: 1.2, midHz: 843, treble: 1.5 });
fx(rim, {
  highpass: 104,
  mid: -2.1,
  midHz: 865,
  midQ: 2,
  lowpass: 4750,
  threshold: -16,
  ratio: 2.4,
  knee: 7,
  attack: 32,
  release: 185,
});
low.mix.pan = -23;
rim.mix.pan = 22;

// A common, playable resonating surface. Only the send signals excite
// it. There is no oscillator or backing track on this return.
fx(wall, {
  order: ['eq', 'resonator', 'compressor', 'echo', 'reverb'],
  highpass: 62,
  lowpass: 8600,
  midHz: 2500,
  mid: -2.5,
  resonance: 100,
  tuneHz: 293.7,
  dispersion: 96,
  ringTime: 1.32,
  splitCents: 7,
  absorption: 32,
  excitation: 2.6,
  threshold: -14,
  ratio: 3.5,
  attack: 6,
  release: 154,
  knee: 7,
  makeup: 0.5,
});
send(wall, vault, -12);
for (const t of [fog, rush, pour, rain, shards, table, breath, glass, paper, water, kit, ink, reed, film, poem])
  send(t, wall, -90);
for (const [t, room, delay] of [
  [fog, -24, -90],
  [rush, -23, -90],
  [pour, -18, -90],
  [rain, -24, null],
  [shards, -15, -90],
  [table, -20, -90],
  [rim, -11, -90],
  [low, -16, null],
] as const) {
  send(t, vault, room);
  if (delay != null) send(t, taps, delay);
}

// Plosive starts on the reed, a little lift before the end of the note.
// Bend is in semitones. Transposition also moves the reed's onset.
export function speak(t: Track, start: number, h: number, len: number, v: number, bend = 0, end = -0.027) {
  const wait = t === low ? 0.019 * 2 ** ((50 - h) / 12) : 0;
  n(
    t,
    start - wait,
    h,
    len,
    v,
    gesture([
      [0, bend],
      [0.09, bend * 0.28],
      [0.24, 0.006],
      [0.65, w(0.026)],
      [0.9, end * 0.33],
      [1, end],
    ]),
  );
}
export function tap(s: number, key: number, v: number, len = 0.24) {
  return n(table, s, 36 + key, len, v);
}
