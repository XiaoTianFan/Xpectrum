import { neutral } from './hardware';
import { flatResponse, points, type Response } from './response';

export const micFamilies = [
  ['large', 'Large diaphragm'],
  ['valve', 'Tube condenser'],
  ['instrument', 'Stage & instrument'],
  ['voice', 'Broadcast & speech'],
  ['pencil', 'Small diaphragm'],
  ['ribbon', 'Ribbon'],
  ['field', 'Field & specialty'],
  ['reference', 'Neutral'],
] as const;
export type Pattern = 'Cardioid' | 'Supercardioid' | 'Hypercardioid' | 'Omni' | 'Figure 8' | 'Lobar' | 'Half-cardioid';
type Family = (typeof micFamilies)[number][0];
type Color = 'clean' | 'fet' | 'iron' | 'tube' | 'vintage' | 'bullet';
type Geometry = {
  // Nominal curve distance in cm, effective acoustic aperture in mm,
  // and strength of proximity relative to an ideal first-order gradient.
  cm: number;
  mm: number;
  proximity: number;
};
export type MicProfile = Geometry & {
  name: string;
  family: Family;
  pattern: Pattern;
  color: Color;
  detail: string;
  tone: Response;
};
const diameters: Record<Family, number> = {
  large: 25,
  valve: 26,
  pencil: 13,
  field: 12,
  voice: 20,
  instrument: 19,
  ribbon: 10,
  reference: 0,
};
function mic(
  family: Family,
  name: string,
  pattern: Pattern,
  color: Color,
  detail: string,
  tone: Response,
  placement: Partial<Geometry> = {},
): MicProfile {
  return { family, name, pattern, color, detail, tone, cm: 100, mm: diameters[family], proximity: 1, ...placement };
}

