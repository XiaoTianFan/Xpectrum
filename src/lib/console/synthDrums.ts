// General MIDI percussion key assignments. Each key selects synthesis
// coefficients for a damped tone, inharmonic overtones and filtered noise.
// No samples, external sound banks or first-note network requests.
function model(
  frequency: number,
  decay: number,
  noise: number,
  noiseMs: number,
  sweep: number,
  sweepMs: number,
  depth: number,
  ratio: number,
  pan = 0,
  treble = 0,
  clap = false,
) {
  return { frequency, decay, noise, noiseMs, sweep, sweepMs, depth, ratio, pan, treble, clap };
}
function voice(p: number, electronic: boolean) {
  switch (p) {
    case 35:
    case 36:
      return model(
        (electronic ? 45 : 56) + (p === 35 ? -3 : 0),
        electronic ? 960 : 530,
        electronic ? 0.05 : 0.26,
        42,
        electronic ? 32 : 24,
        117,
        electronic ? 0.05 : 0.36,
        2.3,
      );
    case 37:
      return model(476, 113, 0.32, 117, 3, 35, 3.8, 1.48, -0.3, 0.6);
    case 38:
    case 40:
      return model(
        p === 38 ? 187 : 240,
        electronic ? 390 : 300,
        electronic ? 0.76 : 0.84,
        650,
        6,
        90,
        1.4,
        1.76,
        -0.1,
        0.42,
      );
    case 39:
      return model(480, 330, 0.965, 620, 0, 90, 4, 5.346, 0.23, 0.92, true);
    case 41:
    case 43:
    case 45:
    case 47:
    case 48:
    case 50:
      return model(86 * 2 ** ((p - 41) / 8), 680, electronic ? 0.04 : 0.2, 115, 6, 240, 0.54, 1.63, (p - 46) / 5);
    case 42:
    case 44:
    case 46:
      return model(
        electronic ? 1301 : 1593,
        p === 46 ? 990 : p === 44 ? 161 : 119,
        electronic ? 0.71 : 0.89,
        0,
        0,
        0,
        3.8,
        1.415,
        -0.64,
        1,
      );
    case 49:
    case 51:
    case 52:
    case 55:
    case 57:
    case 59:
      return model(
        690 + (p - 49) * 61,
        p === 55 ? 890 : 2800,
        p === 51 || p === 59 ? 0.62 : 0.83,
        0,
        0,
        0,
        5.8,
        2.327,
        p % 3 === 0 ? 1 : -0.9,
        1,
      );
    case 53:
    case 56:
    case 67:
    case 68:
      return model(
        p === 53 ? 780 : p === 56 ? 539 : p === 67 ? 918 : 651,
        410,
        0.11,
        120,
        0,
        0,
        2.26,
        p === 53 ? 1.83 : 1.498,
        -0.35,
        0.45,
      );
    case 54:
    case 69:
    case 70:
    case 73:
    case 74:
      return model(1700, p === 54 ? 560 : p === 74 ? 430 : 180, 0.94, 0, 0, 0, 4.25, 1.92, 0.63, 1);
    case 58:
      return model(160, 580, 0.68, 380, 18, 44, 4, 2.22, 0.29, 0.83, true);
    case 60:
    case 61:
    case 62:
    case 63:
    case 64:
    case 65:
    case 66:
      return model(
        [418, 331, 288, 270, 204, 319, 257][p - 60],
        p === 62 ? 123 : 425,
        0.17,
        86,
        3,
        140,
        0.78,
        1.7,
        p % 2 === 0 ? -0.5 : 0.5,
        0.16,
      );
    case 71:
    case 72:
      return model(p === 71 ? 1775 : 1460, p === 71 ? 143 : 621, 0.04, 0, 7, 146, 0.9, 1.01, 0.69);
    case 75:
    case 76:
    case 77:
      return model([2240, 732, 527][p - 75], 112, 0.18, 50, 2, 40, 0.82, 1.59, 0.37, 0.63);
    case 78:
    case 79:
      return model(p === 78 ? 330 : 270, p === 78 ? 90 : 410, 0.3, 280, 7, 240, 1.08, 1.999, -0.55);
    case 80:
    case 81:
      return model(2250, p === 80 ? 126 : 1750, 0.17, 185, 0, 0, 1.87, 1.414, 0.65, 0.83);
    default:
      return model(440 * 2 ** ((p - 69) / 12), 545, 0.23, 126, 5, 75, 1.09, 1.621, (p % 4) * 0.4 - 0.6, 0.3);
  }
}
export type Drum = ReturnType<typeof model>;
const banks = new Map<boolean, Drum[]>();
export function drumMap(electronic: boolean) {
  let bank = banks.get(electronic);
  if (!bank) {
    bank = Array.from({ length: 128 }, (_, p) => voice(p, electronic));
    banks.set(electronic, bank);
  }
  return bank;
}
