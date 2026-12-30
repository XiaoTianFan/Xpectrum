import { audio, inst, track, master, fx, level, pan, send, sampler, p, lib } from './score.ts';
import { chordDefault } from '../../src/lib/console/midiDevices.ts';
import { editFolder } from '../../src/lib/console/folders.ts';
import { followAudio } from '../../src/lib/console/tempoEdit.ts';
import { scoreId } from '../../src/lib/console/demoScore.ts';
import type { Track } from '../../src/lib/console/model.ts';

// A room, a pair of players, a machine and the images it projects.
// Sound sources remain independent, with the sampler recordings carried
// by their instruments. Two buses and two parallel returns do different jobs.
export const breath = audio('air', 'Breath · Bottle mouth', '#1346bd', -6);
export const glass = inst('Rim · Glass keys', '#007e7a', 1, 'init');
sampler(glass, 'bell', 'clean', {
  root: 81,
  fine: -9,
  voices: 9,
  filter: 'low',
  cutoff: 9200,
  attack: 0.36,
  decay: 660,
  sustain: 96,
  release: 612,
  drive: 2,
  gain: -3,
  fade: 25,
  sensitivity: 78,
});
export const water = audio('drops', 'Water · Below the surface', '#216191', -4);
export const tape = audio('bow', 'Glass · Backwards', '#177c62', -14.5);
export const piano = inst('Felt → brass', '#976119', 1, 'felt', {
  a: 'piano',
  b: 'wire',
  frameWave: 'hollow',
  balance: 14,
  body: 51,
  stiffness: 20,
  damping: 50,
  volume: -8.3,
  attack: 2.3,
  decay: 3260,
  release: 590,
  sustain: 5,
  drift: 2.5,
  spread: 49,
  cutoff: 2610,
  polyphony: 14,
  velocityTone: 20,
  noise: 2.1,
  noiseDecay: 26,
  morph: 2,
  source3: 'wheel',
  dest3: 'body',
  depth3: 21,
});
export const cello = inst('Cello · Open D', '#a73543', -1, 'init');
sampler(cello, 'cello', 'clean', {
  root: 50,
  fine: 11,
  voices: 8,
  filter: 'low',
  cutoff: 8400,
  attack: 11,
  decay: 3200,
  sustain: 85,
  release: 282,
  gain: -5,
  fade: 20,
  sensitivity: 71,
  drive: 2.2,
  vibrato: 0,
});
export const wire = inst('Prepared wire', '#873673', 1, 'silk', {
  a: 'triangle',
  b: 'wire',
  frameWave: 'piano',
  balance: 25,
  cutoff: 4900,
  fm: 1.55,
  ratio: 2.73,
  fmDecay: 158,
  attack: 1.4,
  body: 36,
  velocityTone: 24,
  stiffness: 19,
  release: 264,
  decay: 1280,
  bodyTime: 1060,
  damping: 56,
  volume: -9,
  drift: 2.9,
  polyphony: 12,
});
wire.midiDevices = { recorded: true, chords: { ...chordDefault, enabled: true, shape: 'fifth', level: 32 } };
export const wind = inst('Breath · Stop pipe', '#248053', -1, 'copper', {
  interval: 0,
  b: 'reed',
  balance: 21,
  morph: 9,
  frameWave: 'vowel',
  attack: 60,
  release: 283,
  volume: -8,
  filterAmount: 2,
  wheelVibrato: 23,
  spread: 26,
  vibrato: 3,
  noise: 8,
  noiseColor: -23,
  detune: 4,
  source1: 'wheel',
  dest1: 'morph',
  depth1: 27,
  body: 23,
  drift: 3.7,
  cutoff: 2230,
  rate: 5.15,
});
export const halo = inst('Air · Detuned pipes', '#42539d', -1.4, 'moss', {
  a: 'sine',
  attack: 706,
  release: 1580,
  decay: 2880,
  sustain: 79,
  drift: 5.8,
  b: 'flute',
  balance: 31,
  body: 11,
  interval: 0,
  spread: 69,
  unison: 24,
  unisonTune: 5.5,
  cutoff: 1200,
  volume: -11.1,
  noise: 2.5,
  vibrato: 2.9,
  detune: -5.9,
  polyphony: 12,
});
export const paper = audio('paper', 'Torn paper · Follows BPM', '#b44549', -5);
export const kit = inst('Water drum · 12 slices', '#bf4627', 0, 'init');
sampler(kit, 'pads', 'pads', {
  gain: -3.7,
  filter: 'low',
  cutoff: 9400,
  drive: 3,
  attack: 0.22,
  release: 71,
  sensitivity: 80,
});
export const pulse = inst('Membrane', '#995315', 0.2, 'resin', { volume: -9, polyphony: 10, body: 33, drive: 2.2 });
export const bass = inst('Piston bass', '#5739b0', 0, 'subway', {
  a: 'sine',
  b: 'triangle',
  balance: 46,
  interval: 0,
  cutoff: 512,
  attack: 5,
  sustain: 58,
  decay: 1390,
  release: 160,
  volume: -7.4,
  fm: 0.73,
  ratio: 1.99,
  fmDecay: 170,
  filterAmount: 14,
  polyphony: 4,
  spread: 0,
  drive: 7.2,
  body: 10,
  bodyModel: 'pluck',
  bodyTime: 750,
  sensitivity: 80,
  stiffness: 14,
  unison: 0,
  pitch: 0,
});
export const ink = audio('ink', 'Image · Meniscus', '#164bb4', -7);
export const film = audio('light', 'Film · Crossing lights', '#7037ba', -12);
export const poem = audio('poem', 'Text · Weather', '#b55514', -6);
export const reed = audio('reed', 'Image · Frozen reeds', '#2368ae', -14);
export const felt = inst('Piano · Felt D', '#97501e', 0.65, 'init');
sampler(felt, 'felt', 'clean', {
  root: 62,
  fine: -1,
  voices: 14,
  filter: 'low',
  cutoff: 7000,
  attack: 0.51,
  decay: 2870,
  sustain: 92,
  release: 433,
  gain: -7.4,
  fade: 21,
  sensitivity: 78,
  drive: 1.6,
});
fx(felt, { highpass: 57, body: 1.6, bodyHz: 248, mid: -1.3, midHz: 1035, treble: 1.6 });
felt.mix.pan = -14;
export const chamber = track('Chamber', '#97411a', 0, 'bus');
export const engine = track('Pressure', '#75369b', 0.6, 'bus');
export const vault = track('Cistern', '#57379e', 0.4, 'aux');
export const taps = track('Reflected light', '#146c79', -0.4, 'aux');
fx(chamber, {
  highpass: 37,
  body: -1.15,
  bodyHz: 310,
  threshold: -16,
  ratio: 1.8,
  attack: 24,
  release: 220,
  knee: 7,
  makeup: 0.8,
});
fx(engine, {
  highpass: 27,
  threshold: -15.8,
  ratio: 3.75,
  attack: 14,
  release: 132,
  knee: 5.5,
  makeup: 1.5,
  treble: -0.7,
});
fx(piano, { highpass: 46, body: -1, bodyHz: 315, presence: 1.2 });
fx(cello, { highpass: 63, body: -1.6, bodyHz: 231, mid: 1.3, midHz: 875, presence: 1.4 });
fx(wind, { highpass: 104, mid: -1.7, midHz: 1425, presence: -1.2 });
fx(halo, { highpass: 85, body: -1.6, bodyHz: 334 });
fx(wire, { highpass: 135, presence: -1.4, mid: -1.6, midHz: 1750 });
fx(kit, { highpass: 62, treble: -1.3, mid: -1.4, midHz: 2930 });
fx(pulse, { highpass: 32, body: -0.9, treble: -1 });
fx(bass, { highpass: 27, bass: 1.4, bassHz: 96, body: -1.3, bodyHz: 274 });
fx(paper, { highpass: 100, treble: -2 });
fx(breath, { highpass: 116, mid: -2.3, midHz: 462, midQ: 3.6, treble: 1.1 });
fx(ink, {
  highpass: 98,
  midHz: 1740,
  midQ: 1.2,
  mid: -2.6,
  threshold: -16,
  ratio: 2.2,
  attack: 24,
  release: 175,
  knee: 5,
});
fx(poem, { highpass: 90, treble: -1.8, midHz: 855, mid: -1.35 });
fx(tape, { lowpass: 3200, highpass: 69 });
fx(reed, { highpass: 78, lowpass: 3200, mid: -1.8, midHz: 1470 });
fx(film, { highpass: 83, midHz: 540, mid: -1.3 });
fx(vault, { highpass: 168, room: 100, decay: 4.6, predelay: 26, damping: 4930, roomWidth: 146 });
fx(taps, { highpass: 171, echo: 100, delayMs: 391, feedback: 42, echoTone: 3790, pingPong: 99, room: 9, decay: 2.4 });
send(taps, vault, -13);
send(glass, vault, -10, [
  [0, -28],
  [5, -28],
  [17, -10],
  [32, -6],
  [49, -11],
  [150, -18],
  [221, -10],
  [320, -12],
  [358, -16],
  [393, -7],
  [434, -12],
  [451, -31],
]);
send(glass, taps, -15, [
  [0, -60],
  [10, -47],
  [21, -8],
  [37, -24],
  [137, -18],
  [177, -11],
  [221, -18],
  [280, -13],
  [358, -16],
  [392, -8],
  [421, -32],
]);
send(breath, vault, -11, [
  [0, -28],
  [10, -28],
  [19, -9],
  [31, -14],
  [168, -20],
  [220, -9],
  [245, -4],
  [276, -12],
  [395, -11],
  [446, -27],
]);
send(chamber, vault, -10, [
  [0, -10],
  [45, -15],
  [89, -10],
  [98, -9],
  [112, -16],
  [223, -8],
  [265, -6],
  [288, -14],
  [330, -13],
  [364, -11],
  [389, -8],
  [408, -13],
  [434, -17],
]);
send(engine, vault, -16, [
  [0, -27],
  [112, -27],
  [135, -24],
  [161, -15],
  [166, -31],
  [336, -19],
  [370, -15],
  [384, -8],
]);
for (const [t, r, d] of [
  [water, -12, -18],
  [tape, -9, -17],
  [piano, -20, null],
  [cello, -16, null],
  [wire, -15, -16],
  [wind, -12, -19],
  [halo, -9, null],
  [kit, -22, -22],
  [paper, -20, -18],
  [ink, -11, -19],
  [film, -12, null],
  [poem, -11, -17],
  [reed, -16, null],
] as const) {
  send(t, vault, r);
  if (d != null) send(t, taps, d);
}
fx(master, { highpass: 23, ratio: 2.1, threshold: -12, attack: 11, release: 170, knee: 6, makeup: 1.6, blend: 92 });
master.mix.gain = -2;
piano.mix.pan = -19;
cello.mix.pan = 13;
wind.mix.pan = 21;
wire.mix.pan = -28;

