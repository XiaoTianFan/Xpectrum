import { neutral, defaultMic, type AcousticPath, type Microphone, type Dynamics } from './hardware';
import { micFor, type MicProfile, type Pattern } from './micProfiles';
import { flatResponse, through, clamp, type Response } from './response';

const gradients: Record<Pattern, number> = {
  Omni: 0,
  Cardioid: 0.5,
  'Half-cardioid': 0.5,
  Supercardioid: 0.63,
  Hypercardioid: 0.75,
  Lobar: 0.63,
  'Figure 8': 1,
};
// Levels are expressed in recording dBFS. There is no known calibration
// from a digital file to pressure or recording preamp voltage. These mild
// electronics curves are creative controls, independent of the chart data.
const electronics: Record<MicProfile['color'], Dynamics> = {
  clean: { shape: 'soft', gain: 0.35, blend: 0.055, threshold: 5, ratio: 1, attack: 1, release: 14 },
  fet: { shape: 'soft', gain: 0.65, blend: 0.09, threshold: 2, ratio: 1.06, attack: 1, release: 22 },
  iron: { shape: 'tape', gain: 1.16, blend: 0.17, threshold: -2, ratio: 1.12, attack: 3, release: 41 },
  tube: { shape: 'tube', gain: 1.02, blend: 0.2, threshold: -3.5, ratio: 1.15, attack: 3, release: 63 },
  vintage: { shape: 'tape', gain: 1.62, blend: 0.25, threshold: -5, ratio: 1.24, attack: 3.5, release: 58 },
  bullet: { shape: 'diode', gain: 2.6, blend: 0.44, threshold: -8, ratio: 1.48, attack: 1.6, release: 66 },
};
const speed = 343;
const sinc = (x: number) => (Math.abs(x) < 1e-5 ? 1 : Math.sin(x) / x);

// 2 J1(x)/x for a circular effective aperture. Use the power series near
// zero, and smoothly floor beyond the main lobe. The deep secondary nulls
// of an ideal piston would be misleading for a real grille and housing.
function aperture(x: number) {
  if (x >= 3.8317) return 0.05;
  const z = -0.25 * x * x;
  let term = 1,
    value = 1;
  for (let k = 1; k <= 10; k++) {
    term *= z / (k * (k + 1));
    value += term;
  }
  return 0.05 + 0.95 * value * value;
}
function tubePower(x: number) {
  // Average a short line of inlets across a third-octave span. Keep a
  // leakage term for sound reaching the capsule by other paths.
  const y = (sinc(x * 0.8909) ** 2 + 2 * sinc(x) ** 2 + sinc(x * 1.1225) ** 2) * 0.25;
  return 0.04 + 0.96 * y;
}
export function polarPower(m: MicProfile, angle: number, hz: number) {
  const r = (angle * Math.PI) / 180;
  const w = gradients[m.pattern];
  const direct = 1 - w + w * Math.cos(r);
  const k = (Math.PI * hz) / speed;
  const apertureLoss = aperture(k * 0.001 * m.mm * Math.abs(Math.sin(r)));
  const tube = m.pattern === 'Lobar' ? tubePower(k * 0.16 * (1 - Math.cos(r))) : 1;
  return { axis: direct * direct, loss: apertureLoss * tube };
}

// Relative to the profile's normal, on-axis distance. A spherical wave's
// pressure gradient has a quadrature term proportional to 1/(kr). Keep
// this separate from the polar term. Distance changes timbre, not the
// recording level from the inverse-distance law.
export function placement(m: MicProfile, distance: number, angle: number): Response {
  const gradient = gradients[m.pattern] * m.proximity;
  if ((!gradient || distance === m.cm) && !angle) return flatResponse;
  const c = Math.cos((angle * Math.PI) / 180);
  const k = (gradient * speed * 100) / (2 * Math.PI);
  const near = (k * c) / Math.max(distance, 1),
    base = k / m.cm;
  return (hz) => {
    const f = Math.max(20, hz);
    const { axis, loss } = polarPower(m, angle, f);
    const power = ((axis + (near / f) ** 2) * loss) / (1 + (base / f) ** 2);
    const db = 10 * Math.log10(Math.max(1e-4, power));
    // Real ports limit the extreme close-up lift. Preserve the normal
    // gradient response up to 7 dB, then approach a 15 dB maximum.
    return db > 7 ? 7 + 8 * Math.tanh((db - 7) / 8) : db;
  };
}
export function micResponse(m: MicProfile, distance: number, angle: number): Response {
  if (m.name === neutral) return flatResponse;
  const offset = placement(m, distance, angle);
  return (hz) => m.tone(hz) + offset(hz);
}
export function micPreset(model: string, prev = defaultMic): Microphone {
  const target = micFor(model);
  return {
    ...defaultMic,
    source: prev.source,
    sourceDistance: prev.sourceDistance,
    sourceAngle: prev.sourceAngle,
    recovery: prev.recovery,
    match: prev.match,
    model,
    distance: target.cm,
  };
}
export function micSource(source: string, v: Microphone): Microphone {
  return { ...v, source, sourceDistance: micFor(source).cm, sourceAngle: 0 };
}
export function swapMics(v: Microphone): Microphone {
  return {
    ...v,
    source: v.model,
    sourceDistance: v.distance,
    sourceAngle: v.angle,
    model: v.source,
    distance: v.sourceDistance,
    angle: v.sourceAngle,
  };
}
export function micPath(v: Microphone): AcousticPath {
  const a = micFor(v.source),
    b = micFor(v.model);
  const same = a === b;
  const bypass =
    !v.amount ||
    (same &&
      (v.model === neutral ||
        ((!gradients[a.pattern] || v.distance === v.sourceDistance) && v.angle === v.sourceAngle)));
  const source = micResponse(a, v.sourceDistance, v.sourceAngle);
  const target = micResponse(b, v.distance, v.angle);
  return {
    source,
    target,
    bypass,
    tone: bypass ? flatResponse : through(source, target, clamp(v.amount, 0, 100) / 100, v.recovery),
    nonlinear: same || v.model === neutral ? undefined : electronics[b.color],
  };
}
