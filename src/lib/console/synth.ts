// Shared by the Console worklet, the key preview and offline rendering.
// There is no wall clock or random state. Note starts and key releases are
// expressed on the render grid. Modulation runs on an independent fixed
// grid, so splitting an audio callback never changes the rendered samples.
import { LaneCursor } from './lanePlayback';
import {
  instrumentAutomation,
  instrumentDiscreteAutomation,
  waveforms,
  bodyModels,
  filterModes,
  kits,
  lfoShapes,
  modSources,
  modTargets,
  modSlots,
  synthDefaults,
  maxVoices,
  midiFrequency,
  type InstrumentCurves,
  type Expression,
  type InstrumentState,
  type MidiGesture,
  type MidiNote,
  type SynthParameter,
  type SynthSwitch,
  type SynthPatch,
} from './instrument';
import { changedSpan } from './arrayEdit';
import { Oscillator, sin, sinUnit, tables } from './synthWaves';
import { drumMap, type Drum } from './synthDrums';
import { Layers } from './synthLayer';
import { keyedNoise as noise, Matrix, motion, soften } from './synthMotion';

const TAU = 2 * Math.PI;
const cutoffDepth = 6.907755278982137; // -60 dB
const limit = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
const decay = (ms: number, t: number) => (!ms ? 1 : Math.exp((-cutoffDepth * t) / ms));
const frame = (seconds: number, rate: number) => Math.round(seconds * rate + 1e-5);
// Live input, an initial controller value and recorded CC1 all carry the
// original seven-bit value. The wheel defaults to one semitone of vibrato
// and can also act independently as a unipolar source in the matrix.
const vibratoCents = (cc1: number) => (cc1 * 100) / 127;
// The patch supplies a reversible trim. A wheel can be different for
// every held note, so combine it here, before the modulation matrix.
// Neither the live controller nor any recorded expression is rewritten.
const wheelBend = (p: SynthPatch, bend: number) => (p.bendOffset ? limit(bend + p.bendOffset, -2, 2) : bend);
const wheelMod = (p: SynthPatch, depth: number) =>
  p.modOffset ? limit(depth + vibratoCents(p.modOffset), 0, 100) : depth;

function envelope(p: SynthPatch, t: number, hold: number, drum?: Drum) {
  const on = Math.min(t, hold),
    d = p.decay * (drum ? drum.decay / 1000 : 1);
  const sustain = 0.01 * p.sustain;
  let gain = on < p.attack ? on / p.attack : sustain + (1 - sustain) * decay(d, on - p.attack);
  if (t > hold) gain *= Math.max(0, (decay(p.release, t - hold) - 0.001) / 0.999);
  return gain;
}

class Tone {
  a: ReturnType<typeof tables>;
  b: ReturnType<typeof tables>;
  frame: ReturnType<typeof tables>;
  kit?: Drum[];
  patch: SynthPatch;
  gain: number;
  transpose: number;
  overtone: number;
  wobble: number;
  sweep: number;
  detune: number;
  layered = false;
  constructor(patch: SynthPatch) {
    this.set(patch);
  }
  set(p: SynthPatch) {
    this.patch = { ...synthDefaults, ...p };
    this.tuning();
    this.a = tables(p.a);
    this.b = tables(p.b);
    this.frame = tables(this.patch.frameWave);
    this.kit = p.kit === 'off' ? undefined : drumMap(p.kit === 'electronic');
  }
  // Derive pitch and level ratios once per patch revision for every voice.
  tuning() {
    const p = this.patch;
    this.gain = 10 ** (p.volume / 20);
    this.transpose = 2 ** (p.pitch / 12);
    this.overtone = 2 ** ((p.interval + p.detune / 100) / 12);
    this.wobble = 2 ** (p.vibrato / 1200) - 1;
    this.sweep = 2 ** (p.sweep / 12) - 1;
    this.detune = 2 ** (p.unisonTune / 1200);
  }
}

class Voice {
  id = '';
  pitch = 0;
  age = 0;
  active = false;
  live = false;
  channel = -1;
  private expression?: Expression[];
  private nextExpression = 0;
  private bend = 0;
  private modulation = 0;
  private rateA = 0;
  private rateB = 0;
  private biasA = 0;
  private biasB = 0;
  private velocityDrop = 0;
  private velocity = 0;
  private route = new Matrix();
  private layers?: Layers;
  private layerActive = false;
  private panL = 1;
  private panR = 1;
  private panStepL = 0;
  private panStepR = 0;
  private drive = 0;
  private dryDrive = 1;
  private wetDrive = 0;
  private driveL = 0;
  private driveR = 0;
  private noiseLP = 0;
  private noiseLow = 0;
  private noiseDry = 1;
  private noiseHigh = 0;
  private noisePole: number;
  private noiseGain: number;
  private baseHz = 440;
  private hold = 0;
  private seed = 0;
  private a = new Oscillator();
  private b = new Oscillator();
  private mod = 0;
  private remaining = 0;
  private amp = 0;
  private ampStep = 0;
  private frequency = 0;
  private increment = 0;
  private depth = 0;
  private depthStep = 0;
  private modStep = 0;
  private overtone = 1;
  private air = 0;
  private airStep = 0;
  private prev = 0;
  private aL = 0;
  private aR = 0;
  private bL = 0;
  private bR = 0;
  private mixRamp = false;
  private stepAL = 0;
  private stepAR = 0;
  private stepBL = 0;
  private stepBR = 0;
  private modulated = false;
  private mode = 0;
  private blend = 0;
  private input = 0;
  private damping = 0;
  private z1L = 0;
  private z2L = 0;
  private z1R = 0;
  private z2R = 0;
  private lastL = 0;
  private lastR = 0;
  private previousL = 0;
  private previousR = 0;
  private fading = 0;
  private switched = false;

