import { n, clip, bend, gesture } from '../score.ts';
import { water, glass, film, ink, reed, poem, taps, vault, halo } from '../ensemble.ts';
import { rain, wall, rim, pour, tap, fog } from '../objects.ts';
import { variation, local, route, hz } from '../form.ts';
import { drop, ripples, specks } from './trace.ts';

// IV · The glass in front of the picture. Keep the scan and the film
// intact. On looking closer, separate the moving figure from its ground.
// Every speck drops water on one side and a tuned after-sound on the other.
const { sec: s } = variation(4);
const draw = local(s),
  send = route(wall);
const pitches = [50, 53, 57, 58, 62, 64, 65, 69, 70, 74, 76, 77, 81];
const origin = [1.35, 3.4, 6.31, 0.216, 10.48, 12.06, 7.56];
const ms = (x: number) => 0.27 + (x - 64) * 0.054;
const h = (y: number) => pitches[Math.max(0, Math.min(12, Math.round((310 - y) * 0.051)))];
for (const [j, { x, y }] of specks.entries()) {
  const t = ms(x),
    v = 87 - y * 0.09;
  clip(water, s(t), origin[j % 7], 0.098 + y * 0.0012, 1 - y * 0.012, 0.007, 0.064);
  n(glass, s(t + 0.062), h(y), 0.93 + (300 - y) * 0.0045, v);
  // The reflection begins at the other end of the image. The first
  // few late echoes are the first sounds of the glass breaking.
  if (j % 3 !== 1) tap(s(47 - t), [6, 9, 5, 8, 7][j % 5], v * 0.8);
}
draw(water, 'pan', [
  [0, -68],
  [9, -35],
  [24, 0],
  [40, 44],
  [47, 78],
]);
draw(glass, 'pan', [
  [0, 71],
  [11, 36],
  [23, 0],
  [34, -44],
  [46, -74],
]);
draw(glass, 'gain', [
  [0, 0.26],
  [14, -2],
  [23, -2.4],
  [33, 0.34],
  [44, -1.8],
]);
draw(glass, route(taps), [
  [0, -19],
  [8, -8],
  [21, -21],
  [31, -11],
  [42, -26],
]);
draw(water, send, [
  [0, -16],
  [7, -12],
  [12, -28],
  [35, -22],
  [40, -11],
  [47, -16],
]);
// A tilted cut through the old picture, almost still at its apex.
bend(
  reed,
  s(-0.43),
  3.26,
  2.24,
  9.43,
  -3.2,
  [
    [0.18, 0.13],
    [0.51, 0.69],
    [0.89, 0.81],
  ],
  false,
  0.71,
  1.36,
);
bend(
  film,
  s(4.49),
  6.24,
  3.78,
  9.32,
  -1.8,
  [
    [0.28, 0.51],
    [0.6, 0.76],
  ],
  false,
  0.72,
  1.64,
);
clip(fog, s(8.33), 2.58, 2.29, -3, 0.14, 0.2);
// Read both boundaries of the ripples at the same instants. Key
// positions remain integral. Per-note bend carries the fractional pitch.
for (const [i, x] of [0, 45, 102, 174, 240, 299, 382, 461, 530, 614, 678, 763].entries()) {
  const a = ripples[x];
  const t = ms(a.x);
  for (const side of [0, 1]) {
    const pitch = side ? 53 + (367 - a.top) * 0.135 : 50 - (a.bottom - 366) * 0.096;
    const note = Math.round(pitch),
      frac = pitch - note;
    const len = side ? 3.21 + i * 0.14 : 4.91;
    n(
      side ? rim : halo,
      s(t + (side ? 0.51 : 0.082)),
      note,
      len,
      side ? 61 + (i % 3) * 4 : 54 + (i % 4) * 5,
      gesture([
        [0, frac - 0.16],
        [0.3, frac],
        [0.89, frac + 0.085],
        [1, frac - 0.06],
      ]),
    );
  }
}
draw(halo, 'gain', [
  [0, -3],
  [12, -1],
  [24, 0.3],
  [32, -1],
  [43, -2],
]);
draw(rim, 'gain', [
  [0, -3],
  [8, -0.1],
  [18, -3.8],
  [24, -4.2],
  [32, -0.32],
  [42, 0.13],
]);
draw(rim, 'pan', [
  [0, 13],
  [13, 44],
  [28, 16],
  [37, -37],
  [45, -18],
]);
draw(halo, 'pan', [
  [0, -31],
  [14, -21],
  [25, -35],
  [35, 26],
  [44, 27],
]);
draw(rim, 'sampler.attack', [
  [0, 421],
  [14, 162],
  [32, 430],
  [43, 60],
]);
// Pull the amber edge over 26 seconds. Its top contour tunes the wall,
// its thickness opens the filter. Air, rain and a pour move through it.
const pitch: number[][] = [],
  colour: number[][] = [],
  space: number[][] = [];
