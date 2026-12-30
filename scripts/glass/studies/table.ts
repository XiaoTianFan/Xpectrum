import { w, clip, bend } from '../score.ts';
import { paper, kit, pulse, bass, water, taps, engine } from '../ensemble.ts';
import { table, fog, rush, wall, tap } from '../objects.ts';
import { variation, local, route, hz, ride, printed } from '../form.ts';

// III · Two people at a kitchen table. One counts by thirteen. The
// other starts late, rushes the answers and eventually steals a beat.
// The two keys on the far ends of the one-shots are a breath and a rim.
const { at, tone } = variation(3);
const draw = local(at),
  send = route(wall);
const hand = (b: number, j: number, v: number) => tap(at(b) + w(0.004), j, v + w(4));
const pulseAt = (b: number, h: number, v: number) => tone(pulse, b, h, 0.37, v, w(0.003));
for (const [b, key, v] of [
  [0, 0, 105],
  [0.74, 1, 73],
  [1.51, 3, 94],
  [2.24, 1, 69],
  [2.75, 2, 74],
  [3.27, 0, 95],
  [4.05, 1, 82],
  [4.76, 3, 98],
  [5.32, 2, 73],
  [5.76, 10, 67],
  [6.12, 1, 58],
  [6.51, 0, 110],
  [7.31, 8, 74],
  [8.01, 3, 85],
  [8.55, 9, 61],
  [9.14, 2, 86],
  [9.77, 0, 99],
  [10.39, 10, 84],
  [10.72, 1, 63],
  [11.16, 8, 71],
  [11.75, 3, 87],
  [12.51, 1, 69],
  [12.97, 0, 101],
  [13.84, 11, 58],
  [14.17, 11, 51],
  [14.54, 1, 86],
  [15.03, 3, 71],
  [15.17, 1, 51],
  [15.76, 3, 88],
])
  hand(b, key, v);
for (const b of [1.93, 4.67, 7.26, 9.7, 12.08, 13.98, 15.13])
  clip(paper, at(b) + 0.021, 6.03 + (b % 2) * 0.35, 0.227, -2, 0.009, 0.036);
draw(paper, 'pan', [
  [0, 28],
  [7, 56],
  [13, 26],
  [18, -30],
  [36, -60],
  [44, 32],
  [67, -16],
  [74, 15],
]);
draw(table, 'pan', [
  [0, -41],
  [8, -66],
  [13, -38],
  [16, 28],
  [27, 58],
  [31, 0],
  [37, -31],
  [43, -52],
  [55, 46],
  [69, -31],
  [75, 0],
]);
clip(rush, at(15.77), 1.64, 3.27, -2, 0.1, 0.035);
clip(rush, at(21.51), 4.29, 2.88, 1, 0.02, 0.05);
for (const [i, pos] of [26.45, 27.58, 28.5, 29.28, 29.91, 30.52, 31.07, 31.5].entries())
  clip(rush, at(pos), [1.786, 2.26, 3.78][i % 3], 0.268 - i * 0.014, 1 - i * 0.4, 0.013, 0.035);
draw(rush, send, [
  [16, -21],
  [21, -9],
  [25, -18],
  [27, -7],
  [31, -14],
]);
draw(rush, 'pan', [
  [15, 6],
  [21, -28],
  [23, 32],
  [26, -16],
  [28, 42],
  [30, -37],
  [32, 3],
]);
for (const [b, j, v] of [
  [16, 2, 97],
  [17.59, 0, 80],
  [19, 0, 102],
  [20.49, 2, 87],
  [22, 1, 98],
  [23, 3, 84],
  [23.76, 1, 64],
  [24.1, 0, 98],
  [25.91, 1, 83],
  [27, 0, 95],
  [28.53, 3, 87],
  [29.13, 1, 65],
  [30.32, 0, 81],
  [31.02, 2, 80],
])
  hand(b, j, v);
for (const b of [15.9, 19.02, 22.1, 24.4, 27.1, 29.32, 30.2, 31.1]) pulseAt(b, 36, 99);
for (const [b, h, d, v] of [
  [16.02, 38, 2.13, 96],
  [19.37, 46, 1.2, 82],
  [22.05, 45, 1.57, 89],
  [24.47, 40, 2.12, 90],
  [27.1, 41, 4.21, 104],
])
  tone(bass, b, h, d, v, 0.017, [
    [0, 0.085],
    [0.14, 0],
    [0.7, -0.04],
    [1, -1.5],
  ]);
