import { movement, n, clip, bend, lane, pan, level, w, gesture } from './score.ts';
import {
  glass,
  breath,
  water,
  tape,
  piano,
  cello,
  wire,
  wind,
  halo,
  pulse,
  bass,
  paper,
  kit,
  ink,
  film,
  poem,
  reed,
  taps,
  vault,
} from './ensemble.ts';

// VII • Three fronts. A low riff, a fugue with entrances getting closer,
// then the real weight of water. At the top every instrument is a brake.
export const { at, tone, play, chord } = movement(7);
const thud = (b: number, v: number, h = 36) => tone(pulse, b, h, 0.49, v, w(0.003));
const pad = (b: number, m: number, v: number) => tone(kit, b, 36 + m, 0.19, v, w(0.002));
function pedal(b: number, h: number, len: number, v: number, glide = 0) {
  return tone(bass, b, h, len, v, 0.004, [
    [0, 0.08],
    [0.09, 0],
    [0.62, 0.002],
    [1, glide],
  ]);
}
function bow(b: number, h: number, d: number, v: number) {
  return tone(cello, b, h, d, v, -0.039, [
    [0, -0.2],
    [0.11, -0.024],
    [0.57, 0.015],
    [0.95, -0.062],
  ]);
}
function cut(b: number, from: number, d: number, gain: number) {
  clip(paper, at(b), from, d, gain, 0.003, Math.min(0.08, d * 0.29));
}
const lead = [
  [0, 38, 1.42, 117],
  [1.55, 46, 0.59, 111],
  [2.29, 45, 0.75, 110],
  [3.06, 40, 0.29, 104],
  [3.53, 41, 1.21, 111],
  [5.09, 38, 0.58, 103],
  [6.54, 34, 0.81, 117],
  [7.46, 33, 0.44, 99],
  [8, 38, 0.91, 114],
  [9.45, 46, 0.72, 98],
  [10.28, 45, 0.7, 112],
  [11.04, 40, 0.34, 102],
  [11.56, 41, 0.76, 117],
  [13, 36, 0.96, 107],
  [14.42, 35, 0.34, 86],
  [15.05, 33, 0.69, 116],
];
lead.forEach(([b, h, d, v]) => {
  pedal(b, h, d, v, b === 13 ? -1.39 : 0);
  thud(b, v, b % 1 < 0.1 ? 36 : 43);
});
for (const [i, t] of [1.47, 2.92, 6.04, 9.5, 11.74, 14.02].entries()) {
  pad(t, i % 2 ? 1 : 11, 98 + w(7));
  pad(t + 0.175, 2, 69);
}
cut(3.99, 5.91, 0.84, -3);
cut(12.33, 2.38, 0.79, -1);
clip(reed, at(7), 1.418, 0.336, 1, 0.019, 0.128);
clip(reed, at(14.91), 3.71, 0.363, 2, 0.017, 0.165);
// A four-beat subject with the same minor sixth, followed by a
// countersubject attacking the spaces in the first line.
const subject = [
  [0, 62, 0.79, 105],
  [1.51, 70, 0.41, 93],
  [2.25, 69, 0.62, 99],
  [3, 64, 0.31, 79],
  [3.51, 65, 0.92, 95],
  [4.73, 67, 0.26, 77],
  [5.24, 65, 0.29, 82],
  [5.71, 64, 0.49, 88],
  [6.54, 60, 0.71, 86],
  [7.46, 62, 0.27, 76],
];
const counter = [
  [0, 50, 1.04, 84],
  [1.01, 57, 0.41, 81],
  [1.98, 55, 0.62, 87],
  [2.72, 53, 0.29, 62],
  [3.25, 52, 0.5, 75],
  [4, 48, 0.91, 86],
  [5.11, 53, 0.64, 77],
  [6.04, 55, 0.33, 70],
  [7.03, 49, 0.77, 98],
];
play(wire, subject, 16, -12, 1.15);
play(piano, subject, 20, 0, 1.02);
play(wire, counter, 24, 0, 0.99);
play(glass, subject, 24, 12, 0.72);
play(piano, counter, 28, 0, 0.93);
play(wind, subject, 28, -12, 1.12);
play(wire, subject, 32, 7, 1.05);
play(piano, subject, 34, 0, 1.02);
play(wind, counter, 36, 7, 0.97);
play(wire, counter, 40, 12, 0.9);
play(glass, subject.slice(0, 5), 40, 12, 0.74);
for (const [b, h, d, v] of [
  [16, 38, 3, 101],
  [19, 38, 0.81, 86],
  [20.98, 36, 1.76, 98],
  [23.5, 37, 0.46, 89],
  [24, 38, 1.72, 100],
  [27, 36, 1.54, 94],
  [29.27, 34, 1.13, 94],
  [31.3, 33, 0.53, 88],
  [32, 31, 2.59, 108],
  [35, 38, 1.61, 107],
  [37, 34, 1.24, 99],
  [39.24, 36, 0.54, 104],
  [40, 33, 2.97, 109],
  [44, 33, 2.4, 105],
])
  pedal(b, h, d, v);
