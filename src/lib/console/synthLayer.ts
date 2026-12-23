import type { SynthPatch } from './instrument';
import { Oscillator, sinUnit, type tables } from './synthWaves';
import { ModalBody } from './synthBody';
import type { Matrix } from './synthMotion';

const unit = (x: number) => Math.max(0, Math.min(1, x));

// A's ring carrier and detuned voices follow its spectral morph. Each
// needs an independent harmonic limit because their bandwidths differ.
class MorphVoice {
  private source = new Oscillator();
  private target = new Oscillator();
  private blend = false;
  set phase(value: number) {
    this.source.phase = value;
  }
  tune(waves: ReturnType<typeof tables>, target: ReturnType<typeof tables>, frequency: number, morphing: boolean) {
    this.blend = morphing && waves !== target;
    if (this.blend) {
      this.target.phase = this.source.phase;
      this.target.tune(target, frequency);
    }
    return this.source.tune(waves, frequency);
  }
  sample(frequency: number, offset: number, mix: number) {
    const primary = this.source.sample(frequency, offset);
    return this.blend ? primary + mix * (this.target.sample(frequency, offset) - primary) : primary;
  }
}

// All optional sources share one gain/crossfade stage. Each voice owns
// its accumulators. There are no buffers to allocate in the render loop.
export class Layers {
  private partials?: Float64Array;
  private index = 0;
  private frame = new Oscillator();
  private low = new MorphVoice();
  private high = new MorphVoice();
  private carrier = new MorphVoice();
  private body?: ModalBody;
  private subPhase = 0;
  private spread = 0;
  private detune = 1;
  private bodyLevel = 0;
  private morph = 0;
  private sub = 0;
  private unison = 0;
  private ring = 0;
  private dMorph = 0;
  private dBody = 0;
  private dSub = 0;
  private dUnison = 0;
  private dRing = 0;
  private lowLevel = 0;
  private highLevel = 0;
  private frequencyB = 1;
  private phaseB = 0;
  private startPhase = 0;
  private cold = true;
  private ringing = false;
  private bodyOnly = false;
  mid = 0;
  side = 0;
  dry = 1;

  prepareBody() {
    if (!this.body) {
      this.body = new ModalBody();
      this.partials = new Float64Array(32);
    }
  }

