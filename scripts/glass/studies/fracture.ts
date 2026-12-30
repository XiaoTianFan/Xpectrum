import { bend, clip, n, w, gesture } from '../score.ts';
import { breath, glass, pulse, bass, kit, wire, water, vault, taps, engine } from '../ensemble.ts';
import { shards, wall, table, rim, rain, rush, low, tap, speak } from '../objects.ts';
import { variation, local, hz, route, fall } from '../form.ts';

// VII. The fifth orchestral chord should be the tonic. It breaks.
// The first fall lasts a second. The last fall takes just over a minute.
const { sec: s, at, tone } = variation(7);
const draw = local(s);
const send = route(wall);
tap(s(-0.453), 6, 76, 0.43);
n(pulse, s(-0.009), 36, 0.41, 118);
clip(shards, s(-0.029), 0, 1.712, 5.8, 0.003, 0.152);
draw(shards, route(vault), [
  [-0.12, -28],
  [1.3, -26],
  [3, -8],
  [14, -12],
  [22, -6],
  [38, -13],
  [52, -17],
  [58, -9],
  [62, -21],
]);
// At 6.74x the 3142 Hz ringing of the first fragment becomes a B flat.
bend(shards, s(3.46), 0, 1.52, 10.245, 3.6, [], false, 0.009, 0.55);
bend(rush, s(1.83), 0.183, 1.198, 2.09, -3.7, [[0.51, 0.27]], false, 0.16, 0.29);
draw(shards, 'pan', [
  [0, -1],
  [1.45, 12],
  [3.54, -47],
  [5.21, -25],
  [7.49, 53],
  [10.79, 14],
  [14.8, -50],
  [18, 54],
  [23, -39],
  [27, -19],
  [30, 49],
  [34, -12],
  [41, -34],
  [46, 57],
  [51, 0],
  [57, -42],
  [60, 33],
  [64, 3],
]);
draw(shards, 'fx.highpass', [
  [-0.13, 174],
  [2.87, 121],
  [3.46, 72],
  [11, 96],
  [16, 61],
  [30, 93],
  [45, 129],
  [57, 164],
  [63, 288],
]);
draw(shards, 'fx.midHz', [
  [0, 3260],
  [2.8, 2865],
  [3.45, 1292],
  [10, 885],
  [18, 1275],
  [22, 804],
  [36, 3118],
  [49, 1843],
  [61, 3522],
]);
draw(shards, send, [
  [-0.13, -9],
  [0.07, -18],
  [1.1, -27],
  [3.46, -19],
  [4.85, -15],
  [7.12, -19],
  [9, -11],
  [11, -8],
  [14, -17],
  [18.23, -12],
  [23, -22],
  [31, -13],
  [38, -9],
  [41, -21],
  [47, -14],
  [53, -17],
  [62, -12],
]);
// Peaks in the first shatter, read off a 5ms energy envelope. Two hands
// pick out the same unequal rhythm, first in time with the stretched
// original, then enlarged again, then played backwards in the fast part.
const pitches = [46, 45, 40, 41, 38, 34, 33, 38, 40, 41, 46];
for (const [i, x] of fall.entries()) {
  const start = s(3.731 + 6.74 * x);
  if (i < 6) speak(low, start + 0.026, pitches[i] + 12, [0.69, 1.34, 0.44, 0.42, 0.57, 0.49][i], 71 - i * 3, -0.23);
  else tap(start, i % 2 ? 3 : 2, 82 - 3 * i);
}
n(
  rim,
  s(5.42),
  70,
  6.33,
  69,
  gesture([
    [0, 0.012],
    [0.62, 0.014],
    [0.84, -0.045],
    [1, -1.01],
  ]),
);
// A bent, hollow remnant. A second and a third impact sound across the
// stage. The interior partials bend while another voice holds still.
bend(
  shards,
  s(14.41),
  2.501,
  1.87,
  7.88,
  4.8,
  [
    [0.14, 0.23],
    [0.55, 0.71],
  ],
  false,
  0.004,
  0.52,
);
bend(
  shards,
  s(23.26),
  5.078,
  1.79,
  9.22,
  4.7,
  [
    [0.11, 0.036],
    [0.29, 0.26],
    [0.6, 0.697],
  ],
  false,
  0.005,
  0.83,
);
bend(
  breath,
  s(16.08),
  8.265,
  1.95,
  10.09,
  -2.5,
  [
    [0.42, 0.57],
    [0.65, 0.842],
  ],
  false,
  0.448,
  1.38,
);
for (const [i, x] of fall.entries()) {
  const start = s(12.35 + x * 17.1);
  const h = pitches[i];
  if (i < 6 || i % 2) n(glass, start, h + 24, 1.85, 78 + w(8));
  if (i > 2) tap(start + 0.03, [0, 1, 11, 4, 0, 9, 11, 7][i - 3], 73 + w(9), 0.39);
  if (i === 0 || i === 2 || i === 5 || i === 8) n(rim, start - 0.21, h + 24, 5.36, 59 + w(6));
}
speak(low, s(16.67), 45, 2.89, 81, 0.33, -0.047);
speak(low, s(20.36), 40, 2.3, 84, 0.18, -0.47);
speak(low, s(23.53), 41, 2.63, 90, -0.39, 0.018);
speak(low, s(26.25), 38, 4.45, 86, 0.16, -0.11);
draw(rim, 'pan', [
  [4, 37],
  [10, 21],
  [17, -26],
  [21, -9],
  [27, 38],
  [35, -4],
]);
draw(low, 'sampler.cutoff', [
  [3.6, 3081],
  [7, 1251],
  [13, 761],
  [21, 931],
  [27, 3650],
  [31, 465],
]);
draw(low, 'gain', [
  [3.6, -2.2],
  [12, -4.6],
  [18, -1],
  [23, 0.81],
  [28, 1.72],
  [32, -7],
]);
draw(rim, route(taps), [
  [6, -42],
  [12, -25],
  [18, -16],
  [24, -13],
  [31, -33],
]);
draw(breath, send, [
  [16, -13],
  [22, -10],
  [23.3, -21],
  [25, -7],
  [27, -26],
]);
draw(glass, send, [
  [12, -21],
  [19, -16],
  [24, -20],
  [28, -11],
  [33, -19],
  [36, -22],
]);

