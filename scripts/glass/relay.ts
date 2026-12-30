import { p, movement, lane, level, pan, clip, w } from './score.ts';
import { wire, wind, piano, felt, glass, kit, cello, breath, taps, vault } from './ensemble.ts';
import { melodyDefault } from '../../src/lib/console/midiDevices.ts';
import { generateSparks } from '../../src/lib/console/sparks.ts';

// VI • A three-beat relay crossing the four-beat bar line. Each player
// inherits the previous player's last two pitches. First present the
// subject, answer at the fifth, then invert and compress the entries.
const { at, tone, play, chord } = movement(6);
const call = [
  [0, 62, 0.64, 96],
  [0.96, 70, 0.33, 81],
  [1.47, 69, 0.65, 87],
  [2.26, 64, 0.22, 63],
  [2.58, 65, 0.61, 86],
  [3.78, 62, 0.27, 72],
  [4.02, 60, 0.43, 77],
  [4.75, 57, 0.36, 62],
  [5.38, 60, 0.29, 84],
];
const answer = call.map(([b, h, l, v]) => [b, h + 7, l, v]);
const turn = [
  [0, 69, 0.47, 90],
  [0.77, 61, 0.23, 68],
  [1.12, 62, 0.56, 85],
  [1.85, 67, 0.23, 73],
  [2.19, 65, 0.47, 77],
  [3.34, 64, 0.47, 64],
  [4.25, 60, 0.34, 61],
  [4.62, 62, 0.57, 77],
  [5.34, 65, 0.47, 84],
];
const prompt = play(wire, call, 0, 0, 1, 0.003);
play(felt, answer, 3, -12, 1.07, 0.012);
play(wire, turn, 6, 0, 0.9);
play(glass, call.slice(0, 5), 9, 12, 0.71);
play(wire, call, 12, -12);
play(piano, turn, 13.5, 0, 0.94);
play(felt, call, 18, 0, 1.08);
play(wire, answer, 19.5, 0, 0.87);
play(glass, turn.slice(0, 5), 22.47, 12, 0.61);
for (const [b, h, d, v] of [
  [9, 38, 1.78, 68],
  [12, 34, 2, 73],
  [15, 33, 1.8, 75],
  [17.25, 37, 0.4, 64],
  [18, 38, 1.72, 82],
  [21, 41, 1.63, 82],
  [24, 43, 2.33, 83],
  [27, 40, 2.19, 71],
  [30, 38, 1.6, 77],
  [33, 33, 2.08, 82],
  [36, 38, 4.3, 73],
  [42, 46, 4.04, 68],
  [48, 43, 2.22, 71],
  [51, 45, 1.96, 77],
  [54, 46, 2.13, 87],
  [57, 41, 2.27, 78],
  [60, 43, 2.15, 76],
  [63, 40, 1.83, 66],
  [66, 38, 1.68, 80],
  [69, 41, 2.49, 85],
])
  tone(cello, b, h, d, v, -0.036, [
    [0, -0.15],
    [0.13, 0],
    [0.74, 0.029],
    [1, -0.055],
  ]);
// A narrow wind melody answers the brittle wire. With each hand-off
// shorten the breath until the attacks are almost a mallet instrument.
for (const [b, h, d, v] of [
  [24.09, 62, 1.14, 90],
  [25.38, 70, 0.74, 88],
  [26.22, 69, 1.08, 92],
  [27.55, 64, 0.63, 82],
  [28.44, 65, 1.42, 86],
  [30.15, 69, 1.14, 91],
  [31.53, 67, 0.59, 79],
  [32.25, 65, 0.61, 78],
  [33, 64, 1.82, 96],
  [42, 53, 0.84, 72],
  [43.46, 57, 0.77, 68],
  [45.12, 60, 1.77, 78],
  [47.21, 62, 0.41, 70],
  [48.02, 65, 0.92, 89],
  [49.01, 69, 0.43, 85],
  [49.51, 67, 1.21, 79],
  [51.17, 64, 0.43, 87],
  [51.84, 65, 0.34, 75],
  [52.46, 67, 1.09, 76],
  [55.56, 69, 1.26, 91],
  [57.31, 72, 0.71, 92],
  [58.21, 70, 0.49, 87],
  [58.82, 69, 0.62, 78],
  [59.61, 65, 0.47, 77],
  [60.14, 67, 0.81, 85],
  [61.26, 64, 0.4, 77],
  [62.09, 60, 0.63, 71],
  [63.12, 57, 1.08, 77],
  [65.64, 62, 0.63, 79],
])
  tone(wind, b, h, d, v, -0.029, [
    [0, -0.135, 3],
    [0.16, 0, 11],
    [0.7, 0.019, 35],
    [1, -0.054, 16],
  ]);