for (let i = 0; i < 8; i++) {
  const b = 16 + 4 * i;
  thud(b, 109 + i * 2);
  thud(b + 1.51, 97, 43);
  if (i > 1) thud(b + 2.73, 99);
  if (i % 2 === 0) pad(b + 2, 1, 98);
  if (i > 3) pad(b + 0.72, 11, 82);
  for (let k = 0; k < (i % 3) + 2; k++)
    pad(b + 3.02 + k / (2 + (i % 3)), [3, 5, 8, 10][(k + i) % 4], 53 + 4 * i + w(9));
}
cut(34.1, 0.03, 2.39, 1);
cut(42.03, 6.17, 1.43, 2);
for (const [b, h, d, v] of [
  [36, 53, 3.3, 97],
  [39.84, 52, 2.71, 99],
  [43.02, 49, 2.12, 104],
  [45.17, 52, 1.46, 96],
])
  bow(b, h, d, v);
for (const [i, ch] of [
  [38, 45, 53, 64],
  [34, 46, 53, 62],
  [31, 43, 53, 58],
  [33, 45, 55, 61],
].entries()) {
  const b = 48 + i * 3;
  chord(piano, b, ch, 1.09, 93, 0.009);
  chord(
    halo,
    b,
    ch.slice(1).map((h) => h + 12),
    1.77,
    84,
    0.015,
  );
  pedal(b, ch[0], 1.29, 107);
  bow(b, ch[1] + 12, 1.89, 102);
  thud(b, 121);
  thud(b + 0.75, 93, 43);
  pad(b + 1.5, 1, 108);
}
// A single human intake interrupts the tutti. Let the last return die.
clip(breath, at(60), 9.14, 0.786, 4, 0.018, 0.181);
clip(breath, at(62.59), 8.377, 0.311, 6, 0.003, 0.054);