  constructor(
    private rate: number,
    private control: number,
  ) {
    this.noisePole = Math.exp((-TAU * 1500) / rate);
    this.noiseGain = Math.sqrt((1 + this.noisePole) / (1 - this.noisePole));
  }

  prepareLayers(body: boolean) {
    if (!this.layers) this.layers = new Layers();
    if (body) this.layers.prepareBody();
  }

  begin(
    id: string,
    pitch: number,
    velocity: number,
    hold: number,
    live: boolean,
    age: number,
    tone: Tone,
    expression?: Expression[],
    gesture?: MidiGesture,
  ) {
    const p = tone.patch;
    this.previousL = this.active ? this.lastL : 0;
    this.previousR = this.active ? this.lastR : 0;
    this.fading = this.active ? this.control * 2 : 0;
    this.switched = false;
    this.id = id;
    this.active = true;
    this.live = live;
    this.channel = gesture?.channel ?? -1;
    this.bend = gesture?.bend ?? 0;
    this.modulation = vibratoCents(gesture?.modulation ?? 0);
    this.biasA = this.biasB = 0;
    this.rateA = 0.001 * p.rate;
    this.rateB = 0.001 * p.lfo2Rate;
    this.expression = expression;
    this.nextExpression = 0;
    this.pitch = pitch;
    this.hold = hold;
    this.velocityDrop = (1 - (velocity / 127) ** 1.35) * 0.01;
    this.velocity = velocity;
    this.baseHz = midiFrequency(pitch);
    this.seed = pitch * 65537 + velocity * 131;
    this.remaining = 0;
    this.amp = this.frequency = NaN;
    this.z1L = this.z2L = this.z1R = this.z2R = this.prev = 0;
    this.noiseLP = this.driveL = this.driveR = 0;
    this.panL = this.panR = 1;
    this.layerActive = tone.layered;
    this.a.phase = this.b.phase = this.mod = 0;

    // Warm a bounded history on arbitrary seeks. Never walk through the
    // whole clip on the realtime thread. Full offline preroll uses the
    // continuous filter state instead.
    const from = Math.max(0, age - (age % this.control) - 8 * this.control);
    this.age = from;
    if (from) {
      if (expression) this.controls();
      const drum = tone.kit?.[pitch],
        t = from / this.rate;
      const base = (drum?.frequency ?? this.baseHz) * 2 ** ((p.pitch + wheelBend(p, this.bend)) / 12);
      const hz = TAU * p.rate;
      const advance =
        t +
        ((2 ** ((p.vibrato + wheelMod(p, this.modulation) * p.wheelVibrato * 0.01) / 1200) - 1) *
          (1 - Math.cos(hz * t))) /
          hz;
      const slope = (drum?.sweepMs ?? p.sweepTime) / (1000 * cutoffDepth);
      const sweep = slope ? (2 ** (((drum?.sweep ?? 0) + p.sweep) / 12) - 1) * slope * (1 - Math.exp(-t / slope)) : 0;
      const phase = base * (advance + sweep);
      this.a.phase = phase % 1;
      this.b.phase = (phase * 2 ** ((p.interval + p.detune / 100) / 12)) % 1;
      this.mod = (phase * (drum?.ratio ?? 1) * p.ratio) % 1;
      if (tone.layered) this.layers.reset(phase);
    } else if (tone.layered) this.layers.reset();
    if (age > from) this.write(tone, null, null, 0, age - from);
  }
  off() {
    // A down/up pair can arrive during one audio callback, especially on
    // a cold context. Leave a minimum audible attack in this case.
    this.hold = Math.min(this.hold, Math.max(this.age, Math.ceil(this.rate * 0.002)));
    this.remaining = 0;
  }
  controlChange(event: MidiGesture) {
    this.bend = event.bend ?? 0;
    this.modulation = vibratoCents(event.modulation ?? 0);
    this.remaining = 0;
  }
  sounding() {
    return this.age < this.hold;
  }
  private controls() {
    const points = this.expression;
    while (this.nextExpression < points.length) {
      const p = points[this.nextExpression];
      const delay = Math.round(p.at * this.hold) - this.age;
      if (delay > 0) return delay;
      this.bend = p.bend;
      this.modulation = vibratoCents(p.modulation);
      this.nextExpression++;
    }
    return Infinity;
  }
  stop() {
    this.active = this.live = false;
  }
  retune() {
    // Start using the new shape on this frame. Cancel its initial sample
    // discontinuity over a short ramp without restarting the oscillator.
    if (!this.active) return;
    this.switched = true;
    this.remaining = 0;
    this.z1L = this.z2L = this.z1R = this.z2R = 0;
  }
  get tailL() {
    return this.lastL;
  }
  get tailR() {
    return this.lastR;
  }
  priority() {
    return (this.age >= this.hold ? 1e12 : 0) + this.age;
  }

