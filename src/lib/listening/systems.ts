import { headphones, stops } from './headphones';
import {
  neutral,
  defaultSystems,
  type Angle,
  type AcousticPath,
  type Cabinet,
  type Dynamics,
  type Systems,
} from './hardware';
import { flatResponse, interpolate, points, through, type Response } from './response';

export const families = [
  ['portable', 'Phone & portable'],
  ['earbuds', 'Open earbuds'],
  ['in-ear', 'Sealed in-ear'],
  ['wireless', 'Wireless headsets'],
  ['open', 'Open headphones'],
  ['closed', 'Closed headphones'],
  ['monitor', 'Studio monitors'],
  ['vehicle', 'Vehicles'],
  ['space', 'Rooms & venues'],
  ['vintage', 'Radio, tape & toys'],
] as const;
type Family = (typeof families)[number][0];
export type SystemProfile = {
  family: Family;
  name: string;
  response: Response;
  detail: string;
  angle?: Angle;
  width?: number;
  room?: Cabinet;
  dynamics?: Dynamics;
  wow?: number;
  phone?: boolean;
};
const bass =
  (hz: number, order: number, detail: Response): Response =>
  (f) =>
    Math.max(-66, detail(f) - 10 * Math.log10(1 + 3 * (hz / Math.max(f, 3)) ** (2 * order)));

const room = (name: string, decay: number, preDelay: number, damping: number, level: number): Cabinet => ({
  name,
  decay,
  preDelay,
  damping,
  level,
});
const desk = room('Desktop', 0.24, 3.2, 4800, 0.065);
const studio = room('Control room', 0.27, 7.2, 6500, 0.14);
const lounge = room('Living room', 0.46, 7.5, 4500, 0.23);
const cabin = room('Cabin', 0.135, 2.2, 3100, 0.29);
const compact = room('Small cabin', 0.1, 1.7, 2600, 0.33);
const stage = room('Club floor', 0.67, 12, 5100, 0.35);
const hall = room('Concert hall', 1.85, 24, 3700, 0.5);
const station = room('Concourse', 1.23, 18, 2900, 0.43);

// Nominal level-dependent operating points. Loudspeaker protection is
// linked and bass-sensitive. The exact proprietary limiters are unknown.
const miniature: Dynamics = {
  shape: 'soft',
  gain: 2.7,
  blend: 0.36,
  threshold: -17,
  ratio: 3.1,
  attack: 2.5,
  release: 86,
  excursion: 1.4,
};
const box: Dynamics = {
  shape: 'soft',
  gain: 1.7,
  blend: 0.23,
  threshold: -12,
  ratio: 2.1,
  attack: 5,
  release: 144,
  excursion: 0.7,
};
const radio: Dynamics = { shape: 'tube', gain: 2.5, blend: 0.3, threshold: -20, ratio: 3.8, attack: 3, release: 373 };
const cheap: Dynamics = {
  shape: 'diode',
  gain: 4,
  blend: 0.46,
  threshold: -18,
  ratio: 2.2,
  attack: 3.6,
  release: 95,
  excursion: 0.85,
};
const active: Dynamics = {
  shape: 'soft',
  gain: 1.15,
  blend: 0.06,
  threshold: -6,
  ratio: 1.45,
  attack: 3,
  release: 120,
};
const cassette: Dynamics = {
  shape: 'tape',
  gain: 2.2,
  blend: 0.7,
  threshold: -12,
  ratio: 1.35,
  attack: 2,
  release: 80,
};