// Broad on-axis landmarks in Hz, dB re 1 kHz. See docs/LISTENING.md for
// the chart behind each profile and where the outer bands are estimates.
// Apertures and color are effective model parameters, not physical specs.
export const microphones = [
  mic('large', 'Neu U-87 Ai', 'Cardioid', 'iron', 'Vocal classic · gentle lift near 9 kHz', points(
    20, -7.8, 30, -5, 40, -3, 50, -1.6, 60, -0.6, 80, 0.1, 1000, 0,
    4000, 0, 5600, 0.3, 7000, 1.5, 9000, 2.4, 10000, 2.2, 12000, 0.9, 15000, -2.9,
    18000, -7.2, 20000, -9.6,
  )),
  mic('large', 'Neu TLM-103', 'Cardioid', 'fet', 'Open, broad 4 dB presence shelf', points(
    20, -8.2, 40, -3.2, 60, -0.8, 80, 0, 1000, 0, 3000, 0.1, 4000, 0.8,
    5000, 2.2, 6200, 3.5, 8000, 3.9, 12000, 3.9, 15000, 3.6, 16000, 3.1, 18000, -0.5,
    20000, -5,
  )),
  mic('large', 'Neu TLM-102', 'Cardioid', 'fet', 'Compact vocal mic · lift above sibilance', points(
    20, -12.1, 30, -7.1, 40, -4.1, 60, -1.1, 80, 0, 1000, 0, 5000, 0,
    5900, -0.6, 7000, 1.2, 8000, 2.1, 9000, 3.5, 12000, 3.1, 13500, 2.5, 16000, -1.1,
    20000, -7.6,
  )),
  mic('large', 'Neu U-47 FET', 'Cardioid', 'iron', 'High headroom · smooth bass and double presence peak', points(
    20, -6.7, 40, -4, 80, -2.6, 300, -1, 1000, 0, 2200, 1.5, 4000, 2.7,
    6000, 0.6, 9000, 2.9, 11500, 1.8, 15000, -1.4, 20000, -6,
  )),
  mic('large', 'Neu TLM-49', 'Cardioid', 'fet', 'Forward vocal midrange, rounded top', points(
    20, -7, 40, -4, 90, -2.5, 400, -1, 1000, 0, 2500, 1.4, 5000, 3,
    8000, 0.6, 11000, 2.1, 12600, 1.5, 16000, -2.8, 20000, -6,
  )),
  mic('large', 'Neu TLM-67', 'Cardioid', 'fet', 'Smooth presence · darker upper octave', points(
    20, -7.5, 40, -2.8, 60, -1.6, 100, -1.1, 300, -0.3, 500, 0, 1000, 0,
    3000, 0, 5000, 0.6, 8500, 1.2, 10000, 0.8, 12000, -1, 15000, -5.1, 20000, -12,
  )),
  mic('large', 'A-K C-414 XLS', 'Cardioid', 'clean', 'Neutral studio all-rounder · filters off', points(
    20, -3.6, 40, -1.1, 100, -0.4, 300, 0, 1000, 0, 1500, -0.5, 2500, 1,
    4100, 0.4, 6800, 1.3, 8700, 0.7, 12600, 2.3, 16000, 1.2, 20000, -2,
  )),
  mic('large', 'A-K C-414 XL II', 'Cardioid', 'fet', 'Brighter variant · vocal presence and air', points(
    20, -3.6, 40, -1.1, 100, -0.4, 300, 0, 1000, 0, 1500, -0.5, 2500, 1.6,
    4100, 1, 5700, 3.5, 7000, 4, 9000, 2.4, 12500, 3.1, 16000, 1.5, 20000, -3.5,
  )),
  mic('large', 'Rod NT-1 Gen 5', 'Cardioid', 'clean', 'Modern quiet condenser · extended bass and air', points(
    20, -2.4, 26, -0.4, 90, -0.2, 1000, 0, 2400, -0.5, 3700, 0.3, 5800, 2.7,
    7300, 2.6, 10700, 4.3, 13500, 2, 16500, 0.4, 20000, -3.3,
  )),
  mic('large', 'Lew LCT-440 Pure', 'Cardioid', 'clean', 'Broad lift through vocal detail and air', points(
    20, -1.7, 70, -0.4, 500, 0, 1000, 0, 2000, 1.4, 3000, 1.5, 4100, 3.6,
    6600, 2.5, 9200, 3.4, 13200, 5, 20000, 0,
  )),
  mic('valve', 'Neu U-67', 'Cardioid', 'tube', 'Gentle upper mids and a rolled treble', points(
    20, -10, 30, -7, 50, -4.2, 100, -2.2, 150, -1.2, 300, 0, 1000, 0,
    3000, 0, 5600, 0.3, 9000, 1.4, 10000, 1.4, 12000, 0.8, 15000, -2.8, 18000, -7.4,
    20000, -10.2,
  )),
  mic('valve', 'Neu M-49 V', 'Cardioid', 'tube', 'Rich when close · broad 4 kHz presence', points(
    20, -9.5, 40, -6, 65, -4, 110, -2.6, 220, -1.65, 500, -0.85, 1000, 0,
    2000, 1.1, 3800, 2.2, 5200, 1.9, 7300, 0.4, 10300, 2.3, 13000, 1, 16500, -1.7,
    20000, -4,
  )),
  mic('valve', 'Neu M-147 Tube', 'Cardioid', 'tube', 'Classic capsule · two upper-mid peaks', points(
    20, -6, 50, -2.5, 100, -1.4, 300, -0.8, 1000, 0, 1400, 0, 2500, 1.4,
    3800, 2.9, 4700, 2.6, 6500, 0.6, 9800, 3.4, 12800, 2, 16000, 0.3, 20000, -4,
  )),
  mic('valve', 'Neu M-149 Tube', 'Cardioid', 'tube', 'Room and solo vocals · balanced brightness', points(
    20, -7, 40, -3.2, 100, -1.7, 250, -0.6, 710, 0, 1000, 0, 1400, 0.1,
    2900, 2.1, 4400, 1.9, 6800, 0.5, 10500, 2.1, 14500, 1.6, 17000, 0, 20000, -5.5,
  )),
  mic('valve', 'Tele U-47', 'Cardioid', 'tube', 'Low-mid body and a focused 3.5 kHz lift', points(
    20, -6.6, 40, -6.5, 75, -5.4, 110, -3.3, 200, -0.7, 300, -0.9, 560, -2,
    680, -2, 1000, 0, 1200, 0.7, 2200, 0.7, 3300, 2.1, 4400, 1.8, 6200, 0.2,
    10000, 0.4, 12000, 0.3, 16000, -2.4, 20000, -5,
  )),
  mic('valve', 'Tele ELA-M 251 E', 'Cardioid', 'tube', 'Rounded lower mids and bright vocal sheen', points(
    20, -4.5, 33, -4.2, 63, -2.3, 120, -0.3, 210, 0.3, 270, -0.8, 600, -2,
    1000, 0, 1300, 0.7, 2200, 0.2, 3300, 2, 5000, 3.3, 8100, 3.75, 11000, 3,
    14000, 1.7, 20000, -2.9,
  )),
  mic('valve', 'Tele C-12', 'Cardioid', 'tube', 'Clear high mids and airy top', points(
    20, -4.7, 40, -3.7, 90, -1.9, 200, 0.9, 280, -1.1, 580, -2, 1000, 0,
    1200, 0.7, 2200, 0.4, 3200, 2.8, 4700, 3.5, 6900, 2.4, 10500, 1.4, 14500, -0.6,
    20000, -4.1,
  )),
  mic('valve', 'Sonik C-800 G', 'Cardioid', 'tube', 'Modern lead vocal · narrow lift at 8–11 kHz', points(
    20, 2, 32, 1.3, 60, -0.6, 120, 0.1, 380, -0.4, 1000, 0, 1400, 0.5,
    2000, 0, 3100, 1.2, 4400, 0, 5600, 0.5, 6500, -0.2, 8200, 4, 10200, 3.9,
    13800, -0.5, 16500, -4.7, 20000, -3.5,
  )),
  mic('instrument', 'Shur SM-57', 'Cardioid', 'iron', 'Snare and cabinet dynamic · prominent 6 kHz edge', points(
    20, -18, 40, -11.5, 100, -4, 190, -0.5, 420, -1.4, 1000, 0, 1700, 0.4,
    2900, 2.4, 4400, 4.8, 5800, 6.4, 7700, 2, 9000, 4, 10900, 1.2, 12400, 2,
    15400, -8.8, 20000, -18,
  ), {
    proximity: 0.57,
  }),
  mic('instrument', 'Shur SM-58', 'Cardioid', 'iron', 'Handheld vocal dynamic · presence and windscreen dip', points(
    20, -20, 50, -8, 95, -1.2, 160, 0.3, 700, -0.4, 1000, 0, 1800, 1.1,
    3000, 3.6, 5100, 5.1, 6400, 4.5, 7500, 1, 9500, 4, 11500, 2.2, 15000, -6.5,
    20000, -16,
  ), {
    proximity: 0.54,
  }),
  mic('instrument', 'Shur Beta-57 A', 'Supercardioid', 'iron', 'Tight dynamic · lean lows, twin presence peaks', points(
    20, -24, 50, -13, 100, -7, 200, -3, 450, -1.1, 1000, 0, 2300, 0.3,
    4600, 3, 5900, 0, 7200, 2.7, 8800, 1.2, 9800, 2.8, 12500, 0.4, 16000, -6,
    20000, -14,
  ), {
    cm: 60,
    proximity: 0.52,
  }),
  mic('instrument', 'Shur Beta-58 A', 'Supercardioid', 'iron', 'Tight vocal dynamic · focused upper mids', points(
    20, -23, 60, -12, 110, -5.3, 210, -2.3, 500, -1, 1000, 0, 1650, 1.2,
    2400, 1.2, 4400, 4.6, 6400, 2.4, 9500, 5, 12200, 3, 15500, -0.5, 18500, -4.3,
    20000, -6,
  ), {
    cm: 60,
    proximity: 0.52,
  }),
  mic('instrument', 'Shur Beta-87 A', 'Supercardioid', 'fet', 'Vocal condenser · tailored for close use', points(
    20, -27, 50, -13, 85, -6, 140, -4, 300, -1.8, 660, -0.4, 1000, 0,
    2000, 1, 4300, 3, 5300, 1.5, 7200, 4.7, 9000, 3.4, 12000, 0, 16000, -7.8,
    20000, -15,
  ), {
    cm: 60,
    mm: 15,
    proximity: 0.52,
  }),
  mic('instrument', 'Senn MD-421 II', 'Cardioid', 'iron', 'Tom and cabinet dynamic · full bass setting', points(
    20, -12, 40, -8, 65, -3, 95, 0, 600, 0, 1000, 0, 1500, 1.7,
    2700, 4.2, 4100, 7.3, 5500, 7.2, 8500, 4.5, 13000, 5, 14800, 4, 20000, -11,
  ), {
    mm: 24,
  }),
  mic('instrument', 'Senn MD-441 U', 'Supercardioid', 'iron', 'Detailed dynamic · brilliance on', points(
    20, -13, 40, -6, 70, 0, 1000, 0, 2000, 0, 3000, 3.7, 4400, 6.4,
    5200, 6.1, 6700, 8, 7900, 5.8, 10100, 6.5, 14000, 4, 20000, 0.2,
  )),
  mic('instrument', 'Senn E-835', 'Cardioid', 'iron', 'Live vocal dynamic · bright, controlled low end', points(
    20, -19, 40, -12.6, 100, -5, 200, -1.7, 470, -0.8, 1000, 0, 2200, 0,
    3100, 1.4, 4900, 4.5, 8000, 3, 10200, 3.3, 12000, 2, 16000, -8, 20000, -17,
  ), {
    cm: 10,
    proximity: 0.45,
  }),
  mic(
    'instrument',
    'A-K D-112',
    'Cardioid',
    'iron',
    'Bass cabinet and kick · 110 Hz body, 3 kHz attack',
    points(
      20, -10, 40, -3, 75, 2.3, 110, 3.9, 150, 3.6, 300, 0.4, 500, 0,
      1000, 0, 1400, 0, 3100, 5.1, 3800, 4.6, 7100, 0, 10500, 2, 13000, 0,
      17000, -4, 20000, -9,
    ),
    { mm: 24, proximity: 0.62 },
  ),
  mic(
    'instrument',
    'Shur Beta-52 A',
    'Supercardioid',
    'iron',
    'Deep low-mid scoop and sharply defined beater',
    points(
      20, -2, 45, -1.4, 100, -3, 300, -5.8, 490, -5, 1000, 0, 2000, 2.7,
      3900, 10.5, 4900, 7, 6500, -2.6, 7800, -0.9, 10500, -12, 20000, -28,
    ),
    { cm: 60, mm: 24, proximity: 0.37 },
  ),
  mic('voice', 'Shur SM-7B', 'Cardioid', 'iron', 'Close speech dynamic · flat switches', points(
    20, -12, 50, -5, 90, -2, 140, -1.1, 360, -1.5, 1000, 0, 3200, 0,
    5000, 1.5, 6100, 0, 7200, -2.8, 8100, 0, 9600, -1.7, 12000, 0.4, 15500, -6,
    18400, -14, 20000, -12,
  ), { proximity: 0.53 }),
  mic('voice', 'E-Voice RE-20', 'Cardioid', 'iron', 'Announcer dynamic · reduced proximity effect', points(
    20, -9, 45, -4.2, 85, 0.3, 210, 0.2, 310, 0.7, 500, 0, 1000, 0,
    2000, -1, 3000, 0.6, 4300, -1.6, 5550, 0.6, 8100, 1.8, 10300, 1.5, 15000, -1,
    20000, -4.4,
  ), {
    mm: 24,
    proximity: 0.12,
  }),
  mic('voice', 'Shur MV-7', 'Cardioid', 'iron', 'USB and analog voice dynamic · gently lifted presence', points(
    20, -22, 50, -11, 100, -5, 170, -2, 450, -1.2, 1000, 0, 2400, 1.3,
    3700, 2.8, 4500, 1.6, 6000, 3.1, 7800, 1.6, 9200, 2.3, 13000, -4, 15600, -19,
    20000, -30,
  ), {
    proximity: 0.53,
  }),
  mic('voice', 'Rod Pod Mic', 'Cardioid', 'iron', 'Spoken voice · pronounced close-up warmth', points(
    20, -38, 50, -24, 100, -14, 180, -4, 310, -0.7, 530, 1, 1000, 0,
    1580, 0.8, 2500, 2.6, 3900, 3.6, 4800, 2.4, 5900, 5.8, 7700, 0.3, 9100, 6.5,
    12000, 4.3, 16000, -13, 20000, -25,
  ), { mm: 18 }),
  mic('voice', 'Shur 55-SH II', 'Cardioid', 'vintage', 'Vintage grille · 6 kHz bite and a short top octave', points(
    20, -16, 40, -9.7, 100, -3, 180, 0.4, 390, -1.2, 1000, 0, 1900, 2.8,
    4100, 5.1, 5000, 3.7, 6200, 8.9, 7200, 4.5, 9300, 4.8, 12500, -4, 15400, -3.6,
    20000, -10,
  ), {
    mm: 26,
  }),
  mic('voice', 'Shur SM-63', 'Omni', 'iron', 'Omnidirectional interview dynamic · speech high-pass', points(
    20, -19, 40, -11, 100, -4.5, 230, -0.8, 630, 0, 1000, 0, 1900, 0.3,
    3200, 3, 5200, 0.5, 7200, 0, 9700, 2.3, 12900, 0.6, 15300, 1.5, 20000, 0,
  ), {
    mm: 14,
  }),
  mic('pencil', 'Neu KM-184', 'Cardioid', 'clean', 'Acoustic instruments · gentle 8 kHz lift', points(
    20, -11.8, 30, -8.2, 50, -4.7, 80, -2.6, 100, -1.9, 150, -0.9, 250, -0.3,
    500, 0, 1000, 0, 3000, 0, 5000, 0.6, 8000, 2, 10000, 1.8, 13500, 0.9,
    16000, 0.2, 20000, -1.3,
  )),
  mic('pencil', 'Neu KM-183', 'Omni', 'clean', 'Diffuse-field omni · bright on-axis response', points(
    20, 0, 1000, 0, 2000, 0.2, 3000, 0.8, 4000, 1.6, 5600, 3.5, 7000, 5.5,
    9000, 7.5, 10000, 7.7, 12000, 6.7, 15000, 3.7, 18000, 0.7, 20000, -0.8,
  )),
  mic('pencil', 'A-K C-451 B', 'Cardioid', 'fet', 'Overheads and strings · lifted air', points(
    20, -6, 50, -3.1, 140, -1.2, 290, -0.3, 1000, 0, 3600, 0, 6500, 0.8,
    9500, 2.9, 13200, 3.3, 16000, 2.5, 20000, -0.2,
  )),
  mic('pencil', 'Shur SM-81', 'Cardioid', 'clean', 'Acoustic detail · flat filter setting', points(
    20, -1, 45, -0.9, 130, -1.2, 280, -1, 630, 0, 1000, 0, 2300, -0.2,
    6000, 0, 12000, 0.2, 16000, 0, 20000, -2.5,
  )),
  mic('pencil', 'D-P 4006-A', 'Omni', 'clean', 'Free-field grid · flat low end, extended highs', points(
    20, -0.2, 50, 0, 1000, 0, 5000, 0.1, 9000, 0.3, 13300, 1.1, 16500, 0.7,
    20000, -2,
  ), { mm: 16 }),
  mic('pencil', 'D-P 4011 Cardioid', 'Cardioid', 'clean', 'Neutral on-axis reference · smooth off axis', points(
    20, -4, 40, -1.8, 80, -0.5, 200, 0, 1000, 0, 6500, 0.1, 10500, 0.7,
    14600, 0.6, 20000, -1.8,
  ), { mm: 12 }),
  mic('pencil', 'A-Tech AT-2020', 'Cardioid', 'fet', 'Side-address condenser · light bass and clear mids', points(
    20, -3.3, 33, -2.4, 80, -4.5, 180, -1.5, 500, -0.4, 1000, 0, 2400, 0.7,
    3900, 0.1, 6000, 1.4, 7700, 2.6, 9600, 1.5, 12700, 2.2, 16000, 0, 20000, -3.5,
  ), {
    mm: 16,
    cm: 30,
  }),
  mic('ribbon', 'Roy R-121', 'Figure 8', 'iron', 'Modern ribbon · weight below 60 Hz, gentle upper mids', points(
    20, -4, 30, 1.5, 50, 0.9, 100, -0.9, 460, -1.8, 1000, 0, 1500, 1.2,
    3000, 1.5, 7000, 0.5, 9800, 0, 14000, -1.7, 17000, -2.2, 20000, -0.6,
  )),
  mic('ribbon', 'Beyer M-160', 'Hypercardioid', 'iron', 'Directional double ribbon · forward and smooth', points(
    20, -22, 50, -10.5, 95, -3, 165, 1.7, 380, 0.5, 1000, 0, 1800, 1.2,
    3100, 1.3, 6500, 2.6, 8500, 1.4, 11700, -0.6, 15800, -1.6, 20000, -4.6,
  ), {
    mm: 13,
  }),
  mic('ribbon', 'Cole 4038-A', 'Figure 8', 'vintage', 'Classic broadcast ribbon · smooth brass and cymbals', points(
    20, -8, 36, -4, 80, 0.6, 130, 0.1, 190, 0.5, 460, -0.9, 650, 0.4,
    1000, 0, 2500, 0.5, 4400, 0.2, 7000, -1.4, 8700, -0.6, 12000, -2.7, 15000, -4.6,
    20000, -10,
  )),
  mic('ribbon', 'A-E R-44', 'Figure 8', 'vintage', 'Long ribbon · rounded attacks and dark top', points(
    20, -3, 50, -1.1, 200, -0.6, 500, 0, 1000, 0, 1500, -0.1, 2800, -1.7,
    5000, -0.6, 6100, -1.5, 9400, -6.3, 11800, -5, 16200, -13.4, 20000, -12.5,
  ), {
    cm: 150,
    mm: 8,
  }),
  mic('ribbon', 'A-E R-84', 'Figure 8', 'iron', 'Extended ribbon · softer proximity and more air', points(
    20, -2.5, 65, 0.4, 200, 0.3, 590, 0, 1000, 0, 1300, 0.2, 2300, -1,
    3400, -1, 5500, -1.8, 8200, -3, 12000, -4.4, 14500, -3, 20000, -6,
  ), {
    mm: 8,
    proximity: 0.68,
  }),
  mic('field', 'Senn MKH-416', 'Lobar', 'clean', 'Short interference tube · focused dialog', points(
    20, -13, 40, -6, 85, -0.7, 110, 0, 1000, 0, 3050, 0, 5500, 2,
    9200, 3.3, 12900, 2.8, 20000, 0,
  ), { mm: 15 }),
  mic('field', 'D-P 4060 Soft', 'Omni', 'clean', 'Miniature lavalier · soft boost grid', points(
    20, -1.3, 40, -0.3, 100, 0, 1000, 0, 4000, 0.4, 8000, 2.6, 11000, 3,
    16000, 2.9, 20000, 2.2,
  ), { mm: 5 }),
  mic('field', 'D-P 4060 High', 'Omni', 'clean', 'Chest placement · high boost grid', points(
    20, -1.3, 40, -0.3, 100, 0, 1000, 0, 3500, 0.3, 6400, 3.5, 9300, 7.8,
    12000, 10, 15400, 7.8, 20000, 3.4,
  ), { mm: 5 }),
  mic('field', 'Neu M-50 V', 'Omni', 'tube', 'Orchestral sphere · rising on-axis treble and narrow highs', points(
    20, 0, 1000, 0, 1500, 0.7, 3200, 3.5, 5100, 2.5, 8600, 4.3, 10400, 3.5,
    13700, 1, 16000, 0.3, 20000, -4,
  ), {
    mm: 40,
  }),
  mic('field', 'Shur Beta-91 A', 'Half-cardioid', 'fet', 'Boundary condenser · flat switch, raised attack', points(
    20, -3, 50, -1.8, 200, -1.3, 600, -0.8, 1000, 0, 3300, 1.3, 5100, 3.1,
    7900, 5.2, 9700, 3.9, 11300, -0.2, 13000, 0.2, 17500, -3.5, 20000, -4.5,
  ), {
    cm: 60,
    proximity: 0.55,
  }),
  mic('field', 'Shur 520-DX', 'Omni', 'bullet', 'High-impedance harmonica mic · narrow and gritty', points(
    20, -34, 65, -19, 100, -13.5, 180, -10.2, 310, -6, 610, -2, 1000, 0,
    1900, 0.6, 2650, 0.8, 3100, 0, 3700, 1.2, 4600, -6.4, 5000, -8.5, 8200, -22,
    20000, -44,
  ), {
    mm: 26,
  }),
  mic(
    'reference',
    neutral,
    'Omni',
    'clean',
    'Remove the estimated source tone without adding a new one.',
    flatResponse,
  ),
];

export function micFor(name: string) {
  const p = microphones.find((m) => m.name === name);
  if (!p) throw Error('Choose a microphone.');
  return p;
}