// The broken envelope comes back as a clock. Subdivide successive
// spells of rain into shorter groups. The bass reassembles the pitches.
bend(
  rain,
  s(29.46),
  0.21,
  7.89,
  12.58,
  1.3,
  [
    [0.25, 0.42],
    [0.58, 0.74],
  ],
  false,
  2.28,
  0.52,
);
clip(rain, s(42.4), 6.19, 7.68, 1.1, 0.16, 0.45);
bend(
  rain,
  s(50.1),
  1.4,
  12.37,
  12.95,
  -0.5,
  [
    [0.44, 0.29],
    [0.73, 0.73],
  ],
  false,
  0.077,
  0.84,
);
const cycle = [7, 6, 5, 4, 3, 2.5, 4, 3, 2.5, 2, 3, 2, 2, 1.5];
let beat = 40;
for (const [i, d] of cycle.entries()) {
  const h = [34, 33, 38, 29, 28, 33, 34, 38, 36, 32, 33, 40, 41, 38][i];
  const density = i < 2 ? 6 : i < 7 ? 8 : i < 11 ? 7 : 5;
  for (let j = 0; j < density; j++) {
    const b = beat + d * (1 - fall[10 - j] / 1.45);
    if ((i * 3 + j) % 7 === 6) continue;
    const moment = at(b) + w(0.004);
    const vel = 66 + i * 2 - j * 2 + w(7);
    const pattern = i < 3 ? [4, 1, 5, 0, 6, 3, 7, 8] : i < 8 ? [2, 9, 3, 4, 5, 1, 11, 0] : [4, 9, 6, 7, 1, 0, 5, 3];
    const key = pattern[(j + 3 * i) % 8];
    if ((i + j) % 3 !== 0) tap(moment, key, vel, 0.18 + w(0.039));
    else n(kit, moment, 36 + ((key * 3 + i) % 12), 0.102, vel);
    if (i > 3 && j % 3 === i % 3) tone(wire, b, pitches[10 - j] + 12 + (i % 2 ? 12 : 0), 0.3, vel);
  }
  if (i > 0) {
    tone(pulse, beat, 36, 0.67, 85 + 2.4 * i);
    if (i >= 4 && i % 3 !== 0) tone(pulse, beat + d * 0.635, 43, 0.43, 72 + i * 2);
  }
  if (i > 1)
    tone(bass, beat, h, d * (i % 3 === 0 ? 0.84 : 0.46), 92 + i * 1.69, 0, [
      [0, 0.15],
      [0.19, 0.01],
      [0.66, 0],
      [1, -0.36],
    ]);
  beat += d;
}
// Short cuts gradually escape from the clock, then meet it at the gulp.
for (const [i, x] of [
  37.56, 40.29, 42.518, 43.34, 45.42, 48, 50.05, 53.88, 54.94, 56.41, 57.6, 58.38, 59.41, 60.18, 60.64, 60.95, 61.21,
  61.46, 61.68, 61.83, 61.97,
].entries()) {
  const off = [2.795, 5.226, 0.151, 0.485, 5.065, 2.501, 3.019][(i * 3) % 7];
  const d = 0.34 - 0.0103 * i;
  clip(shards, s(x), off, d, (off === 3.019 ? 5 : 0) + w(1.4), 0.004, 0.034);
}
bend(
  rush,
  s(48.92),
  1.09,
  6.65,
  13.93,
  -2.5,
  [
    [0.32, 0.58],
    [0.63, 0.81],
  ],
  false,
  0.65,
  0.27,
);
draw(rush, 'pan', [
  [2, 23],
  [3, -15],
  [48, -34],
  [55, 47],
  [58, 5],
  [61, -22],
  [63, 3],
]);
draw(rush, send, [
  [48, -11],
  [54, -6],
  [59, -18],
  [62, -32],
]);
draw(rain, send, [
  [29, -42],
  [33, -11],
  [38, -16],
  [43, -19],
  [47, -12],
  [53, -24],
  [59, -16],
  [62, -26],
]);
draw(rain, 'fx.lowpass', [
  [29, 1080],
  [35, 2680],
  [42, 4620],
  [46, 2240],
  [52, 9510],
  [59, 12500],
  [63, 1860],
]);
draw(table, 'sampler.cutoff', [
  [15, 7700],
  [24, 4600],
  [32, 6800],
  [40, 3800],
  [47, 8200],
  [52, 4600],
  [59, 12500],
  [62, 7800],
]);
draw(table, 'gain', [
  [15, -0.57],
  [21, -2],
  [28, -1.61],
  [32, 0.18],
  [43, -0.57],
  [58, -0.41],
]);
draw(table, 'sampler.tune', [
  [15, -14],
  [26, -11],
  [34, -5],
  [40, -3],
  [49, 2],
  [54, -3],
  [60, 4],
  [62, -3],
]);
draw(table, send, [
  [11, -24],
  [21, -10],
  [33, -15],
  [40, -20],
  [48, -14],
  [56, -19],
  [62, -29],
]);
draw(table, 'pan', [
  [31, -18],
  [37, 30],
  [41, -59],
  [46, 17],
  [49, -26],
  [52, 56],
  [56, -28],
  [59, 32],
  [62, 5],
]);
draw(bass, 'synth.cutoff', [
  [33, 154],
  [39, 183],
  [49, 982],
  [52, 231],
  [59, 1738],
  [61, 294],
  [62, 112],
]);
draw(engine, 'gain', [
  [36, 0.19],
  [41, 0.79],
  [49, 0.6],
  [57, -0.47],
  [60, 0.17],
  [62, -1.46],
]);
draw(wall, 'fx.ringTime', [
  [-0.2, 2.25],
  [2.47, 3.92],
  [4, 1.53],
  [9, 5.7],
  [15, 6.6],
  [22, 7.71],
  [27, 5.47],
  [34, 2.34],
  [39, 0.81],
  [46, 1.32],
  [52, 0.32],
  [56, 0.23],
  [61, 1.11],
  [64, 0.57],
]);
draw(wall, 'fx.tuneHz', [
  [-0.17, hz(50)],
  [0.18, hz(50)],
  [1.32, hz(38)],
  [3.58, hz(46)],
  [5.09, hz(46)],
  [8.02, hz(45)],
  [11.93, hz(45)],
  [15, hz(40)],
  [19.12, hz(40)],
  [21.06, hz(41)],
  [22, hz(41)],
  [23.52, hz(53)],
  [25, hz(53)],
  [27, hz(38)],
  [31.12, hz(38)],
  [36, hz(46)],
  [39, hz(45)],
  [43, hz(40)],
  [45, hz(41)],
  [49, hz(38)],
  [52, hz(50)],
  [55, hz(53)],
  [58, hz(58)],
  [60.5, hz(62)],
  [62, hz(81)],
  [63, hz(50)],
]);
draw(wall, 'fx.absorption', [
  [-0.12, 15],
  [7, 4],
  [12, 33],
  [23, 9],
  [32, 46],
  [42, 62],
  [52, 29],
  [62, 7],
]);
draw(wall, 'fx.dispersion', [
  [0, 100],
  [6, 93],
  [12, 19],
  [19, 43],
  [23, 94],
  [26, 0],
  [34, 9],
  [45, 67],
  [61, 100],
]);
draw(wall, 'fx.splitCents', [
  [0, 12],
  [5, 20],
  [13, 4],
  [20, 2],
  [26, 0],
  [36, 13],
  [51, 20],
  [61, 29],
]);
draw(wall, 'gain', [
  [-0.17, -3],
  [2, 0.4],
  [4, -1],
  [11, 0.8],
  [21, -1.26],
  [24, -3.3],
  [27, -2.48],
  [32, -0.32],
  [35, -2],
  [45, -6],
  [51, -8],
  [58, -4],
  [63, -11],
]);
// A brief reflection of the instant of rupture passes through the old
// cloud of drops, out of tempo, before the weight of the brass arrives.
draw(water, send, [
  [65.38, -22],
  [68, -12],
  [70, -13],
  [72, -28],
  [76, -21],
  [78, -32],
]);
bend(
  shards,
  s(67.21),
  5.077,
  1.43,
  5.96,
  1,
  [
    [0.4, 0.68],
    [0.74, 0.87],
  ],
  false,
  0.3,
  0.49,
);
draw(wall, 'fx.tuneHz', [
  [65.32, hz(50)],
  [67, hz(38)],
  [69, hz(45)],
  [74, hz(57)],
  [78, hz(38)],
]);
