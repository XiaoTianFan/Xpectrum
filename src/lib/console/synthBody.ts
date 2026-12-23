import type { BodyModel, SynthPatch } from './instrument';
import { sinUnit } from './synthWaves';

// Eight damped modes in parallel. The partial ratios are measured from
// the sounding fundamental. A stiff string's first partial must stay at
// the played pitch as stiffness and strike position change.
const modes = 8;
type Profile = { ratios: readonly number[]; levels: readonly number[]; stiffness: number; sustain: number };
const harmonics = [1, 2, 3, 4, 5, 6, 7, 8];
const material: Record<BodyModel, Profile> = {
  hammer: { ratios: harmonics, levels: [1, 0.71, 0.49, 0.36, 0.25, 0.17, 0.14, 0.12], stiffness: 0.0035, sustain: 0 },
  pluck: { ratios: harmonics, levels: [1, 0.57, 0.38, 0.27, 0.22, 0.18, 0.14, 0.12], stiffness: 0.0012, sustain: 0 },
  // Tuned bars emphasize the double octave. The bell has distinct hum,
  // prime and minor-third components. The skin follows circular modes.
  bar: {
    ratios: [1, 3.99, 9.88, 15.3, 21.4, 27.9, 34.8, 42.7],
    levels: [1, 0.48, 0.22, 0.17, 0.12, 0.08, 0.05, 0.038],
    stiffness: 0.008,
    sustain: 0,
  },
  bell: {
    ratios: [1, 2.002, 2.394, 3.013, 4.021, 5.42, 6.56, 8.54],
    levels: [0.81, 0.58, 0.49, 0.34, 0.37, 0.21, 0.22, 0.11],
    stiffness: 0.038,
    sustain: 0,
  },
  skin: {
    ratios: [1, 1.593, 2.136, 2.295, 2.653, 2.918, 3.156, 3.502],
    levels: [1, 0.77, 0.36, 0.31, 0.29, 0.14, 0.09, 0.06],
    stiffness: 0.048,
    sustain: 0,
  },
  bow: { ratios: harmonics, levels: [1, 0.79, 0.54, 0.72, 0.45, 0.26, 0.19, 0.24], stiffness: 0.0008, sustain: 0.75 },
  pipe: { ratios: harmonics, levels: [1, 0.12, 0.49, 0.07, 0.28, 0.05, 0.15, 0.11], stiffness: 0.0003, sustain: 0.86 },
  plate: {
    ratios: [1, 1.459, 2.51, 3.54, 4.29, 6.36, 8.14, 11.37],
    levels: [1, 0.39, 0.61, 0.26, 0.52, 0.18, 0.23, 0.16],
    stiffness: 0.062,
    sustain: 0,
  },
};

export class ModalBody {
  // Allocate these only for patches which actually use the modal layer.
  readonly ratio = new Float64Array(modes);
  readonly level = new Float64Array(modes);
  readonly fall = new Float64Array(modes);
  private gain = new Float64Array(modes);
  private delta = new Float64Array(modes);
  private phase = new Float64Array(modes);
  private startPhase = 0;
  private cold = true;
  private model: BodyModel;
  private strike = -1;
  private stiffness = -1;
  private damping = -1;
  private pitch = -1;
  private velocity = -1;
  private active = 0;

  reset(phase = 0) {
    this.startPhase = phase;
    this.cold = true;
    this.active = 0;
  }

  // The diagram and the audio engine share the same modal calculation.
  profile(p: SynthPatch, pitch: number, velocity: number) {
    const model = p.bodyModel;
    if (
      model === this.model &&
      p.strike === this.strike &&
      p.stiffness === this.stiffness &&
      p.damping === this.damping &&
      pitch === this.pitch &&
      velocity === this.velocity
    )
      return;
    const { ratios, levels, stiffness } = material[model];
    this.model = model;
    this.strike = p.strike;
    this.stiffness = p.stiffness;
    this.damping = p.damping;
    this.pitch = pitch;
    this.velocity = velocity;
    const B = stiffness * (0.01 * p.stiffness) ** 2;
    const tilt = 0.35 + 0.65 * Math.sqrt(velocity / 127);
    const key = 2 ** ((pitch - 60) / 51);
    let total = 0;
    for (let i = 0; i < modes; i++) {
      const n = i + 1;
      this.ratio[i] = ratios[i] * Math.sqrt((1 + B * n * n) / (1 + B));
      const contact = Math.sin(n * Math.PI * 0.01 * p.strike);
      // Moving the exciter through a modal node suppresses that partial.
      const shape = model === 'pluck' || model === 'hammer' ? contact : 0.54 + 0.46 * contact;
      const gain = (this.level[i] = levels[i] * shape * (i === 0 ? 1 : tilt ** (i * 0.38)));
      this.fall[i] = Math.LN10 * 3 * key * (1 + i * 0.011 * p.damping);
      total += gain * gain;
    }
    const normalize = 0.69 / Math.sqrt(Math.max(0.00001, total));
    for (let i = 0; i < modes; i++) this.level[i] *= normalize;
  }

  decay(p: SynthPatch, index: number, ms: number) {
    const floor = material[p.bodyModel].sustain;
    return floor + (1 - floor) * Math.exp((-this.fall[index] * ms) / p.bodyTime);
  }

  // A modal impulse response is a sum of decaying sinusoids. Integrate
  // phase under bends, but calculate decay from absolute time. Moving a
  // control or seeking never requires replaying the entire attack.
  tune(p: SynthPatch, pitch: number, velocity: number, edge: number, start: number, end: number, count: number) {
    this.profile(p, pitch, velocity);
    const floor = material[p.bodyModel].sustain;
    const t1 = end / p.bodyTime,
      t0 = start / p.bodyTime;
    let active = 0;
    for (let i = 0; i < modes; i++) {
      const freq = edge * this.ratio[i];
      // Fade partials within the final 5% of the digital bandwidth.
      const base = this.level[i] * Math.max(0, Math.min(1, (0.49 - freq) * 20));
      const target = base * (floor + (1 - floor) * Math.exp(-this.fall[i] * t1));
      if (this.cold) {
        const cycles = this.startPhase * this.ratio[i];
        this.phase[i] = cycles - Math.floor(cycles);
        this.gain[i] = base * (floor + (1 - floor) * Math.exp(-this.fall[i] * t0));
      }
      this.delta[i] = (target - this.gain[i]) / count;
      if (Math.abs(target) + Math.abs(this.gain[i]) > 1e-6) active = i + 1;
    }
    this.active = active;
    this.cold = false;
  }

  // Render each partial across this control interval. Its phase,
  // harmonic ratio and envelope stay in registers throughout, and we
  // accumulate in the original partial order for identical rounding.
  fill(out: Float64Array, n: number, step: number, increment: number) {
    out.fill(0, 0, n);
    for (let i = 0; i < this.active; i++) {
      let phase = this.phase[i],
        gain = this.gain[i],
        speed = step;
      const ratio = this.ratio[i],
        delta = this.delta[i];
      if (increment === 0) {
        const increment = step * ratio;
        for (let k = 0; k < n; k++) {
          out[k] += sinUnit(phase) * gain;
          const next = phase + increment;
          phase = next < 1 ? next : next - Math.floor(next);
          gain += delta;
        }
      } else
        for (let k = 0; k < n; k++) {
          out[k] += sinUnit(phase) * gain;
          const next = phase + speed * ratio;
          phase = next < 1 ? next : next - Math.floor(next);
          gain += delta;
          speed += increment;
        }
      this.phase[i] = phase;
      this.gain[i] = gain;
    }
  }
}
