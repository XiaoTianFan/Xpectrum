import { clip, bend, pan, lane, level } from './score.ts';
import { scoreId } from '../../src/lib/console/demoScore.ts';
import { breath, water, ink, film, reed, poem, taps } from './ensemble.ts';

// IV • Three tests of vision. Dry sound vanishes. The same picture is
// heard as a line across time and as the shape of one vibrating period.
// Next the three objects in the film cross. Only then does language enter.
clip(ink, 168.51, 0, 14.97, -0.4, 0.86, 0.614);
for (const [s, offset, d, g] of [
  [171.34, 0.54, 0.091, -4],
  [171.78, 0.54, 0.159, -6],
  [172.6, 0.54, 0.38, -7],
  [174.98, 1.96, 0.087, -2],
  [175.14, 1.97, 0.112, -5],
  [175.35, 2.1, 0.486, -8],
  [178.15, 3.58, 1.06, -3],
  [179.67, 5.17, 0.26, -2],
  [180.45, 5.54, 0.667, -4],
])
  clip(reed, s, offset, d, g, Math.min(d * 0.22, 0.036), Math.min(d * 0.33, 0.12));
bend(
  reed,
  181.286,
  7.52,
  4.49,
  6.02,
  -1,
  [
    [0.21, 0.38],
    [0.76, 0.67],
  ],
  false,
  0.62,
  0.77,
);
pan(ink, [
  [168, -72],
  [172, -39],
  [176, 0],
  [180, 36],
  [183, 73],
]);
pan(reed, [
  [168, 66],
  [174, 36],
  [178, -20],
  [180, -63],
  [186, 0],
]);
// Ramp down to a near standstill at the crossing. The dry second pass
// answers in clipped, increasing snippets rather than another sweep.
// When the crossing sinks below small speakers, the reflected high
// droplets alone trace the two edges on the surface.
for (const [s, offset] of [
  [190.61, 10.38],
  [191.53, 12.03],
  [193.47, 10.28],
])
  clip(water, s, offset, 0.307, -5, 0.006, 0.078);
pan(water, [
  [186, 0],
  [190, -54],
  [191.42, 47],
  [193.43, -31],
  [194.76, 43],
  [197, -27],
  [200, 0],
]);
const crossing = bend(
  film,
  184.29,
  0.025,
  11.95,
  15.72,
  -0.8,
  [
    [0.29, 0.156],
    [0.471, 0.396],
    [0.545, 0.671],
    [0.68, 0.78],
  ],
  false,
  0.16,
  0.43,
);
crossing.id = scoreId(0x301);
for (const [j, start] of [194.61, 195.43, 196.72, 197.96, 199.43].entries()) {
  clip(water, start, 1.25 + j * 0.54, 0.27, -7 + j * 0.61, 0.011, 0.05);
  clip(film, start + 0.036, 9.47 - j * 1.47, 0.14 + j * 0.136, -7 + j * 0.75, 0.009, 0.041);
}
// The poem appears naked once. Its second representation is a stream
// of binary gates applied to the hydrophone. Slow the last dot to a vowel.
clip(poem, 201.03, 0, 8.75, 2.9, 0.003, 0.057);
clip(poem, 210.15, 8.756, 6.23, 3, 0.012, 0.079);
for (let i = 0; i < 9; i++) {
  const x = i / 8;
  clip(poem, 216.71 + 3.37 * (1 - (1 - x) ** 1.7), 5.46 - x * 1.6, 0.32 - x * 0.18, -1 + x * 2, 0.008, 0.045);
}
bend(
  poem,
  220.203,
  4.5,
  1.295,
  3.45,
  -1,
  [
    [0.38, 0.22],
    [0.78, 0.56],
  ],
  false,
  0.009,
  0.32,
);
clip(breath, 222.622, 9.18, 0.73, 4, 0.037, 0.167);
pan(poem, [
  [200, -6],
  [208, 8],
  [210, -37],
  [211, 43],
  [212.9, -57],
  [214.35, 43],
  [216, 68],
  [217, -49],
  [219, 30],
  [222, 0],
]);
lane(taps, 'fx.feedback', [
  [0, 33],
  [24, 48],
  [36, 35],
  [112, 22],
  [164, 25],
  [174, 40],
  [191, 68],
  [201, 14],
  [205, 27],
  [215, 56],
  [222, 43],
  [230, 12],
]);
level(taps, [
  [0, -1],
  [29, 0.5],
  [40, -4],
  [158, -3],
  [165, -13],
  [179, 2],
  [201, -7],
  [213, -1],
  [219, 2],
  [225, -11],
]);
