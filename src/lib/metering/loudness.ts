import { HISTORY } from './catalog';
import { Dynamics } from './dynamics';

const toLUFS = (energy: number) => energy > 0 ? -0.691 + 10 * Math.log10(energy) : -Infinity;

// ITU-R BS.1770 K weighting. Derive both biquads at the actual input rate.
// The second stage uses the unscaled numerator from the RLB weighting filter.
class KWeight {
  private b0: number;
  private b1: number;
  private b2: number;
  private a1: number;
  private a2: number;
  private high1: number;
  private high2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(rate: number) {
    const k = Math.tan(Math.PI * 1681.974450955533 / rate);
    const q = 0.7071752369554196;
    const vh = 10 ** (3.999843853973347 / 20);
    const vb = vh ** 0.4996667741545416;
    const div = 1 + k / q + k * k;
    this.b0 = (vh + vb * k / q + k * k) / div;
    this.b1 = 2 * (k * k - vh) / div;
    this.b2 = (vh - vb * k / q + k * k) / div;
    this.a1 = 2 * (k * k - 1) / div;
    this.a2 = (1 - k / q + k * k) / div;
    const hp = Math.tan(Math.PI * 38.13547087602444 / rate);
    const damp = hp / 0.5003270373238773;
    this.high1 = 2 * (hp * hp - 1) / (1 + damp + hp * hp);
    this.high2 = (1 - damp + hp * hp) / (1 + damp + hp * hp);
  }

  sample(x: number) {
    const stage = this.b0 * x + this.x1;
    this.x1 = this.b1 * x - this.a1 * stage + this.x2;
    this.x2 = this.b2 * x - this.a2 * stage;
    const output = stage + this.y1;
    this.y1 = -2 * stage - this.high1 * output + this.y2;
    this.y2 = stage - this.high2 * output;
    return output;
  }
}

// Bound memory for unbounded live sessions. Each bin keeps its exact energy
// sum and count, quantizing only the relative gate to within 0.01 LU.
export class LoudnessGate {
  private sums = new Float64Array(10001);
  private counts = new Uint32Array(this.sums.length);
  private energy = 0;
  private count = 0;
  private top = 0;
  private value = -Infinity;
  private dirty = false;

  add(energy: number) {
    const level = toLUFS(energy);
    if (level <= -70) return;
    const index = Math.min(this.sums.length - 1, Math.floor((level + 70) * 100));
    this.top = Math.max(this.top, index);
    this.sums[index] += energy;
    this.counts[index]++;
    this.energy += energy;
    this.count++;
    this.dirty = true;
  }

  // Track analysis needs the relative gate only once. Live snapshots
  // reuse the last value until another qualifying block arrives.
  get integrated() {
    if (!this.dirty) return this.value;
    this.dirty = false;
    const relative = toLUFS(this.energy / this.count) - 10;
    const start = Math.max(0, Math.min(this.top, Math.round((relative + 70) * 100)));
    let sum = 0, n = 0;
    for (let i = start; i <= this.top; i++) {
      sum += this.sums[i];
      n += this.counts[i];
    }
    this.value = toLUFS(sum / n);
    return this.value;
  }
}

// Offline jobs keep only ten block powers per second. Gate those directly
// in linear energy so a group sitting within 0.005 LU of the relative
// threshold cannot all flip in or out when the histogram rounds a bin.
export class IntegratedGate {
  private blocks: number[] = [];
  private energy = 0;

  add(power: number) {
    if (power <= 10 ** ((-70 + 0.691) / 10)) return;
    this.blocks.push(power);
    this.energy += power;
  }

  get integrated() {
    const threshold = this.energy / (10 * this.blocks.length);
    let sum = 0, count = 0;
    for (const power of this.blocks) if (power > threshold) {
      sum += power;
      count++;
    }
    return count ? toLUFS(sum / count) : -Infinity;
  }
}

export class Loudness {
  private left: KWeight;
  private right: KWeight;
  private hop: number;
  private samples = 0;
  private energy = 0;
  private window = new Float64Array(30);
  private totalEnergy = 0;
  private smoothM?: number;
  private smoothS?: number;
  private blocks = 0;
  private gate: IntegratedGate | LoudnessGate;
  dynamics?: Dynamics;
  private history = new Float32Array(2 * HISTORY).fill(-Infinity);
  momentary = -Infinity;
  shortTerm = -Infinity;

  constructor(rate: number, mode: 'live' | 'offline' = 'live') {
    this.gate = mode === 'offline' ? new IntegratedGate() : new LoudnessGate();
    this.left = new KWeight(rate);
    this.right = new KWeight(rate);
    this.hop = Math.round(rate / 10);
  }

  push(left: Float32Array, right: Float32Array | undefined, dynamics: boolean, crestMs: number, response: number,
    profile?: { step: number; energy: Float64Array }) {
    if (dynamics) this.dynamics ??= new Dynamics();
    else this.dynamics = undefined;
    for (let i = 0; i < left.length; i++) {
      this.dynamics?.sample(left[i], right ? right[i] : left[i]);
      const l = this.left.sample(left[i]);
      const r = right ? this.right.sample(right[i]) : 0;
      const power = l * l + r * r;
      this.energy += power;
      if (profile) profile.energy[Math.floor(i / profile.step)] += power;
      if (++this.samples === this.hop) {
        this.finishBlock(crestMs, response);
        this.energy = this.samples = 0;
      }
    }
  }

  private finishBlock(crestMs: number, response: number) {
    // Smooth the displayed energy only. Never smooth the gate, history or LRA.
    const retain = response > 0 ? Math.exp(-100 / response) : 0;
    this.totalEnergy += this.energy;
    this.window[this.blocks++ % 30] = this.energy / this.hop;
    if (this.blocks >= 4) {
      let sum = 0;
      for (let i = 1; i <= 4; i++) sum += this.window[(this.blocks - i) % 30];
      this.momentary = toLUFS(sum / 4);
      this.smoothM = (this.smoothM ?? sum / 4) * retain + (1 - retain) * sum / 4;
      this.gate.add(sum / 4);
    }
    if (this.blocks >= 30) {
      let sum = 0;
      for (const e of this.window) sum += e;
      this.shortTerm = toLUFS(sum / 30);
      this.smoothS = (this.smoothS ?? sum / 30) * retain + (1 - retain) * sum / 30;
    }
    const pos = (this.blocks - 1) % HISTORY;
    this.dynamics?.tick(this.hop, this.shortTerm, crestMs);
    this.history[pos] = this.momentary;
    this.history[HISTORY + pos] = this.shortTerm;
  }

  snapshot(withHistory: boolean, smooth = false) {
    return {
      momentary: smooth ? toLUFS(this.smoothM) : this.momentary,
      shortTerm: smooth ? toLUFS(this.smoothS) : this.shortTerm,
      integrated: this.gate.integrated,
      ungated: toLUFS((this.totalEnergy + this.energy) / (this.blocks * this.hop + this.samples)),
      history: withHistory ? this.history : undefined, blocks: this.blocks,
    };
  }
}