// Use the same folder editor and tempo conformer as the Studio. In
// particular, keep paper's source timing, so Follow can be turned off.
export function groupAndConform(additions: { air: Track[]; body: Track[]; players: Track[]; drums: Track[] }) {
  function group(i: number, name: string, color: string, members: Track[], bus?: Track) {
    const id = scoreId(0x200 + i);
    p.folders ??= [];
    p.folders.push({ id, name, color, members: [], collapsed: false, bus: bus?.id });
    Object.assign(p, editFolder(p, id, { members: members.map((t) => t.id) }));
  }
  group(1, 'Mouths & vessels', '#1447b4', [breath, glass, water, tape, ...additions.body]);
  group(5, 'Either side of the pane', '#0b696b', additions.air);
  group(2, chamber.name, chamber.color, [felt, cello, ...additions.players, piano, wire, wind, halo], chamber);
  group(3, engine.name, engine.color, [paper, kit, ...additions.drums, pulse, bass], engine);
  group(4, 'Projector', '#7037ba', [ink, film, poem, reed]);
  p.trackSizes = Object.fromEntries(
    p.tracks.map((t) => [t.id, ['bus', 'aux', 'master'].includes(t.kind) ? 0.71 : 0.84]),
  );
  Object.assign(p, followAudio(p, lib, paper.id, { mode: 'rhythm', bpm: 132 }));
}