for (let i = 0; i < drop.length; i += 3) {
  const a = drop[i],
    t = 9 + (i / (drop.length - 1)) * 26;
  pitch.push([t, hz(54 + (240 - a.top) / 8.15)]);
  colour.push([t, 1100 + (a.bottom - a.top) * 31]);
  space.push([t, 10 + (a.bottom - a.top) * 0.245]);
}
draw(wall, 'fx.tuneHz', [[0, hz(69)], [6, hz(57)], ...pitch, [38, hz(57)], [43, hz(53)], [47, hz(58)]]);
draw(wall, 'fx.lowpass', [[0, 6420], ...colour, [46, 3340]]);
draw(wall, 'fx.dispersion', [[0, 16], ...space, [46, 100]]);
draw(wall, 'fx.splitCents', [
  [0, 4],
  [14, 7],
  [22, 26],
  [27, 19],
  [35, 3],
]);
draw(wall, 'fx.ringTime', [
  [0, 0.31],
  [8, 1.36],
  [17, 1.8],
  [22, 3.4],
  [25, 2.02],
  [35, 1.26],
  [45, 0.58],
]);
draw(wall, 'gain', [
  [0, -1.18],
  [8, -3.52],
  [16, -2.35],
  [21, -5],
  [29, -2.3],
  [40, -1.1],
]);
draw(wall, 'pan', [
  [0, -9],
  [11, -39],
  [22, 0],
  [34, 46],
  [44, -13],
]);
clip(rain, s(9), 0.05, 13.9, 1, 0.62, 0.35);
bend(
  rain,
  s(21.79),
  3.52,
  10.42,
  14.28,
  -1.3,
  [
    [0.26, 0.37],
    [0.72, 0.67],
  ],
  false,
  1.23,
  1.4,
);
draw(rain, send, [
  [8, -22],
  [11, -1],
  [20, 1],
  [23, -1],
  [31, 1],
  [36, -16],
]);
draw(rain, 'gain', [
  [8, -11],
  [13, -3],
  [19, -1],
  [23, -3],
  [29, -2],
  [35, -7],
]);
clip(pour, s(15.18), 0.2, 8.78, -4, 0.53, 0.62);
draw(pour, send, [
  [14, -20],
  [17, -8],
  [21, -4.6],
  [23, -6],
  [24.4, -17],
]);
bend(
  ink,
  s(18.8),
  6.09,
  2.4,
  6.86,
  -5,
  [
    [0.41, 0.24],
    [0.59, 0.71],
  ],
  false,
  0.74,
  1.27,
);
draw(ink, 'pan', [
  [17, 52],
  [22, 0],
  [25, -54],
]);
bend(
  fog,
  s(24.17),
  7.38,
  2.58,
  8.21,
  -1,
  [
    [0.33, 0.24],
    [0.76, 0.82],
  ],
  false,
  0.83,
  0.94,
);
draw(fog, send, [
  [8, -23],
  [11, -8],
  [24, -5],
  [27, -8],
  [31, -14],
]);
// The line disintegrates into grains of type. Their lengths and gaps
// come from the white circles read backwards. Then the actual poem.
for (const [i, { x, y }] of specks.slice().reverse().entries()) {
  const t = 34 + (870 - x) / 66;
  clip(poem, s(t), 0.1 + ((y * 7) % 76) / 10, 0.073 + i * 0.008, -5 + i * 0.29, 0.008, 0.028);
}
draw(poem, 'pan', [
  [34, 67],
  [39, -42],
  [42, 56],
  [46, -32],
]);
draw(taps, 'fx.feedback', [
  [0, 23],
  [12, 38],
  [21, 54],
  [33, 28],
  [40, 44],
  [46, 13],
]);
draw(taps, 'gain', [
  [0, -7],
  [9, -4],
  [20, -8],
  [33, -2],
  [39, 1],
  [46, -9],
]);
draw(vault, 'fx.roomWidth', [
  [0, 128],
  [11, 173],
  [21, 44],
  [32, 181],
  [46, 76],
]);
draw(vault, 'fx.damping', [
  [0, 3000],
  [12, 5730],
  [22, 1900],
  [35, 6170],
  [45, 3740],
]);