const phones: SystemProfile[] = [
  // Broad design points informed by the three playback responses in
  // DXOMARK's phone comparison. The sub-bass slope is extrapolated.
  {
    family: 'portable',
    name: 'i-Fone 15 Pro Max',
    detail: 'Wide phone · forward vocals, steep treble roll-off',
    angle: 10,
    width: 65,
    room: desk,
    dynamics: miniature,
    response: points(
      20, -49, 80, -22, 160, -16, 315, -10, 630, -5, 1000, 0, 2000, 7.5,
      4000, 7, 6500, 4, 10000, 3, 12500, -4, 16000, -20, 20000, -30,
    ),
  },
  {
    family: 'portable',
    name: 'Galax S-23 Ultra',
    detail: 'Stereo phone · extended highs, lean bass',
    angle: 10,
    width: 60,
    room: desk,
    dynamics: miniature,
    response: points(
      20, -56, 100, -26, 200, -13, 400, -4, 800, -1.4, 1600, 3, 2400, 4.5,
      4000, 2, 6300, 4, 10000, 1.5, 16000, -6, 20000, -11,
    ),
  },
  {
    family: 'portable',
    name: 'Hua P-60 Pro',
    detail: 'Stereo phone · warm low mids, two presence peaks',
    angle: 10,
    width: 55,
    room: desk,
    dynamics: miniature,
    response: points(
      20, -58, 100, -28, 200, -12, 400, -1, 800, -1, 1250, 1, 1850, 6,
      3000, 2.5, 5000, 5, 8000, -1, 12500, -6.5, 20000, -17,
    ),
  },
  {
    family: 'portable',
    name: 'Budget handset',
    detail: 'Single speaker · midrange and strong protection',
    width: 0,
    dynamics: cheap,
    response: points(
      20, -63, 100, -36, 250, -19, 550, -5, 1150, 1, 2000, 6, 3400, 3,
      4700, 7, 7000, -5, 11000, -13, 20000, -32,
    ),
  },
  {
    family: 'portable',
    name: 'Laptop pair',
    detail: 'Small upward-firing speakers with a desktop reflection',
    angle: 15,
    width: 88,
    room: desk,
    dynamics: box,
    response: points(
      20, -45, 60, -24, 125, -13, 280, 2, 500, -1, 1000, 0, 2200, 3,
      4000, -1, 7000, 3, 13000, -2, 20000, -9,
    ),
  },
  {
    family: 'portable',
    name: 'Plastic mini',
    detail: 'Mono plastic enclosure · resonant, easy to overload',
    width: 0,
    dynamics: cheap,
    room: desk,
    response: points(
      20, -55, 150, -22, 300, -7, 620, 6, 850, 1, 1400, -3, 2400, 5,
      3200, 9, 5000, 0, 9000, -15, 20000, -32,
    ),
  },
  {
    family: 'portable',
    name: 'Portable cylinder',
    detail: 'Bass radiator and linked excursion limiter',
    angle: 5,
    width: 36,
    dynamics: { ...box, excursion: 1.9 },
    room: lounge,
    response: points(
      20, -38, 52, -15, 96, 5, 180, 2, 300, -1, 1000, 0, 2200, 2,
      5100, -4, 8200, 1, 14000, -3, 20000, -12,
    ),
  },
  {
    family: 'portable',
    name: 'Wired telephone',
    detail: 'Mono · 300–3,400 Hz · 8 kHz G.711 μ-law',
    width: 0,
    dynamics: radio,
    phone: true,
    response: points(
      20, -66, 125, -37, 230, -14, 300, -3, 450, 1, 1000, 0, 2100, 2,
      3100, -0.5, 3400, -4, 3850, -32, 4000, -64, 20000, -80,
    ),
  },
];
const speakers: SystemProfile[] = [
  {
    family: 'monitor',
    name: 'Gene 8010-A',
    detail: 'Compact nearfields · −6 dB around 67 Hz',
    angle: 30,
    room: studio,
    response: bass(67, 3, points(80, 0, 135, 0.8, 330, -0.6, 1200, 0, 3400, -1, 9000, 0.45, 20000, -1)),
  },
  {
    family: 'monitor',
    name: 'Gene 8030-C',
    detail: 'Five-inch nearfields · −6 dB around 47 Hz',
    angle: 30,
    room: studio,
    response: bass(47, 3, points(45, 0, 140, 0.45, 330, -0.45, 1200, 0.15, 4400, -0.3, 11500, 0.5, 20000, -0.7)),
  },
  {
    family: 'monitor',
    name: 'Yama NS-10M',
    detail: 'Sealed two-way · limited bass, prominent upper mids',
    angle: 30,
    room: studio,
    response: bass(72, 2, points(
      80, 0, 240, -0.8, 500, -1, 900, 0.8, 1600, 3.8, 2600, 2, 4100, -1.5,
      8500, 0.7, 17000, -3, 20000, -6,
    )),
  },
  {
    family: 'monitor',
    name: 'Mono cube',
    detail: 'Single small full-range driver for center balance',
    width: 0,
    room: desk,
    dynamics: box,
    response: points(
      20, -40, 55, -23, 120, -7, 210, 1, 460, -0.6, 1200, 1, 2600, 2.5,
      4400, 0.6, 6800, -4, 12000, -12, 20000, -23,
    ),
  },
  {
    family: 'vehicle',
    name: 'Sedan front seats',
    detail: 'Cabin boost, door speakers and glass reflections',
    angle: 45,
    width: 95,
    room: cabin,
    dynamics: box,
    response: points(
      20, -7, 36, 4.5, 60, 7, 105, 1, 148, -2, 210, 2.5, 420, -0.8,
      820, 1.4, 1400, -2, 2250, 1, 3700, -1.8, 5500, 1, 9000, -2, 16000, -5.5,
      20000, -9,
    ),
  },
  {
    family: 'vehicle',
    name: 'City hatchback',
    detail: 'Short cabin · door resonance and limited sub-bass',
    angle: 50,
    width: 85,
    room: compact,
    dynamics: { ...box, threshold: -15, excursion: 1.1 },
    response: points(
      20, -19, 42, -6, 90, 5, 140, 2, 230, -4, 320, 2, 680, 1,
      1200, -2, 2000, 2.5, 3700, 2, 8100, -3, 15000, -8, 20000, -15,
    ),
  },
  {
    family: 'vehicle',
    name: 'Subwoofer coupe',
    detail: 'Deep trunk sub and bright dashboard tweeters',
    angle: 40,
    room: cabin,
    dynamics: box,
    response: points(
      20, 0, 42, 10, 72, 8, 105, 2, 140, -3, 260, 0.7, 650, 0,
      1300, -1.4, 3000, 1, 6000, -1, 9000, 3, 15000, 1, 20000, -5,
    ),
  },
  {
    family: 'space',
    name: 'Living room',
    detail: 'Bookshelf pair with soft furnishings',
    angle: 25,
    room: lounge,
    response: bass(62, 2.5, points(
      62, 0, 110, 3, 220, -1.4, 410, 1, 900, 0, 2500, -1.5, 7000, -2,
      12000, -3, 20000, -6,
    )),
  },
  {
    family: 'space',
    name: 'Concert hall',
    detail: 'Distant stage · side reflections and diffuse late tail',
    angle: 20,
    room: hall,
    response: points(20, -6, 55, 1, 125, 2, 300, 1, 900, 0, 2500, -1, 5000, -2, 10000, -4.5, 20000, -9),
  },
  {
    family: 'space',
    name: 'Club stack',
    detail: 'High-level PA, sub crossover and hard walls',
    angle: 35,
    room: stage,
    dynamics: { ...box, threshold: -17, ratio: 3 },
    response: points(
      20, -16, 39, 8, 73, 7, 115, 1, 210, -1, 550, 0, 1300, -2,
      2900, 4, 5400, 1, 8000, 2, 15000, -1, 20000, -7,
    ),
  },
  {
    family: 'space',
    name: 'Station PA',
    detail: 'Mono public address horn in a reverberant concourse',
    width: 0,
    room: station,
    dynamics: radio,
    response: points(
      20, -64, 130, -29, 310, -10, 650, 1, 1100, -1, 1800, 4, 3100, 7,
      4300, 4, 6500, -7, 10000, -19, 20000, -40,
    ),
  },
  {
    family: 'vintage',
    name: 'FM tabletop',
    detail: 'Small radio · compressed stereo with a 15 kHz cutoff',
    angle: 10,
    width: 53,
    room: desk,
    dynamics: radio,
    response: points(
      20, -38, 65, -14, 130, -3, 310, 2, 540, 0.7, 1200, -1, 2200, 3,
      4700, 1, 10000, -2, 14300, -6, 15300, -28, 18000, -60, 20000, -72,
    ),
  },
  {
    family: 'vintage',
    name: 'AM pocket radio',
    detail: 'Mono speech band · automatic level control',
    width: 0,
    dynamics: { ...radio, shape: 'diode', blend: 0.5 },
    response: points(
      20, -54, 100, -22, 230, -9, 420, -1, 760, 2, 1300, 0, 2200, 4,
      3600, 1, 4500, -6, 6000, -29, 12000, -58, 20000, -66,
    ),
  },
  {
    family: 'vintage',
    name: 'Worn cassette',
    detail: 'Old deck · tape compression, head bump and speed drift',
    width: 79,
    dynamics: cassette,
    wow: 1,
    response: points(
      20, -8, 58, 3.4, 110, 1, 260, 0, 900, 0.35, 2400, -1, 4400, -2.4,
      7100, -4, 10500, -9, 14000, -17, 20000, -32,
    ),
  },
  {
    family: 'vintage',
    name: 'Open reel',
    detail: 'Studio tape · gentle saturation and small speed variation',
    width: 96,
    dynamics: { ...cassette, gain: 1.65, blend: 0.45 },
    wow: 0.23,
    response: points(
      20, -4, 58, 1.9, 145, -0.8, 310, 0.25, 1000, 0, 2800, -0.4, 9600, 0.7,
      15000, -1.2, 20000, -5,
    ),
  },
  {
    family: 'vintage',
    name: 'Talking toy',
    detail: 'Mono miniature cone with rattling upper mids',
    width: 0,
    dynamics: { ...cheap, gain: 6.2, blend: 0.78 },
    wow: 0.38,
    response: points(
      20, -64, 160, -41, 380, -22, 680, -7, 1060, 5, 1500, -3, 2300, 8,
      3500, 1, 4900, 4, 6600, -20, 10000, -35, 20000, -59,
    ),
  },
];