  private tune(tone: Tone) {
    const p = tone.patch,
      drum = tone.kit?.[this.pitch];
    const ending = this.hold + frame(p.release / 1000, this.rate);
    if (this.age >= ending) {
      this.stop();
      return;
    }
    const ms = 1000 / this.rate;
    let count = Math.min(this.control, ending - this.age);
    if (this.expression) count = Math.min(count, this.controls());
    const attackEnd = frame(p.attack / 1000, this.rate);
    if (this.age < attackEnd) count = Math.min(count, attackEnd - this.age);
    if (this.age < this.hold) count = Math.min(count, this.hold - this.age);
    this.remaining = count;
    const t = this.age * ms,
      end = (this.age + count) * ms,
      hold = this.hold * ms;
    const env = envelope(p, t, hold, drum),
      envEnd = envelope(p, end, hold, drum);
    // A rate edit changes the phase slope. Preserve accumulated cycles
    // so that speeding up a long held note never jumps to a new phase.
    const speed = 0.001 * p.rate,
      second = 0.001 * p.lfo2Rate;
    if (speed !== this.rateA) {
      this.biasA += t * (this.rateA - speed);
      this.rateA = speed;
    }
    if (second !== this.rateB) {
      this.biasB += t * (this.rateB - second);
      this.rateB = second;
    }
    const s = motion(p.motionA, speed * t + this.biasA, this.seed) * (p.lfoFade ? Math.min(1, t / p.lfoFade) : 1),
      e = motion(p.motionA, speed * end + this.biasA, this.seed) * (p.lfoFade ? Math.min(1, end / p.lfoFade) : 1);
    const modulation = wheelMod(p, this.modulation);
    const m = p.depth1 || p.depth2 || p.depth3 || p.depth4 ? this.route : undefined;
    m?.evaluate(p, end, hold, e, second * end + this.biasB, envEnd, this.velocity, this.pitch, modulation, this.seed);
    const panL = 1 - limit(m?.pan ?? 0, 0, 1),
      panR = 1 + limit(m?.pan ?? 0, -1, 0);
    const fresh = !Number.isFinite(this.amp);
    const glide = !fresh && (!!m || this.modulated);
    this.modulated = !!m;
    if (fresh) {
      this.panL = panL;
      this.panR = panR;
    }
    this.panStepL = (panL - this.panL) / count;
    this.panStepR = (panR - this.panR) / count;
    const velocity = 1 - this.velocityDrop * p.sensitivity;
    const strength = tone.gain * velocity * limit(1 + (m?.level ?? 0), 0, 2);
    const tremolo = 0.005 * p.tremolo;
    // Preserve the previous sample ramp across automation/control ticks.
    // Recalculating both endpoints would step the output on gain changes.
    if (fresh) this.amp = strength * env * (1 - tremolo * (1 + s));
    this.ampStep = (strength * envEnd * (1 - tremolo * (1 + e)) - this.amp) / count;

    // Independent, slow pitch wander per key, repeatable on export.
    const drift = p.drift
      ? 0.01 *
        p.drift *
        (0.65 * sin(0.000173 * end + this.seed * 0.013) + 0.35 * sin(0.000317 * end + this.seed * 0.047))
      : 0;
    const bend = wheelBend(p, this.bend) + drift + (m?.pitch ?? 0);
    const ratio = bend ? 2 ** ((p.pitch + bend) / 12) : tone.transpose;
    const fundamental = ((drum?.frequency ?? this.baseHz) * ratio) / this.rate;
    const sweep = drum?.sweep ? 2 ** ((drum.sweep + p.sweep) / 12) - 1 : tone.sweep;
    const pitchTime = drum?.sweepMs ?? p.sweepTime;
    const wobble = modulation ? 2 ** ((p.vibrato + modulation * 0.01 * p.wheelVibrato) / 1200) - 1 : tone.wobble;
    if (fresh || !(p.drift || m?.pitch))
      this.frequency = fundamental * Math.max(0, 1 + (sweep ? sweep * decay(pitchTime, t) : 0) + wobble * s);
    const target = fundamental * Math.max(0, 1 + (sweep ? sweep * decay(pitchTime, end) : 0) + wobble * e);
    this.increment = (target - this.frequency) / count;
    this.overtone = tone.overtone;
    this.modStep = p.ratio * (drum?.ratio ?? 1);
    const edge = Math.max(1e-10, this.frequency, target);
    // Bound FM according to the carrier and estimated significant
    // sidebands. Keep the unmodulated fundamental at high pitches.
    const maxDepth = Math.max(0, (0.46 / edge - 1) / this.modStep - 1);
    const fm = limit(p.fm + (m?.fm ?? 0), 0, 8);
    const depth = fm ? Math.min(maxDepth, fm * (drum?.depth ?? 1) * decay(p.fmDecay, t)) : 0;
    if (glide && Math.abs(depth / TAU - this.depth) > 1e-9) {
      this.depth = Math.min(this.depth, maxDepth / TAU);
      this.depthStep = (depth / TAU - this.depth) / count;
    } else {
      this.depth = depth / TAU;
      this.depthStep = 0;
    }
    const bandDepth = this.depthStep ? Math.max(depth, this.depth * TAU) : depth;
    const effective = edge * (1 + bandDepth * this.modStep);
    const balance = limit(0.01 * p.balance + (m?.balance ?? 0), 0, 1);
    const volA = this.a.tune(tone.a, effective) * (1 - balance);
    const volB = this.b.tune(tone.b, edge * this.overtone) * balance;
    const pan = 0.01 * p.spread;
    const amount = limit(0.01 * p.noise + (m?.noise ?? 0), 0, 1);
    const noiseMix = drum ? Math.min(1, 2 * amount * drum.noise) : amount;
    const mixL = (1 - noiseMix) * (drum ? 1 - Math.max(0, pan * drum.pan) : 1);
    const mixR = (1 - noiseMix) * (drum ? 1 + Math.min(0, pan * drum.pan) : 1);
    const width = pan * (1 - limit(0.01 * p.unison + (m?.unison ?? 0), 0, 1));
    const aL = volA * mixL,
      aR = volA * mixR * (drum ? 1 : 1 - width),
      bL = volB * mixL * (drum ? 1 : 1 - pan),
      bR = volB * mixR;
    // A random or square modulator can jump between extremes. Interpolate
    // both stereo gains over the tick instead of switching source samples.
    this.mixRamp =
      glide &&
      edge < 0.46 &&
      edge * this.overtone < 0.46 &&
      Math.abs(aL - this.aL) + Math.abs(aR - this.aR) + Math.abs(bL - this.bL) + Math.abs(bR - this.bR) > 1e-8;
    if (this.mixRamp) {
      this.stepAL = (aL - this.aL) / count;
      this.stepAR = (aR - this.aR) / count;
      this.stepBL = (bL - this.bL) / count;
      this.stepBR = (bR - this.bR) / count;
    } else {
      this.aL = aL;
      this.aR = aR;
      this.bL = bL;
      this.bR = bR;
    }
    if (tone.layered) {
      if (!this.layerActive) this.layers.reset(this.a.phase);
      this.layers.tune(
        p,
        m,
        tone.a,
        tone.frame,
        edge,
        effective,
        this.overtone,
        tone.detune,
        this.a.phase,
        this.b.phase,
        this.pitch,
        this.velocity,
        t,
        end,
        count,
      );
    }
    this.layerActive = tone.layered;
    // Blend with a low-pass or decorrelated difference, with energy
    // compensation so adjusting color does not also act as a volume dial.
    const tint = 0.01 * p.noiseColor;
    this.noiseLow = Math.max(0, -tint) * this.noiseGain;
    this.noiseHigh = Math.max(0, tint) * Math.SQRT1_2;
    this.noiseDry = 1 - Math.abs(tint) + this.noiseHigh;
    const noiseTime = p.noiseDecay || drum?.noiseMs || 0;
    if (!glide || drum?.clap) this.air = noiseMix ? noiseMix * decay(noiseTime, t) : 0;
    this.airStep = ((noiseMix ? noiseMix * decay(noiseTime, end) : 0) - this.air) / count;
    if (drum?.clap && t < 54) this.air *= 0.35 + 0.65 * decay(32, t % 14);

    const drive = limit(p.drive + (m?.drive ?? 0), 0, 30);
    if (drive) {
      const wet = Math.min(1, drive / 8);
      this.drive = 10 ** (drive / 20);
      this.dryDrive = 1 - wet;
      this.wetDrive = wet / this.drive ** 0.29;
    } else this.drive = 0;
    this.mode =
      p.filter === 'off' ? 0 : p.filter === 'lowpass' ? 1 : p.filter === 'bandpass' ? 2 : p.filter === 'notch' ? 4 : 3;
    if (this.mode) {
      // Two trapezoidally integrated states per side. Solve the feedback
      // at the current sample so sweeping a resonant filter stays stable.
      const semis =
        (this.pitch - 60) * 0.01 * p.tracking +
        p.filterAmount * (env + envEnd) * 0.5 * velocity +
        (this.velocity / 127 - 0.7) * p.velocityTone +
        (m?.cutoff ?? 0);
      const cutoff = limit(p.cutoff * 2 ** (semis / 12), 20, this.rate * 0.46);
      const g = Math.tan((Math.PI * cutoff) / this.rate);
      this.damping = 1 / limit(p.resonance + (m?.resonance ?? 0), 0.5, 8);
      this.blend = 1 / (1 + g * (g + this.damping));
      this.input = g;
    }
  }