draw(table, send, [
  [0, -26],
  [7, -18],
  [13, -11],
  [16, -17],
  [23, -18],
  [29, -12],
  [32, -8],
  [47, -17],
  [53, -14],
  [62, -24],
  [71, -11],
  [75, -23],
]);
draw(wall, 'gain', [
  [0, -2.9],
  [24, -2],
  [47, -1.5],
  [59, -3.2],
  [75, -2.5],
]);
draw(wall, 'fx.ringTime', [
  [0, 0.16],
  [9, 0.32],
  [15, 2.51],
  [18, 0.24],
  [27, 0.78],
  [32, 0.31],
  [44, 0.18],
  [54, 0.8],
  [62, 0.3],
  [72, 0.21],
  [75, 2.25],
]);
draw(wall, 'fx.tuneHz', [
  [0, hz(62)],
  [9, hz(62)],
  [13, hz(50)],
  [16, hz(50)],
  [19, hz(58)],
  [22, hz(57)],
  [24.5, hz(52)],
  [27, hz(53)],
  [32, hz(38)],
  [42, hz(46)],
  [48, hz(45)],
  [55, hz(64)],
  [62, hz(65)],
  [71, hz(53)],
  [75, hz(38)],
]);
draw(wall, 'fx.absorption', [
  [0, 71],
  [19, 9],
  [29, 84],
  [44, 40],
  [67, 26],
  [75, 86],
]);
draw(table, 'sampler.tune', [
  [0, -5],
  [5, -4],
  [11, 0],
  [16, 5],
  [24, -6],
  [32, -3],
  [36, -5],
  [43, 1],
  [47, 0],
  [54, 0],
  [62, 7],
  [70, -7],
  [75, -2],
]);
draw(table, route(taps), [
  [0, -42],
  [11, -35],
  [15, -22],
  [18, -49],
  [39, -29],
  [49, -19],
  [62, -28],
  [74, -20],
]);
// The fast surface is a hocket. Successive phrases are 5, 5, 3 and 3
// quarter beats long. Split individual attacks across paper and glass
// then start leaving out the first half of a pair.
const groups = [5, 5, 3, 3, 5, 5, 3, 3, 5, 3, 4];
let b = 32;
for (const [i, size] of groups.entries()) {
  const kick = [0, 1.74, 3, 4.49];
  for (const x of kick) if (x < size - 0.23 && !(x === 0 && [2, 5, 7].includes(i))) pulseAt(b + x, 36, 105 + w(10));
  if (i !== 3 && i !== 7) {
    const h = [38, 41, 40, 38, 34, 33, 36, 29, 38, 33, 37][i];
    tone(bass, b + (i % 2 ? 0.47 : 0), h, size * 0.55, 86 + w(11), 0.012, [
      [0, 0.22],
      [0.12, 0.02],
      [0.78, 0.01],
      [1, -0.54],
    ]);
  }
  for (let k = 0; k < 2 * size; k++) {
    if ((k + i * 2) % 5 === 3 || (k === 0 && i > 6)) continue;
    const pos = b + k * 0.5 + (k % 2 ? 0.049 : 0);
    const key = [2, 8, 1, 5, 3, 4, 9, 0, 1, 11][(i * 2 + k) % 10];
    const v = (k % 4 === 0 ? 93 : 68) + w(7);
    if ((k + i) % 3 !== 1) hand(pos, key, v);
    else tone(kit, pos, 36 + key, 0.16, v, 0.008);
    if ((k + 2 * i) % 5 === 1) tone(kit, pos + 0.23, 36 + ((key + 3) % 12), 0.11, 60, w(0.007));
    if (k === 3 && i > 3) pulseAt(pos + 0.27, 44, 83);
  }
  if ([0, 2, 5, 6, 9].includes(i)) clip(paper, at(b + size - 1.18), [5.16, 0.87, 6.21][i % 3], 0.541, 1, 0.006, 0.041);
  b += size;
}
clip(fog, at(47.96), 0.18, 1.63, -2.4, 0.05, 0.14);
bend(rush, at(53.27), 2.234, 0.607, at(57.82) - at(53.27), 0, [[0.41, 0.16]], false, 0.013, 0.21);
clip(water, at(66.51), 0.2, 0.92, 1, 0.008, 0.21);
draw(bass, 'synth.cutoff', [
  [13, 154],
  [26, 425],
  [31, 1200],
  [34, 315],
  [45, 972],
  [50, 129],
  [64, 440],
  [71, 712],
  [75, 183],
]);
draw(bass, 'gain', [
  [13, 1.1],
  [27, 0.1],
  [32, 1],
  [45, 2.1],
  [51, 0.1],
  [64, 1.9],
  [73, 0.3],
]);
draw(kit, 'sampler.cutoff', [
  [0, 9400],
  [24, 2300],
  [39, 3750],
  [54, 9600],
  [71, 3400],
  [75, 8350],
]);
draw(table, 'sampler.cutoff', [
  [0, 8400],
  [9, 10500],
  [27, 7400],
  [34, 3250],
  [46, 8300],
  [66, 15700],
  [75, 8700],
]);
draw(table, 'gain', [
  [0, -0.72],
  [13, -1.7],
  [16, -1.57],
  [29, -0.57],
  [34, -1.33],
  [53, 0.34],
  [70, -1.4],
  [75, 0.1],
]);

// As the two hands trade sides, keep the skin drum and piston central.
// Leave headroom for the last accented unison in the old engine.
draw(kit, 'pan', [
  [29, -8],
  [34, 34],
  [42, 62],
  [45, 21],
  [54, -50],
  [65, 39],
  [68, 51],
  [74, 4],
]);
ride(engine, 'gain', [
  [printed(158.11), 0],
  [printed(158.91), -1.56],
  [printed(159.32), -1.23],
  [printed(159.86), 0],
]);
