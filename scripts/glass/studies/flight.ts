import { w, clip } from '../score.ts';
import { cello, piano, felt, glass, wire, wind, vault, taps, paper, pulse, kit, chamber } from '../ensemble.ts';
import { tap, speak, low, fog, table, wall, rain } from '../objects.ts';
import { variation, local, route, hz } from '../form.ts';

// VI · A canon across a room. Wind and glass leave their attacks on
// opposite sides, each completing an otherwise unplayable single line.
// As the bar slows down, the gesture doubles, then triples in speed.
const { at, tone, play, chord } = variation(6);
const draw = local(at),
  room = route(vault);
const subject = [
  [0, 50, 1.15, 91],
  [1.51, 58, 0.43, 83],
  [2.01, 57, 0.81, 87],
  [3.22, 52, 0.51, 77],
  [4, 53, 0.82, 84],
  [5.05, 57, 0.32, 66],
  [5.49, 60, 0.36, 71],
  [6.19, 62, 1.12, 87],
];
const answer = [
  [0, 69, 0.62, 86],
  [0.76, 61, 0.35, 73],
  [1.21, 62, 0.71, 84],
  [2.16, 67, 0.48, 73],
  [2.96, 65, 0.58, 84],
  [4.01, 64, 0.52, 75],
  [4.76, 62, 0.61, 78],
  [5.82, 58, 1.09, 82],
];
for (const [i, [b, k, scale]] of [
  [0, 0, 1],
  [6, 0, 0.84],
  [11, 5, 1],
  [16, -5, 0.75],
  [21, 7, 0.57],
].entries()) {
  const line = i % 2 ? answer : subject;
  for (const [j, [x, h, d, v]] of line.entries()) {
    const beat = b + x * scale;
    const p = h + k - (i === 3 && j === 3 ? 1 : 0);
    const voice = (i + j) % 2 ? cello : low;
    speak(voice, at(beat) + w(0.01), p - (i % 2 ? 12 : 0), at(beat + d * scale) - at(beat), v, i % 2 ? 0.08 : -0.09);
    if (i || j === 7)
      tone((j + i) % 3 ? wire : glass, beat + 0.49 * scale, p + (i % 2 ? 0 : 12), 0.29, v * 0.83, w(0.007));
  }
}
for (const [i, notes] of [
  [38, 53, 64],
  [34, 45, 53],
  [33, 49, 57],
  [31, 50, 58],
  [36, 48, 55],
  [33, 49, 58],
].entries()) {
  const b = 4 * i;
  chord(piano, b + 0.1, notes, 2.2, 61 + i * 2, 0.017);
  tone(felt, b + 2.43, notes[1] + 12, 0.84, 65 + i * 3);
  tap(at(b + 3.28), [3, 1, 2, 8, 2, 0][i], 68 + i * 3);
}
draw(low, 'pan', [
  [0, -42],
  [12, -19],
  [23, -41],
  [44, -16],
  [56, -26],
  [76, 5],
]);
draw(cello, 'pan', [
  [0, 39],
  [14, 26],
  [24, 43],
  [41, 13],
  [53, 7],
  [75, 19],
]);
draw(wire, 'pan', [
  [0, 22],
  [6, -23],
  [12, 37],
  [18, -36],
  [24, 51],
  [27, -51],
  [30, 48],
  [33, -44],
  [37, 38],
  [43, -29],
  [49, -16],
  [60, 16],
  [82, -29],
]);
draw(glass, 'pan', [
  [0, -32],
  [10, 39],
  [20, -47],
  [24, -57],
  [30, 35],
  [40, -7],
  [48, 42],
  [80, -24],
]);
draw(wire, 'synth.fm', [
  [0, 1.1],
  [20, 2.6],
  [28, 5.7],
  [36, 2.1],
  [43, 6.1],
  [52, 1.6],
  [66, 4.3],
  [84, 2.3],
]);
draw(wire, 'synth.ratio', [
  [0, 1.98],
  [14, 2.31],
  [24, 3.7],
  [32, 2.54],
  [42, 1.5],
  [52, 1.98],
  [76, 2.56],
  [86, 3.1],
]);
draw(wire, 'gain', [
  [0, 1.6],
  [14, 1],
  [24, 0.57],
  [32, -0.73],
  [41, 0.8],
  [50, 0.37],
  [71, 1],
  [85, 0.18],
]);
draw(wire, route(taps), [
  [0, -18],
  [14, -22],
  [22, -11],
  [32, -16],
  [43, -7],
  [50, -24],
  [77, -14],
]);
draw(chamber, room, [
  [0, -15],
  [20, -21],
  [28, -12],
  [35, -7],
  [47, -13],
  [56, -18],
  [76, -14],
  [86, -11],
]);
// At the bottom of the curve, a wheel of thirteen against a wheel
// of five. Shrink the gaps, then let the plucked notes go on alone.
const wheel = [74, 82, 81, 76, 77, 69, 72, 76, 74, 65, 64, 58, 57];
for (let i = 0; i < 61; i++) {
  const u = i / 61,
    b = 24 + 18 * (1 - (1 - u) ** 1.24);
  const j = i % 13,
    pitch = wheel[j] + [0, -5, 0, 3, 0][Math.floor(i / 13)];
  const key = i % 5;
  if (!(i > 42 && key === 1))
    tone(i % 3 === 2 ? felt : wire, b, pitch, 0.3 + (i % 4) * 0.096, (key ? 69 : 92) + w(6), w(0.005));
  if (j === 1 || j === 8) tone(glass, b + 0.026, pitch + (j === 1 ? 0 : 12), 0.89, 70);
  if (i < 45 && key === 0) tap(at(b - 0.01), [1, 0, 2, 9, 3][Math.floor(i / 5) % 5], 87);
  if (i % 13 === 0) tone(piano, b, [38, 36, 34, 31, 33][Math.floor(i / 13)], 2.34, 80);
}
clip(fog, at(41.63), 0.09, 2.12, -3, 0.03, 0.43);
for (const [b, h, d, v] of [
  [41.78, 55, 1.8, 86],
  [44.21, 52, 0.62, 72],
  [45.12, 53, 2.11, 83],
  [47.41, 50, 1.1, 82],
]) {
  tone(wind, b, h + 12, d, v, -0.031);
  tone(cello, b + 0.56, h, d * 0.9, v);
}
// The air left after the wheel stops becomes a dance in three unequal
// strides. Move the bowing accent repeatedly across the barline.
const roots = [38, 36, 34, 31, 29, 33, 38, 40, 41, 45];
const high = [
  [62, 70, 69, 64, 65],
  [67, 64, 62, 60, 57],
  [58, 65, 64, 62, 60],
  [55, 62, 65, 69, 70],
  [69, 72, 77, 76, 72],
  [73, 69, 65, 64, 61],
  [62, 64, 69, 70, 74],
  [76, 73, 69, 67, 64],
  [65, 69, 70, 72, 77],
  [76, 73, 70, 69, 64],
];
for (let i = 0; i < 10; i++) {
  const b = 48 + i * 4,
    root = roots[i];
  const rhythm = [
    [0, 0.82, 1.5, 2, 3.25],
    [0, 0.47, 1.51, 2.23, 3.52],
    [0.47, 1.02, 1.5, 2.5, 3.02],
  ][i % 3];
  const notes = high[i];
  const strong = [0, 3, 1, 2, 4, 0, 2, 3, 1, 0][i];
  const weight = [0.92, 0.93, 0.84, 0.83, 0.88, 0.98, 1.02, 1.04, 1.07, 1][i];
  tone(piano, b, root, 1.63, 78 * weight);
  tone(cello, b + 0.08, root + 12, i % 2 ? 1.41 : 0.97, 86 * weight, -0.042);
  if (i < 8) speak(low, at(b + 2.28), root + 12, (at(b + 3.8) - at(b + 2.28)) * 0.81, 83 * weight, -0.17);
  notes.forEach((h, j) => {
    if (i === 9 && j === 4) return;
    const t = b + rhythm[j];
    const v = weight * (strong === j ? 98 : 73 + w(7));
    tone((i + j) % 3 === 0 ? wire : felt, t, h, 0.56 + w(0.09), v, w(0.009));
    if (j === strong || (i > 6 && j === 2)) tone(wind, t, h, 0.56, v, -0.033);
    if (i > 3 && j === 4) tone(glass, t + 0.15, h + 12, 0.45, 61);
  });
  if (i > 1) tone(kit, b + 1.47, 39 + (i % 6), 0.16, 74);
  if (i >= 5) tone(pulse, b + (i % 2 ? 1.41 : 0), 36, 0.58, 91 + i);
  if (i !== 8) tap(at(b + 2.98), [1, 2, 3, 0, 9][i % 5], 78 + w(7));
}
for (const [b, from] of [
  [63, 0.4],
  [72.55, 6.41],
  [77.16, 2.16],
  [82.26, 8.73],
  [85.38, 4.06],
])
  clip(paper, at(b), from, 0.49, 0.8, 0.002, 0.038);