  write(tone: Tone, l: Float64Array | null, r: Float64Array | null, offset: number, n: number) {
    const end = offset + n;
    while (offset < end && this.active) {
      if (this.remaining <= 0) this.tune(tone);
      if (!this.active) return;
      const stop = Math.min(end, offset + this.remaining);
      const treble = tone.kit?.[this.pitch]?.treble ?? 0;
      const layers = this.layerActive ? this.layers : undefined;
      this.remaining -= stop - offset;
      if (layers) layers.beginBlock(stop - offset, this.frequency, this.increment);
      // Keep the two filter integrators and envelope ramps in registers
      // for a control interval. No per-sample writes to shared voice state.
      let mod = this.mod,
        depth = this.depth,
        aL = this.aL,
        aR = this.aR,
        bL = this.bL,
        bR = this.bR,
        frequency = this.frequency,
        amp = this.amp,
        age = this.age,
        air = this.air,
        prev = this.prev,
        lp = this.noiseLP,
        driveL = this.driveL,
        driveR = this.driveR,
        panL = this.panL,
        panR = this.panR,
        z1L = this.z1L,
        z2L = this.z2L,
        z1R = this.z1R,
        z2R = this.z2R,
        lastL = this.lastL,
        lastR = this.lastR,
        fading = this.fading;
      for (; offset < stop; offset++, age++) {
        const phaseOffset = depth ? sinUnit(mod) * depth : 0;
        depth += this.depthStep;
        mod += frequency * this.modStep;
        if (mod >= 1) mod -= Math.floor(mod);
        let a = this.a.sample(frequency, phaseOffset);
        const b = this.b.sample(frequency * this.overtone, 0);
        let hiss = 0;
        if (air > 0) {
          const fresh = noise(age + this.seed);
          if (this.noiseLow) lp = fresh + this.noisePole * (lp - fresh);
          hiss = (fresh * this.noiseDry + this.noiseLow * lp - (treble + this.noiseHigh) * prev) * air;
          prev = fresh;
        }
        let x: number, y: number;
        if (layers) {
          a = layers.sample(a, frequency, phaseOffset);
          x = ((a + layers.side) * aL + b * bL) * layers.dry + layers.mid + hiss;
          y = ((a - layers.side) * aR + b * bR) * layers.dry + layers.mid + hiss;
        } else {
          x = a * aL + b * bL + hiss;
          y = a * aR + b * bR + hiss;
        }
        if (this.mixRamp) {
          aL += this.stepAL;
          aR += this.stepAR;
          bL += this.stepBL;
          bR += this.stepBR;
        }
        if (this.drive) {
          const preL = x * this.drive,
            preR = y * this.drive;
          x = x * this.dryDrive + soften(preL, driveL) * this.wetDrive;
          y = y * this.dryDrive + soften(preR, driveR) * this.wetDrive;
          driveL = preL;
          driveR = preR;
        }
        if (this.mode) {
          const u = (z1L + this.input * (x - z2L)) * this.blend;
          const v = z2L + this.input * u;
          z1L = 2 * u - z1L;
          z2L = 2 * v - z2L;
          x =
            this.mode === 1
              ? v
              : this.mode === 2
                ? u * this.damping
                : this.mode === 4
                  ? x - u * this.damping
                  : x - v - u * this.damping;
          const j = (z1R + this.input * (y - z2R)) * this.blend;
          const k = z2R + this.input * j;
          z1R = 2 * j - z1R;
          z2R = 2 * k - z2R;
          y =
            this.mode === 1
              ? k
              : this.mode === 2
                ? j * this.damping
                : this.mode === 4
                  ? y - j * this.damping
                  : y - k - j * this.damping;
        }
        x *= amp * panL;
        y *= amp * panR;
        panL += this.panStepL;
        panR += this.panStepR;
        if (this.switched) {
          this.previousL = lastL - x;
          this.previousR = lastR - y;
          fading = this.control * 2;
          this.switched = false;
        }
        if (fading > 0) {
          const fraction = fading-- / (this.control * 2);
          x += this.previousL * fraction;
          y += this.previousR * fraction;
        }
        lastL = x;
        lastR = y;
        if (l) {
          l[offset] += x;
          r[offset] += y;
        }
        amp += this.ampStep;
        frequency += this.increment;
        air += this.airStep;
      }
      this.mod = mod;
      this.depth = depth;
      this.aL = aL;
      this.aR = aR;
      this.bL = bL;
      this.bR = bR;
      this.frequency = frequency;
      this.amp = amp;
      this.age = age;
      this.air = air;
      this.prev = prev;
      this.noiseLP = lp;
      this.driveL = driveL;
      this.driveR = driveR;
      this.panL = panL;
      this.panR = panR;
      this.z1L = z1L;
      this.z2L = z2L;
      this.z1R = z1R;
      this.z2R = z2R;
      this.lastL = lastL;
      this.lastR = lastR;
      this.fading = fading;
    }
  }
}