// Drops become a mass. Scrub through the document as the density rises.
// These are individually movable, faded edits, not a looped noise bed.
for (let i = 0; i < 82; i++) {
  const u = i / 81;
  const t = at(64 + 32 * (1 - (1 - u) ** 1.48)) + w(0.006);
  const duration = 0.146 - 0.086 * u + w(0.012);
  clip(
    water,
    t,
    [0.16, 1.24, 1.866, 3.47, 7.58, 10.47, 11.91][(i * 3 + Math.floor(i / 9)) % 7] + w(0.037),
    duration,
    1.7 - 3 * u + w(2),
    0.002,
    0.019,
  );
  if (i % 4 === 0) clip(poem, t + 0.073, 8.95 + u * 5.58, 0.11 + w(0.038), 1 + w(3), 0.006, 0.014);
}
for (let i = 0; i < 17; i++) pan(water, [[at(64 + 2 * i), (i % 2 ? -1 : 1) * (81 - i * 3.5)]]);
for (let i = 0; i < 12; i++) {
  const b = 64 + i * 2.25;
  pad(b, [1, 3, 8, 4, 0][i % 5], 65 + 3 * i);
  if (i >= 3) thud(b + 1.41, 73 + 3 * i, 43);
}
bend(
  film,
  at(66),
  0.19,
  11.5,
  at(87) - at(66),
  -1,
  [
    [0.35, 0.6],
    [0.78, 0.79],
  ],
  false,
  0.27,
  0.49,
);
clip(ink, at(72), 4.188, 4.5, -2, 0.47, 0.73);
cut(72, 5.91, 2.59, 1);
cut(83, 0.532, 1.68, 2);
for (const [b, h, d, v] of [
  [72, 38, 1.5, 97],
  [75, 38, 1.22, 95],
  [78, 34, 1.83, 101],
  [80, 33, 1.54, 102],
  [82.75, 32, 1.3, 104],
  [85, 31, 1.52, 106],
  [87.28, 30, 1, 109],
  [89, 29, 1.37, 113],
  [91, 28, 1.96, 115],
  [93, 27, 1.75, 114],
]) {
  pedal(b, h, d, v, -0.24);
  thud(b, 111);
}
for (let i = 0; i < 24; i++) {
  const b = 80 + (16 * i) / 24;
  const x = [62, 65, 69, 70, 76, 77, 81, 82][(i * 5 + Math.floor(i / 3)) % 8];
  tone(wire, b, x - 12, 0.37, 67 + i * 1.43);
  if (i % 3) tone(glass, b + 0.002, x, 0.53, 49 + i);
  if (i >= 12) pad(b + 0.27, 5, 74 + w(8));
}
// The tutti. Divide the choir into brass, pipe, cello and feedback.
// As the tempo falls away, the same one-beat interval becomes a yawn.
const harmony = [
  [38, 45, 53, 62, 70],
  [34, 41, 50, 58, 69],
  [31, 43, 50, 55, 64],
  [33, 45, 52, 61, 67],
  [34, 46, 53, 62, 69],
  [36, 43, 52, 60, 67],
  [38, 45, 53, 62, 65],
  [41, 48, 55, 64, 69],
  [43, 50, 58, 65, 70],
  [33, 45, 55, 61, 69],
];
for (let i = 0; i < harmony.length; i++) {
  const b = 96 + i * 4,
    ch = harmony[i];
  const peak = i < 6;
  const v = [101, 97, 98, 103, 105, 109, 111, 111, 99, 74][i];
  const spread = ch.slice(1);
  pedal(b, ch[0], peak ? 2.23 : 3.68, v, i === 6 ? -1.16 : 0);
  if (peak) pedal(b + 2.71, ch[0] + 12, 0.66, v * 0.84);
  chord(piano, b + 0.01, spread, peak ? 1.65 : 2.58, v * 0.91, 0.017);
  tone(halo, b, ch[3], 3.39, v * 0.87);
  bow(b, ch[2], 3.36, v * 0.98);
  if (i > 1)
    tone(wind, b + 0.12, ch[4], 2.69, v * 0.88, 0, [
      [0, -0.11],
      [0.12, 0, 17],
      [0.76, 0.026, 45],
      [1, -0.19, 21],
    ]);
  if (i < 8) {
    thud(b, 123);
    thud(b + 1.52, 99, 43);
    pad(b + 2, 1, i % 3 === 1 ? 48 : 78);
    thud(b + 2.75, 107);
    for (let j = 0; j < 4; j++) {
      tone(wire, b + j + 0.47, spread[(j + i) % 4], 0.57, v * 0.81);
      if (i < 6) pad(b + j + 0.26, [3, 8, 5, 2][(j + i * 3) % 4], 66 + w(14));
    }
  }
  if (i === 8) {
    thud(b, 115);
    pad(b + 1.5, 0, 99);
  }
  if (i % 2 === 0) tone(glass, b + 1.52, ch[4] + 12, 1.65, v * 0.7);
}
cut(96, 1.17, 1.79, -0.4);
cut(104, 5.87, 1.67, -1);
cut(112, 2.31, 2.02, 0.2);
cut(120, 0.07, 2.4, -1);
// One gesture continuing to move backwards against the deceleration.
bend(
  tape,
  at(116),
  0.05,
  9.21,
  at(137.3) - at(116),
  -2,
  [
    [0.22, 0.13],
    [0.5, 0.391],
    [0.75, 0.679],
  ],
  false,
  0.49,
  0.085,
);
clip(water, at(135), 0.043, 2.83, -1.6, 0.052, 0.69);
bend(breath, at(134), 3.16, 4.43, at(139.15) - at(134), -3, [], false, 0.043, 0.45);
tone(glass, 137.27, 50, 1.78, 107);
lane(piano, 'synth.morph', [
  [40, 1],
  [109, 7],
  [288, 9],
  [336, 19],
  [352, 43],
  [359, 69],
  [367, 7],
  [371, 43],
  [376, 95],
  [380, 84],
  [385, 52],
  [392, 4],
]);
lane(piano, 'synth.cutoff', [
  [337, 2379],
  [349, 4500],
  [362, 2870],
  [375, 6700],
  [382, 3020],
  [389, 945],
]);
lane(wind, 'synth.morph', [
  [338, 23],
  [366, 47],
  [377, 67],
  [389, 8],
]);
lane(wire, 'synth.fm', [
  [337, 1.18],
  [352, 2.34],
  [364, 1.45],
  [372, 3.12],
  [383, 1.26],
]);
lane(bass, 'synth.cutoff', [
  [336, 1870],
  [341, 894],
  [347, 429],
  [354, 973],
  [364, 224],
  [373, 2608],
  [383, 624],
  [389, 240],
]);
lane(bass, 'synth.fm', [
  [336, 2.8],
  [345, 1.3],
  [356, 1.9],
  [367, 0.37],
  [374, 2.32],
  [384, 0.55],
]);
level(bass, [
  [336, 1],
  [345, -1],
  [354, -2.1],
  [365, 0.2],
  [373, -1.6],
  [380, -0.9],
  [387, -2.6],
]);
level(kit, [
  [0, 0],
  [333, 0],
  [352, -1],
  [377, -2],
]);
level(piano, [
  [337, 0.3],
  [348, -0.4],
  [355, -0.95],
  [373, -2.7],
  [381, -3.1],
  [389, -2],
]);
level(glass, [
  [336, -0.7],
  [360, -1.5],
  [372, -3],
  [381, -1.27],
  [388, 0.7],
]);
level(wind, [
  [336, -1.4],
  [349, 1],
  [367, 0.1],
  [378, 0.36],
  [387, -1.3],
]);
level(wire, [
  [336, 1.1],
  [349, 0.1],
  [367, -1.2],
  [373, -2.6],
  [382, -1.2],
]);
level(cello, [
  [336, -1.6],
  [356, -0.4],
  [373, -1],
  [385, 0.7],
]);
level(halo, [
  [336, -1.7],
  [358, -0.8],
  [370, -2.1],
  [381, -1],
]);
level(vault, [
  [337, -3],
  [354, -0.7],
  [358, -13],
  [364, -5],
  [377, 0.16],
  [385, 1],
  [391, -3.3],
]);
level(taps, [
  [336, -3],
  [355, -1],
  [358, -20],
  [365, 1.3],
  [373, -2.1],
  [388, -0.2],
]);
lane(taps, 'fx.feedback', [
  [285, 21],
  [301, 37],
  [333, 22],
  [357, 28],
  [364, 49],
  [379, 37],
  [388, 61],
  [391, 21],
]);

