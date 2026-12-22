import type { LfoShape, ModSource, ModTarget, SynthPatch } from './instrument';
import { sin } from './synthWaves';

export function keyedNoise(index: number) {
  let x = Math.imul(index ^ (index >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  return (x ^ (x >>> 15)) / 2147483648;
}

export function motion(shape: LfoShape, cycles: number, seed: number) {
  if (shape === 'sine') return sin(cycles);
  const whole = Math.floor(cycles),
    phase = cycles - whole;
  switch (shape) {
    case 'triangle':
      return 1 - 4 * Math.abs(phase - 0.5);
    case 'rise':
      return 2 * phase - 1;
    case 'fall':
      return 1 - 2 * phase;
    case 'square':
      return phase < 0.5 ? 1 : -1;
    case 'random':
      return keyedNoise(whole + seed);
    case 'smooth': {
      const a = keyedNoise(whole + seed);
      return a + (keyedNoise(whole + seed + 1) - a) * phase * phase * (3 - 2 * phase);
    }
  }
}

export function envelopeAt(t: number, hold: number, attack: number, decay: number, sustain: number, release: number) {
  const on = Math.min(t, hold),
    level = sustain * 0.01;
  let gain = on < attack ? on / attack : level + (1 - level) * Math.exp((-6.907755278982137 * (on - attack)) / decay);
  if (t > hold) gain *= Math.max(0, (Math.exp((-6.907755278982137 * (t - hold)) / release) - 0.001) / 0.999);
  return gain;
}

// Route amounts are signed. LFOs, random and keyboard tracking are
// bipolar. Envelopes, velocity and the wheel are unipolar.
export class Matrix {
  cutoff = 0;
  morph = 0;
  pitch = 0;
  pan = 0;
  level = 0;
  resonance = 0;
  balance = 0;
  fm = 0;
  body = 0;
  noise = 0;
  unison = 0;
  drive = 0;
  private lfo1 = 0;
  private lfo2 = 0;
  private aux = 0;
  private amp = 0;
  private velocity = 0;
  private key = 0;
  private wheel = 0;
  private random = 0;

  evaluate(
    p: SynthPatch,
    t: number,
    hold: number,
    lfo: number,
    lfo2Phase: number,
    env: number,
    velocity: number,
    pitch: number,
    wheel: number,
    seed: number,
  ) {
    this.cutoff = this.morph = this.pitch = this.pan = this.level = this.resonance = 0;
    this.balance = this.fm = this.body = this.noise = this.unison = this.drive = 0;
    this.lfo1 = lfo;
    this.lfo2 = motion(p.motionB, lfo2Phase, seed + 37);
    this.aux = envelopeAt(t, hold, p.auxAttack, p.auxDecay, p.auxSustain, p.auxRelease);
    this.amp = env;
    this.velocity = velocity / 127;
    this.key = Math.max(-1, Math.min(1, (pitch - 60) / 48));
    this.wheel = wheel / 100;
    this.random = keyedNoise(seed);
    if (p.depth1) this.route(p.source1, p.dest1, p.depth1);
    if (p.depth2) this.route(p.source2, p.dest2, p.depth2);
    if (p.depth3) this.route(p.source3, p.dest3, p.depth3);
    if (p.depth4) this.route(p.source4, p.dest4, p.depth4);
  }
  private route(source: ModSource, target: ModTarget, amount: number) {
    const value = this[source] * amount * 0.01;
    switch (target) {
      case 'cutoff':
        this.cutoff += 72 * value;
        break;
      case 'morph':
        this.morph += value;
        break;
      case 'pitch':
        this.pitch += 12 * value;
        break;
      case 'pan':
        this.pan += value;
        break;
      case 'level':
        this.level += value;
        break;
      case 'resonance':
        this.resonance += value * 7.5;
        break;
      case 'balance':
        this.balance += value;
        break;
      case 'fm':
        this.fm += value * 8;
        break;
      case 'body':
        this.body += value;
        break;
      case 'noise':
        this.noise += value;
        break;
      case 'unison':
        this.unison += value;
        break;
      case 'drive':
        this.drive += value * 30;
        break;
    }
  }
}

// First-order antiderivative antialiasing of a cubic soft clipper.
// For two samples inside the knee, factor the divided difference to
// avoid subtracting nearly equal values. Use the continuous primitive
// across the knee. The original signal bypasses this stage at zero drive.
function integral(x: number) {
  const a = Math.abs(x),
    x2 = x * x;
  return a < 1 ? x2 * (0.5 - x2 / 12) : a * (2 / 3) - 0.25;
}
export function soften(x: number, previous: number) {
  if (Math.abs(x) <= 1 && Math.abs(previous) <= 1) return (x + previous) * (0.5 - (x * x + previous * previous) / 12);
  if (x >= 1 && previous >= 1) return 2 / 3;
  if (x <= -1 && previous <= -1) return -2 / 3;
  if (Math.abs(x - previous) < 1e-7) return x < 0 ? -2 / 3 : 2 / 3;
  return (integral(x) - integral(previous)) / (x - previous);
}