  reset(phase = 0) {
    this.cold = true;
    this.ringing = false;
    this.startPhase = phase;
    this.body?.reset(phase);
  }
  tune(
    p: SynthPatch,
    m: Matrix | undefined,
    waves: ReturnType<typeof tables>,
    target: ReturnType<typeof tables>,
    edge: number,
    effective: number,
    ratioB: number,
    detune: number,
    phaseA: number,
    phaseB: number,
    pitch: number,
    velocity: number,
    t0: number,
    t1: number,
    n: number,
  ) {
    const morph = unit(0.01 * p.morph + (m?.morph ?? 0));
    const body = unit(0.01 * p.body + (m?.body ?? 0));
    const unison = unit(0.01 * p.unison + (m?.unison ?? 0));
    const sub = 0.007 * p.sub * unit((0.495 - edge * 0.5) * 40);
    const ring = 0.01 * p.ring;
    const B = edge * ratioB;
    if (this.cold) {
      this.low.phase = (this.startPhase / detune + 0.27) % 1;
      this.high.phase = (this.startPhase * detune + 0.73) % 1;
      this.subPhase = (this.startPhase * 0.5) % 1;
      this.morph = morph;
      this.bodyLevel = body;
      this.unison = unison;
      this.sub = sub;
      this.ring = ring;
      this.cold = false;
    }
    this.dMorph = (morph - this.morph) / n;
    this.dBody = (body - this.bodyLevel) / n;
    this.dUnison = (unison - this.unison) / n;
    this.dSub = (sub - this.sub) / n;
    this.dRing = (ring - this.ring) / n;
    const morphing = !!morph || Math.abs(this.morph) > 1e-8;
    if (morphing) {
      this.frame.phase = phaseA;
      this.frame.tune(target, effective);
    } else this.morph = this.dMorph = 0;
    if (unison || Math.abs(this.unison) > 1e-8) {
      this.detune = detune;
      this.spread = p.spread * 0.01;
      this.lowLevel = this.low.tune(waves, target, edge / detune, morphing);
      this.highLevel = this.high.tune(waves, target, edge * detune, morphing);
    } else this.unison = this.dUnison = 0;
    if (ring || Math.abs(this.ring) > 1e-8) {
      // The ring oscillator is a sine at B's fundamental. Reserve its
      // bandwidth before picking the carrier's harmonic limit.
      this.frequencyB = ratioB;
      this.phaseB = phaseB;
      this.carrier.phase = phaseA;
      this.ringGain =
        this.carrier.tune(waves, target, (0.47 * effective) / Math.max(0.000001, 0.47 - B), morphing) *
        unit((0.47 - B) * 40);
    } else this.ring = this.dRing = 0;
    this.ringing = !!body || Math.abs(this.bodyLevel) > 1e-8;
    if (this.ringing) this.body.tune(p, pitch, velocity, edge, t0, t1, n);
    else this.bodyLevel = this.dBody = 0;
    this.bodyOnly =
      this.ringing &&
      !(
        this.morph ||
        this.dMorph ||
        this.ring ||
        this.dRing ||
        this.unison ||
        this.dUnison ||
        this.sub ||
        this.dSub ||
        this.dBody
      );
    if (this.bodyOnly) {
      this.dry = 1 - this.bodyLevel;
      this.side = 0;
    }
  }

  private ringGain = 0;

  beginBlock(n: number, step: number, increment: number) {
    this.index = 0;
    if (this.ringing) this.body.fill(this.partials, n, step, increment);
  }
  sample(a: number, f: number, pm: number) {
    // The acoustic instruments usually combine two oscillators with
    // the resonator alone. Keep the sub oscillator clock advancing so
    // that an automation change can enable it at any time.
    if (this.bodyOnly) {
      this.mid = this.bodyLevel * this.partials[this.index++];
      const phase = this.subPhase + f * 0.5;
      this.subPhase = phase < 1 ? phase : phase - Math.floor(phase);
      return a;
    }
    if (this.morph || this.dMorph) a += (this.frame.sample(f, pm) - a) * this.morph;
    if (this.ring || this.dRing) {
      a += (this.carrier.sample(f, pm, this.morph) * this.ringGain * sinUnit(this.phaseB) * Math.SQRT2 - a) * this.ring;
      const b = this.phaseB + f * this.frequencyB;
      this.phaseB = b < 1 ? b : b - Math.floor(b);
    }
    let side = 0;
    if (this.unison || this.dUnison) {
      const low = this.low.sample(f / this.detune, 0, this.morph) * this.lowLevel;
      const high = this.high.sample(f * this.detune, 0, this.morph) * this.highLevel;
      // Retain a center voice and widen the symmetric pair. At width
      // zero the pair sums to mono without changing its tuning.
      const mix = 0.7 * this.unison;
      a += mix * ((low + high) * 0.64 - a * 0.75);
      side = (low - high) * 0.64 * mix * this.spread;
    }
    this.side = side;
    this.dry = 1 - this.bodyLevel;
    this.mid =
      (this.ringing ? this.bodyLevel * this.partials[this.index++] : 0) +
      (this.sub ? this.sub * sinUnit(this.subPhase) : 0);
    const next = this.subPhase + f * 0.5;
    this.subPhase = next < 1 ? next : next - Math.floor(next);
    this.morph += this.dMorph;
    this.bodyLevel += this.dBody;
    this.unison += this.dUnison;
    this.sub += this.dSub;
    this.ring += this.dRing;
    return a;
  }
}
