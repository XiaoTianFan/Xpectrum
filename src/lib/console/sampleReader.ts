import type { SampleSource } from './sampler';

import { halfWidth } from './sampleData';

// A shared impulse table supplies all ratios. Build the small polyphase
// filter for each half-semitone only when used. Voices share immutable
// coefficients. The upper rate in the bin sets its anti-alias cutoff.
const phases = 64;
const perOctave = 24;
const extent = 16;
const resolution = 256;
function impulse(cutoff: number) {
  const a = new Float32Array(resolution * extent + 2);
  a[0] = cutoff;
  for (let i = 1; i < resolution * extent; i++) {
    const x = (Math.PI * i) / resolution;
    const t = x / extent;
    a[i] = ((0.42 + 0.5 * Math.cos(t) + 0.08 * Math.cos(2 * t)) * Math.sin(x * cutoff)) / x;
  }
  return a;
}
let lowpass: Float32Array;
function kernel(index: number) {
  const speed = 2 ** (index / perOctave);
  const radius = Math.ceil(extent * speed);
  const taps = 2 * radius;
  const coefficients = new Float32Array((phases + 1) * taps);
  const table = index === 0 ? impulse(1) : lowpass;
  const scale = resolution / speed;
  const limit = extent * resolution;
  for (let k = 0; k <= phases; k++) {
    let sum = 0;
    for (let j = 0; j < taps; j++) {
      const x = Math.min(limit, Math.abs(j + 1 - radius - k / phases) * scale);
      const i = x | 0;
      const v = table[i] + (x - i) * (table[i + 1] - table[i]);
      coefficients[k * taps + j] = v;
      sum += v;
    }
    const gain = 1 / sum;
    for (let j = 0; j < taps; j++) coefficients[k * taps + j] *= gain;
  }
  return { coefficients, radius, taps };
}
const bank: ReturnType<typeof kernel>[] = [];
function choose(index: number) {
  if (!lowpass) lowpass = impulse(0.975);
  return (bank[index] ??= kernel(index));
}

export class SampleReader {
  left = 0;
  right = 0;
  private filter = choose(0);
  private l: Float32Array;
  private r: Float32Array;
  private source: SampleSource;
  private factor = 1;
  private start = 0;
  private end = 0;
  private lower = 0;
  private upper = 0;
  private ratio = 0;
  private direct = false;
  private edge = 0;

  setup(s: SampleSource, start: number, end: number, ratio: number) {
    if (s === this.source && this.ratio === ratio && this.start === start && this.end === end) return;
    this.source = s;
    this.ratio = ratio;
    this.start = start;
    this.end = end;
    let level = 0;
    while (ratio >= 4 && level < (s.levels?.length ?? 0)) {
      ratio *= 0.25;
      level++;
    }
    const planes = level ? s.levels[level - 1] : s.planes;
    this.factor = 4 ** level;
    this.direct = ratio === 1;
    this.filter = choose(Math.max(0, Math.min(2 * perOctave, Math.ceil(perOctave * Math.log2(ratio) - 1e-9))));
    this.l = planes[0];
    this.r = planes[1] ?? planes[0];
    this.lower = Math.ceil(start / this.factor);
    this.upper = Math.floor((end - 1) / this.factor);
    this.edge = ratio > 4 ? Infinity : level ? halfWidth * (this.factor - 1) + this.filter.radius * this.factor : 0;
  }

  read(frame: number) {
    const at = frame / this.factor;
    const base = Math.floor(at);
    // Never mix in the neighbouring slice via a downsampled level's
    // guard taps. Use the original material at a slice boundary.
    if (
      this.edge === Infinity ||
      (this.edge &&
        ((this.start > 0 && frame < this.start + this.edge) ||
          (this.end < this.source.frames && frame > this.end - this.edge)))
    ) {
      // Cascaded decimation can reach across a trim boundary. There
      // are only a few such frames per hit. Apply the full-rate kernel
      // here with edge extension strictly inside the selected slice.
      const [l, r = l] = this.source.planes;
      const radius = extent * this.ratio;
      const scale = resolution / this.ratio;
      let a = 0,
        b = 0,
        sum = 0;
      for (let j = Math.ceil(frame - radius); j < frame + radius; j++) {
        const x = Math.abs(j - frame) * scale,
          at = x | 0;
        const c = lowpass[at] + (x - at) * (lowpass[at + 1] - lowpass[at]);
        const i = Math.min(this.end - 1, Math.max(this.start, j));
        a += l[i] * c;
        b += r[i] * c;
        sum += c;
      }
      this.left = a / sum;
      this.right = b / sum;
      return;
    }
    if (this.direct && base === at) {
      this.left = this.l[base];
      this.right = this.r[base];
      return;
    }
    const { radius, taps, coefficients: w } = this.filter;
    const q = (at - base) * phases,
      i = Math.floor(q);
    const mix = q - i;
    const from = base + 1 - radius,
      end = from + taps;
    let offset = i * taps,
      a = 0,
      b = 0;
    const l = this.l,
      r = this.r;
    if (from >= this.lower && end <= this.upper + 1) {
      if (l === r) {
        for (let j = from; j < end; j++, offset++) a += l[j] * (w[offset] + (w[offset + taps] - w[offset]) * mix);
        b = a;
      } else
        for (let j = from; j < end; j++, offset++) {
          const c = w[offset] + (w[offset + taps] - w[offset]) * mix;
          a += l[j] * c;
          b += r[j] * c;
        }
    } else
      for (let j = from; j < end; j++, offset++) {
        const k = Math.min(this.upper, Math.max(j, this.lower));
        const c = w[offset] + (w[offset + taps] - w[offset]) * mix;
        a += l[k] * c;
        b += r[k] * c;
      }
    this.left = a;
    this.right = b;
  }
}