for (let j = 0; j < 4; j++) {
  const b = 24 + 3 * j;
  const notes = [
    [55, 58, 62],
    [52, 57, 61],
    [50, 57, 65],
    [45, 55, 61],
  ][j];
  chord(felt, b + 0.32, notes, 1.73, 68 + j * 4, 0.039);
  tone(wire, b + 1.64, notes[2] + 12, 0.34, 71 + w(4));
  tone(wire, b + 2.63, notes[0] + 12, 0.2, 76 + w(6));
}
// Keep one compact generated answer exposed. Everything on either side
// is performed MIDI. Its seed, controls and voicing remain editable.
wire.midiDevices.melody = generateSparks(
  {
    ...melodyDefault,
    start: at(36),
    division: 4,
    part: 'melody',
    prompt: 'recorded',
    gate: 87,
    motif: 74,
    root: 62,
    scale: 'minor',
    temperature: 102,
    span: 9,
    density: 3,
    contour: 'wave',
    velocity: 97,
    swing: 11,
    repeats: 1,
    tokens: Array(48).fill(0),
    seed: 8472,
  },
  p.tempo,
  4,
  prompt,
);
lane(wire, 'midi.melody.gate', [
  [at(36), 83],
  [at(40), 125],
  [at(43), 56],
  [at(48), 79],
]);
lane(wire, 'midi.melody.velocity', [
  [at(36), 103],
  [at(41), 87],
  [at(47), 108],
]);

for (let i = 0; i < 8; i++) {
  const b = 48 + i * 3;
  const pitches = [
    [43, 50, 58, 65],
    [45, 52, 61, 67],
    [46, 53, 62, 69],
    [41, 48, 57, 65],
    [43, 50, 58, 62],
    [40, 47, 55, 62],
    [38, 45, 53, 64],
    [41, 48, 57, 65],
  ][i];
  const pattern = [
    [0, 2, 3, 1],
    [0, 3, 1, 2],
    [2, 3, 1, 0],
    [3, 2, 0, 1],
  ][i % 4];
  pattern.forEach((j, k) =>
    tone(i % 3 === 1 ? felt : piano, b + [0, 0.81, 1.5, 2.49][k], pitches[j], 1.12, 74 + w(9), w(0.015)),
  );
  tone(wire, b + 0.49, pitches[i % 3] + 12, 0.32, 74 + w(8));
  if (i % 3 !== 0) tone(wire, b + 1.99, pitches[2] + 12, 0.38, 88);
  if (i % 2 === 0) tone(glass, b + 2.61, pitches[3] + 12, 0.53, 55 + i * 3);
  tone(kit, b + 1.5, 41, 0.17, 50 + i * 4);
  tone(kit, b + 2.74, i % 2 ? 38 : 46, 0.14, 56 + i * 4);
}
for (let i = 0; i < 6; i++) {
  const b = 72 + i * 3;
  const fragment = [call, turn, answer, turn, call, answer][i];
  const key = [-12, 0, 0, 0, 0, -12][i];
  play(
    wire,
    fragment.map(([t, h, d, v]) => [t * 0.5, h, d * 0.67, v]),
    b,
    key,
    1,
  );
  play(
    i % 2 === 0 ? piano : felt,
    fragment.slice(0, 5).map(([t, h, d, v]) => [t * 0.5, h, d * 0.8, v]),
    b + 1.31,
    key - 12,
    0.95,
  );
  tone(glass, b + 1.31, fragment[1][1] + 12, 0.72, 54 + i * 5);
  if (i % 2) clip(breath, at(b + 2.29), 8.37, 0.24, 5, 0.002, 0.066);
}
play(wire, [
  [90, 62, 0.51, 92],
  [91, 70, 0.31, 86],
  [91.5, 69, 0.51, 92],
  [92.21, 64, 0.33, 71],
  [92.7, 65, 1.09, 101],
  [94, 61, 1.52, 84],
]);
chord(felt, 94, [33, 52, 55, 61], 1.41, 94);
clip(breath, at(94.7), 9.18, 0.72, 1, 0.017, 0.17);
lane(wire, 'synth.ratio', [
  [288, 2.02],
  [296, 2.73],
  [302, 3.02],
  [308, 1.75],
  [317, 2.21],
  [333, 3.37],
]);
lane(wire, 'synth.fm', [
  [288, 0.85],
  [299, 1.91],
  [307, 1.2],
  [312, 2.23],
  [324, 0.71],
  [333, 2.88],
]);
lane(piano, 'synth.cutoff', [
  [288, 2850],
  [321, 4150],
  [335, 3540],
]);
lane(cello, 'sampler.cutoff', [
  [290, 3870],
  [316, 7200],
  [333, 4310],
]);
lane(wind, 'synth.morph', [
  [289, 21],
  [315, 8],
  [328, 42],
]);
level(piano, [
  [288, 0],
  [326, 1],
  [333, 0.4],
]);
level(felt, [
  [288, 0.73],
  [332, 0.8],
]);
level(cello, [
  [288, -0.7],
  [321, -1.2],
  [330, 0],
]);
level(wind, [
  [288, 0.45],
  [306, 0.8],
  [319, 1],
  [331, 0.65],
]);
level(wire, [
  [288, 1.6],
  [302, 0.8],
  [308, 1.9],
  [314, 0.4],
  [324, 1.4],
  [334, 1.9],
]);
level(taps, [
  [288, -2],
  [307, 1.8],
  [323, -0.3],
  [333, -4],
]);
level(vault, [
  [288, -1.8],
  [319, -2],
  [332, -0.3],
]);
pan(wind, [
  [288, 27],
  [312, 17],
  [327, 33],
]);
pan(wire, [
  [288, -31],
  [300, -17],
  [305, -29],
  [312, -19],
  [324, -27],
  [333, 22],
]);
pan(glass, [
  [288, 19],
  [304, 36],
  [324, 19],
  [332, -25],
]);