type Scheduled = { note: MidiNote; at: number; hold: number; latestEnd: number };
type Automation = { key: SynthParameter; cursor: LaneCursor };
type SwitchCurve = {
  index: number;
  key: SynthSwitch;
  points: { time: number; value: number }[];
  min: number;
  max: number;
};
function sameNotes(a?: MidiNote[], b?: MidiNote[]) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  const { start, tail } = changedSpan(a, b);
  for (let i = start; i < a.length - tail; i++) {
    const x = a[i],
      y = b[i];
    if (
      x.id !== y.id ||
      x.start !== y.start ||
      x.duration !== y.duration ||
      x.pitch !== y.pitch ||
      x.velocity !== y.velocity
    )
      return false;
    if (x.expression !== y.expression) {
      if (x.expression?.length !== y.expression?.length) return false;
      for (let j = 0; j < (x.expression?.length ?? 0); j++) {
        const a = x.expression[j],
          b = y.expression[j];
        if (a.at !== b.at || a.bend !== b.bend || a.modulation !== b.modulation) return false;
      }
    }
  }
  return true;
}

export class Synth {
  private tone?: Tone;
  private timeline: Scheduled[] = [];
  private held = new Int32Array(maxVoices);
  private releases = new Int32Array(maxVoices);
  private notes?: MidiNote[];
  private curves: Automation[] = [];
  private switches: SwitchCurve[] = [];
  private nextSwitch = Infinity;
  private tailL = 0;
  private tailR = 0;
  private fade = 0;
  private maxRelease = 0;
  private until = NaN;
  private next = 0;
  hasLiveNotes() {
    for (let i = 0; i < this.voices.length; i++) if (this.voices[i].active && this.voices[i].live) return true;
    return false;
  }
  private voices: Voice[];
  private rate: number;
  private control: number;
  constructor(rate: number) {
    this.rate = rate;
    this.control = rate < 24000 ? 8 : rate < 48000 ? 16 : 32;
    this.voices = Array.from({ length: maxVoices }, () => new Voice(rate, this.control));
  }
  private schedule(notes: MidiNote[]) {
    const rate = this.rate;
    const event = (note: MidiNote): Scheduled => {
      const at = frame(note.start, rate);
      return { note, at, hold: Math.max(1, frame(note.start + note.duration, rate) - at), latestEnd: 0 };
    };
    const timeline = this.timeline,
      prev = this.notes;
    const order = (a: Scheduled, b: Scheduled) => a.at - b.at || a.note.pitch - b.note.pitch;
    // Keep a sorted schedule when editing a chord. Input order inside a
    // shared onset can differ from playback pitch order, so include the
    // entire chord at each boundary, including ties introduced by rounding.
    if (prev && this.inOrder && prev.length === notes.length) {
      const span = changedSpan(prev, notes);
      let first = span.start,
        end = notes.length - span.tail;
      if (first === end) return;
      while (first > 0 && timeline[first - 1].at >= Math.min(timeline[first].at, frame(notes[first].start, rate)))
        first--;
      while (
        end < notes.length &&
        timeline[end].at <= Math.max(timeline[end - 1].at, frame(notes[end - 1].start, rate))
      )
        end++;
      let sorted = true;
      for (let i = first; i < end; i++)
        if (i && frame(notes[i - 1].start, rate) > frame(notes[i].start, rate)) {
          sorted = false;
          break;
        }
      if (sorted && end - first < 2048) {
        const changes = notes.slice(first, end).map(event);
        if (changes.length > 1) changes.sort(order);
        if (timeline[first].at < this.until || changes[0].at < this.until) this.until = NaN;
        let latest = first ? timeline[first - 1].latestEnd : 0;
        const oldEnd = timeline[end - 1].latestEnd;
        for (let i = first; i < end; i++) {
          const n = (timeline[i] = changes[i - first]);
          n.latestEnd = latest = Math.max(latest, n.at + n.hold);
        }
        if (oldEnd !== latest)
          for (let k = end; k < timeline.length; k++) {
            const n = timeline[k];
            latest = Math.max(latest, n.at + n.hold);
            if (latest === n.latestEnd) break;
            n.latestEnd = latest;
          }
        return;
      }
    }
    const sorted = notes.map(event).sort(order);
    this.inOrder = true;
    let end = 0;
    for (let i = 0; i < sorted.length; i++) {
      const n = sorted[i];
      if (n.at !== frame(notes[i].start, rate)) this.inOrder = false;
      n.latestEnd = end = Math.max(end, n.at + n.hold);
    }
    // A future MIDI edit must not restart the envelopes and oscillators
    // of a held chord. Preserve the play index if the past is unchanged.
    if (Number.isFinite(this.until)) {
      let i = 0;
      while (i < this.next && timeline[i].note === sorted[i]?.note) i++;
      if (i < this.next || sorted[i]?.at < this.until) this.until = NaN;
    }
    this.timeline = sorted;
  }
  private inOrder = false;
  configure(state: InstrumentState, curves?: InstrumentCurves) {
    const prior = this.tone?.patch;
    const wasLayered = this.tone?.layered;
    if (!this.tone) this.tone = new Tone(state.patch);
    else this.tone.set(state.patch);
    if (!sameNotes(state.notes, this.notes)) this.schedule(state.notes);
    this.notes = state.notes;
    this.curves = [];
    let release = state.patch.release;
    if (curves)
      for (const param of instrumentAutomation) {
        const points = curves[param.id];
        if (!points?.length) continue;
        this.curves.push({ key: param.key, cursor: new LaneCursor(points) });
        if (param.key === 'release') for (const pt of points) release = Math.max(release, pt.value);
      }
    this.maxRelease = frame(release / 1000, this.rate);
    this.switches = [];
    if (curves)
      for (const param of instrumentDiscreteAutomation) {
        const lane = curves[param.id];
        if (!lane?.length) continue;
        // Keep the original sorted data. Only the current and next
        // switch need conversion to the device clock.
        if (param.key === 'a' || param.key === 'b' || param.key === 'frameWave') {
          let seen = 0;
          for (const pt of lane) {
            const index = limit(Math.round(pt.value), param.min, param.max);
            if (!(seen & (1 << index))) {
              tables(waveforms[index]);
              seen |= 1 << index;
            }
          }
        }
        if (param.key === 'kit') for (const v of [true, false]) drumMap(v);
        this.switches.push({ index: 0, key: param.key, points: lane, min: param.min, max: param.max });
      }
    // Reserve all oscillators for the active polyphony before the
    // callback, including layers that can be brought in by automation.
    const p = this.tone.patch;
    const routed = (target: 'morph' | 'body' | 'unison') =>
      modSlots.some((i) => {
        if (!p[`depth${i}`] && !curves?.[`synth.depth${i}`]?.length) return false;
        return (
          p[`dest${i}`] === target ||
          curves?.[`synth.dest${i}`]?.some((pt) => modTargets[Math.round(pt.value)] === target)
        );
      });
    const body = !!(p.body || curves?.['synth.body']?.length || routed('body'));
    this.tone.layered = !!(
      body ||
      p.morph ||
      p.sub ||
      p.ring ||
      p.unison ||
      this.curves.some((c) => c.key === 'morph' || c.key === 'sub' || c.key === 'ring' || c.key === 'unison') ||
      routed('morph') ||
      routed('unison')
    );
    if (this.tone.layered) {
      const voices = curves?.['synth.polyphony']?.length ? maxVoices : p.polyphony;
      for (let i = 0; i < voices; i++) this.voices[i].prepareLayers(body);
    }
    this.nextSwitch = this.switches.length ? -1 : Infinity;
    if (this.switches.length && Number.isFinite(this.until)) this.switchAt(this.until, false);
    if (prior)
      this.revoice(
        prior.a !== this.tone.patch.a ||
          prior.b !== this.tone.patch.b ||
          wasLayered !== this.tone.layered ||
          prior.bodyModel !== this.tone.patch.bodyModel ||
          prior.frameWave !== this.tone.patch.frameWave ||
          prior.filter !== this.tone.patch.filter ||
          prior.kit !== this.tone.patch.kit,
      );
  }
  seek() {
    this.until = NaN;
    this.fade = this.tailL = this.tailR = 0;
    for (const voice of this.voices) voice.stop();
  }
  play(event: MidiGesture, at = Number.isFinite(this.until) ? this.until : 0) {
    if (!this.tone) return;
    if (event.type === 'on' && event.velocity > 0) {
      // A queued key can arrive before the first rendered quantum. Its
      // oscillator and envelope must start with the controls at the cursor.
      if (this.switches.length && (this.nextSwitch <= at || this.until !== at)) this.switchAt(at);
      if (this.curves.length) this.automate(Math.floor(at / this.control) * this.control);
      this.trigger(event.id, event.pitch, event.velocity, Infinity, 0, undefined, event);
    } else
      for (const v of this.voices) {
        if (!v.active || !v.live) continue;
        if (event.type === 'panic') v.stop();
        else if (event.type === 'control') {
          if (v.channel === event.channel && v.sounding()) v.controlChange(event);
        } else if (v.id === event.id) v.off();
      }
  }