clip(rain, at(75.1), 2.76, 5.59, -0.5, 1.6, 0.25);
draw(rain, route(wall), [
  [75, -18],
  [79, -6],
  [85, -16],
  [87, -33],
]);
draw(table, 'gain', [
  [0, -0.36],
  [14, -0.66],
  [22, -1.72],
  [36, -1.79],
  [43, -0.74],
  [72, -0.36],
]);
draw(table, route(wall), [
  [18, -19],
  [31, -12],
  [41, -17],
  [62, -18],
  [81, -10],
]);
draw(wall, 'fx.tuneHz', [
  [18, hz(50)],
  [32, hz(57)],
  [41, hz(58)],
  [60, hz(65)],
  [75, hz(57)],
  [86, hz(50)],
]);
draw(wall, 'fx.ringTime', [
  [18, 0.17],
  [29, 1.6],
  [41, 0.72],
  [63, 0.3],
  [81, 0.7],
  [86, 1.8],
]);
draw(wall, 'gain', [
  [17, -3.5],
  [36, -1.5],
  [65, -3],
  [86, -6],
]);
draw(felt, 'sampler.cutoff', [
  [0, 4200],
  [23, 5900],
  [36, 9300],
  [41, 16240],
  [47, 2410],
  [81, 10900],
]);
draw(wind, 'synth.morph', [
  [39, 62],
  [47, 31],
  [60, 4],
  [77, 17],
  [87, 51],
]);
draw(taps, 'gain', [
  [0, -7],
  [24, -6],
  [39, -0.77],
  [48, -6],
  [56, -9],
  [81, -2],
  [87, -9],
]);