const poweredBuds = new Set([
  'AeroPods 1',
  'AeroPods 2',
  'AeroPods 3',
  'AeroPods 4',
  'AeroPods Pro 1',
  'AeroPods Pro 2',
  'Sonik WF 1000-XM4',
  'Galax Buds 2 Pro',
]);
export const headsets: SystemProfile[] = headphones.map(({ name, family, db }) => ({
  name,
  family: family as Family,
  response: interpolate(stops, db),
  detail: 'Smoothed measurement relative to the listening target. Fit and seal affect bass.',
  dynamics: family === 'wireless' || poweredBuds.has(name) ? active : undefined,
}));
export const systems = [...phones, ...headsets, ...speakers];
export function systemFor(name: string) {
  const profile = systems.find((s) => s.name === name);
  if (!profile) throw Error('Choose a sound system.');
  return profile;
}
export function systemPreset(model: string, previous: Systems = defaultSystems): Systems {
  const p = systemFor(model);
  return {
    ...defaultSystems,
    model,
    angle: p.angle ?? 30,
    width: p.width ?? 100,
    monitor: previous.monitor,
    recovery: previous.recovery,
    binaural: previous.binaural,
    match: previous.match,
  };
}
export function systemPath(v: Systems): AcousticPath {
  const p = systemFor(v.model);
  const source = v.monitor === neutral ? flatResponse : systemFor(v.monitor).response;
  const target = p.response;
  const amount = v.amount / 100;
  const same = v.model === v.monitor;
  const nonlinear = same ? undefined : p.dynamics;
  const stereo = !!p.angle && v.binaural ? amount : 0;
  const width = 1 + amount * (v.width / 100 - 1);
  const cabinet = p.room && v.room ? { ...p.room, level: (p.room.level * amount * v.room) / 100 } : undefined;
  return {
    source,
    target,
    tone: through(source, target, amount, v.recovery),
    nonlinear,
    stage: { angle: v.angle, width, binaural: stereo },
    cabinet,
    phone: !!p.phone,
    wow: ((p.wow ?? 0) * amount * v.motion) / 100,
    bypass: !v.amount || (same && width === 1),
  };
}