// The surface keeps moving after the bass has slowed. Offset the
// second cloud by the complement of the first so it flows *through*
// the chords. Lower the close-miked paper and leave a high ring.
for (let j = 0; j < 31; j++) {
  const u = j / 30;
  const b = 96.17 + 27.3 * (0.72 * u * u + 0.28 * u);
  clip(
    water,
    at(b),
    [2.27, 1.28, 3.49, 8.54, 10.36][j % 5] + w(0.052),
    0.103 + u * 0.22,
    -4 + 1.3 * u + w(2),
    0.013,
    0.042,
  );
}
pan(water, [
  [at(99), -44],
  [at(108), 71],
  [at(115), -68],
  [at(122), 60],
  [at(128), 5],
]);
for (let i = 0; i < 9; i++) {
  const [b, h, d, v] = [
    [95.5, 74, 4.76, 71],
    [98.81, 76, 5.3, 68],
    [102.72, 77, 6.11, 65],
    [105.82, 79, 8.27, 65],
    [109.26, 81, 7.56, 62],
    [114.94, 82, 5.52, 69],
    [119.77, 81, 6, 71],
    [124.08, 76, 6.85, 69],
    [129.6, 77, 5.49, 57],
  ][i];
  tone(halo, b, h, d, v, 0, [
    [0, 0.057],
    [0.4, -0.032],
    [1, 0.025],
  ]);
}
bend(reed, at(109), 7.51, 4.94, at(130) - at(109), -6, [[0.59, 0.46]], false, 1.06, 1.34);
level(paper, [
  [0, -5],
  [342, -5],
  [373, -6.4],
  [377, -9.1],
  [387, -12],
]);
