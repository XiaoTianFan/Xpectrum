import type { ResolvedInsert } from './rack';

// First four measured rim modes (630, 1563, 2927, 4640 Hz) from
// Skeldon, Nadeau & Adams (1998). See docs/DEMO.md.
// The control interpolates between a harmonic series and *one* vessel,
// not a general predictor of the dimensions of a physical glass.
const ratios = [1, 1563 / 630, 2927 / 630, 4640 / 630];
const weight = [1, 0.79, 0.61, 0.46];
export const modeCount = ratios.length;

// The fundamental stays in the centre. Alternate the direction of the
// upper-mode pairs. No mono fold-down at the input or cross-channel leak.
export function modeHz(f: ResolvedInsert, mode: number, ear = 0) {
  const base = f.tuneHz * (1 + mode + (ratios[mode] - 1 - mode) * f.dispersion * 0.01);
  return ear && mode ? base * 2 ** (((mode % 2 ? ear : -ear) * f.splitCents) / 2400) : base;
}
export function modeSeconds(f: ResolvedInsert, mode: number) {
  return f.ringTime / (1 + f.absorption * 0.01 * mode * (1.6 + mode * 0.63));
}
export function modeAmplitude(f: ResolvedInsert, mode: number, hz: number, rate: number) {
  const nyquistFade = Math.min(1, Math.max(0, (0.48 - hz / rate) / 0.07));
  return weight[mode] * (1 - f.absorption * mode * 0.003) * nyquistFade;
}

// A damped complex rotation per ear. Interpolation between two poles
// inside the unit circle stays inside it, even on fast automation moves.
// Precompute endpoints only at control knots. No trig or allocation in tick.
class Pole {
  private x = 0;
  private y = 0;
  private real = 0;
  private imag = 0;
  private drive = 0;
  private dr = 0;
  private di = 0;
  private dg = 0;
  private left = 0;
  private r = 0;
  private i = 0;
  private g = 0;

  set(hz: number, rate: number, radius: number, force: number, frames: number) {
    const phase = (Math.PI * 2 * Math.min(hz, rate * 0.48)) / rate;
    const r = radius * Math.cos(phase),
      i = radius * Math.sin(phase);
    if (!frames) {
      this.real = r;
      this.imag = i;
      this.drive = force;
      this.left = 0;
    } else if (r !== this.r || i !== this.i || force !== this.g) {
      this.dr = (r - this.real) / frames;
      this.di = (i - this.imag) / frames;
      this.dg = (force - this.drive) / frames;
      this.left = frames;
    }
    this.r = r;
    this.i = i;
    this.g = force;
  }

  tick(input: number) {
    const x = this.real * this.x - this.imag * this.y + input * this.drive;
    this.y = this.imag * this.x + this.real * this.y;
    this.x = x;
    if (this.left && !--this.left) {
      this.real = this.r;
      this.imag = this.i;
      this.drive = this.g;
    } else if (this.left) {
      this.real += this.dr;
      this.imag += this.di;
      this.drive += this.dg;
    }
    return this.y;
  }

  reset() {
    this.x = this.y = this.left = 0;
    this.real = this.r;
    this.imag = this.i;
    this.drive = this.g;
  }

  get ringing() {
    return this.left > 0 || Math.abs(this.x) + Math.abs(this.y) > 1e-10;
  }
}

// Soft overload protection on the wet signal only. A sustained sine
// exactly on a mode can be orders of magnitude louder than a short hit.
const protect = (x: number) => x / Math.sqrt(1 + x * x);

export class Resonator {
  private poles = Array.from({ length: modeCount * 2 }, () => new Pole());
  constructor(private rate: number) {}
  reset() {
    for (let i = 0; i < this.poles.length; i++) this.poles[i].reset();
  }
  get ringing() {
    for (let i = 0; i < this.poles.length; i++) if (this.poles[i].ringing) return true;
    return false;
  }
  configure(f: ResolvedInsert, frames: number) {
    const gain = 1.4 * 10 ** (f.excitation / 20);
    for (let m = 0; m < modeCount; m++) {
      const radius = Math.exp(-Math.log(1000) / (this.rate * modeSeconds(f, m)));
      // Equalize energy for broadband excitation as decay and sample rate
      // change. Fade upper modes before Nyquist instead of folding them.
      const force = gain * Math.sqrt(1 - radius * radius);
      for (let side = 0; side < 2; side++) {
        const hz = modeHz(f, m, side ? 1 : -1);
        const amplitude = modeAmplitude(f, m, hz, this.rate);
        this.poles[m * 2 + side].set(hz, this.rate, radius * Math.min(1, amplitude * 12), force * amplitude, frames);
      }
    }
  }

  apply(l: Float64Array, r: Float64Array, start: number, end: number, mix: { next(): number }) {
    const p = this.poles;
    for (let j = start; j < end; j++) {
      const a = l[j],
        b = r[j],
        wet = mix.next();
      const x = p[0].tick(a) + p[2].tick(a) + p[4].tick(a) + p[6].tick(a);
      const y = p[1].tick(b) + p[3].tick(b) + p[5].tick(b) + p[7].tick(b);
      l[j] = a + (protect(x) - a) * wet;
      r[j] = b + (protect(y) - b) * wet;
    }
  }
}