  private trigger(
    id: string,
    pitch: number,
    velocity: number,
    hold: number,
    age: number,
    expression?: Expression[],
    gesture?: MidiGesture,
  ) {
    const count = this.tone.patch.polyphony;
    let slot = this.voices[0];
    for (let i = 0; i < count; i++) {
      const v = this.voices[i];
      if (!v.active) {
        slot = v;
        break;
      }
      if (v.priority() > slot.priority()) slot = v;
    }
    slot.begin(id, pitch, velocity, hold, !!gesture, age, this.tone, expression, gesture);
  }
  private revoice(changed: boolean) {
    const p = this.tone.patch;
    if (changed) for (let i = 0; i < p.polyphony; i++) this.voices[i].retune();
    for (let i = p.polyphony; i < this.voices.length; i++) {
      const voice = this.voices[i];
      if (!voice.active) continue;
      const length = this.control * 2;
      this.tailL = voice.tailL + (this.tailL * this.fade) / length;
      this.tailR = voice.tailR + (this.tailR * this.fade) / length;
      this.fade = length;
      voice.stop();
    }
  }
  private switchAt(t: number, notify = true) {
    this.nextSwitch = Infinity;
    const tone = this.tone,
      p = tone.patch;
    let changed = false;
    for (const lane of this.switches) {
      const points = lane.points;
      let k = lane.index;
      if (k + 1 < points.length && frame(points[k + 1].time, this.rate) <= t) k++;
      if (
        (k && frame(points[k].time, this.rate) > t) ||
        (k + 1 < points.length && frame(points[k + 1].time, this.rate) <= t)
      ) {
        k = 0;
        let hi = points.length;
        while (k + 1 < hi) {
          const mid = (k + hi) >>> 1;
          if (frame(points[mid].time, this.rate) <= t) k = mid;
          else hi = mid;
        }
      }
      lane.index = k;
      const value = limit(Math.round(points[k].value), lane.min, lane.max);
      if (k + 1 < points.length) this.nextSwitch = Math.min(this.nextSwitch, frame(points[k + 1].time, this.rate));
      const prior = p[lane.key];
      switch (lane.key) {
        case 'a':
          p.a = waveforms[value];
          tone.a = tables(p.a);
          break;
        case 'b':
          p.b = waveforms[value];
          tone.b = tables(p.b);
          break;
        case 'frameWave':
          p.frameWave = waveforms[value];
          tone.frame = tables(p.frameWave);
          break;
        case 'bodyModel':
          p.bodyModel = bodyModels[value];
          break;
        case 'motionA':
        case 'motionB':
          p[lane.key] = lfoShapes[value];
          break;
        case 'source1':
        case 'source2':
        case 'source3':
        case 'source4':
          p[lane.key] = modSources[value];
          break;
        case 'dest1':
        case 'dest2':
        case 'dest3':
        case 'dest4':
          p[lane.key] = modTargets[value];
          break;
        case 'kit':
          p.kit = kits[value];
          tone.kit = p.kit === 'off' ? undefined : drumMap(p.kit === 'electronic');
          break;
        case 'filter':
          p.filter = filterModes[value];
          break;
        case 'polyphony':
          p.polyphony = value;
          break;
      }
      if (lane.key !== 'polyphony' && prior !== p[lane.key]) changed = true;
    }
    if (notify) this.revoice(changed);
  }
  private automate(t: number) {
    const seconds = t / this.rate;
    let retune = false;
    for (let i = 0; i < this.curves.length; i++) {
      const { key, cursor } = this.curves[i];
      this.tone.patch[key] = cursor.read(seconds);
      retune ||=
        key === 'pitch' ||
        key === 'sweep' ||
        key === 'volume' ||
        key === 'vibrato' ||
        key === 'interval' ||
        key === 'unisonTune' ||
        key === 'detune';
    }
    if (retune) this.tone.tuning();
  }
  private position(time: number) {
    for (const v of this.voices) if (!v.live) v.stop();
    let lo = 0,
      hi = this.timeline.length;
    while (lo < hi) {
      const i = (lo + hi) >>> 1;
      if (this.timeline[i].at < time) lo = i + 1;
      else hi = i;
    }
    this.next = lo;
    // On dense passages many more notes can be releasing than the
    // polyphony permits. Bound preroll to the voices we can actually hear.
    const count = this.tone.patch.polyphony;
    let h = 0,
      r = 0;
    for (let i = lo - 1; i >= 0 && h < count; i--) {
      const { latestEnd, at, hold } = this.timeline[i];
      if (latestEnd + this.maxRelease <= time) break;
      if (at + hold > time) this.held[h++] = i;
      else if (r < count && at + hold + this.maxRelease > time) this.releases[r++] = i;
    }
    r = Math.min(r, count - h);
    while (r || h) {
      const i = r && (!h || this.releases[r - 1] < this.held[h - 1]) ? this.releases[--r] : this.held[--h];
      const { note, at, hold } = this.timeline[i];
      this.trigger(note.id, note.pitch, note.velocity, hold, time - at, note.expression);
    }
  }
  render(left: Float64Array, right: Float64Array, time: number, n: number) {
    if (!this.tone || !n) return false;
    if (this.until !== time) {
      if (this.switches.length) this.switchAt(time);
      if (this.curves.length) this.automate(time);
      this.position(time);
    }
    let dirty = false;
    const end = time + n;
    this.until = end;
    for (let now = time; now < end; ) {
      if (this.nextSwitch <= now) this.switchAt(now);
      if (this.curves.length) this.automate(Math.floor(now / this.control) * this.control);
      while (this.next < this.timeline.length && this.timeline[this.next].at <= now) {
        const { note, at, hold } = this.timeline[this.next++];
        this.trigger(note.id, note.pitch, note.velocity, hold, now - at, note.expression);
      }
      let stop = Math.min(end, this.timeline[this.next]?.at ?? Infinity, this.nextSwitch);
      if (this.curves.length) stop = Math.min(stop, (Math.floor(now / this.control) + 1) * this.control);
      if (this.fade > 0) {
        dirty = true;
        for (let i = now - time; i < stop - time && this.fade; i++) {
          const g = this.fade-- / (2 * this.control);
          left[i] += this.tailL * g;
          right[i] += this.tailR * g;
        }
      }
      for (let i = 0; i < this.tone.patch.polyphony; i++) {
        const v = this.voices[i];
        if (!v.active) continue;
        dirty = true;
        v.write(this.tone, left, right, now - time, stop - now);
      }
      now = stop;
    }
    return dirty;
  }
}
