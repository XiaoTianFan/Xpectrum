import type { PcmAudio } from '../dsp/pcm';
import { mapTime, type Point } from './warp';
import type { StretchJob } from './elastic';

// Track the source envelope on the warped clock. A short energy window
// retains the level of attacks. Stay out of sustained low notes: a short
// RMS measurement would follow individual waves and add modulation.
export function matchEnvelope(
  src: PcmAudio,
  wet: PcmAudio,
  input: Point[],
  output: Point[],
  block: number,
  hop: number,
  confidence: Uint8Array,
) {
  const step = Math.max(8, block >>> 6);
  const short = 10,
    long = 30;
  const windows = [short, long].map((m) =>
    Float64Array.from({ length: m * 2 }, (_, i) => 0.5 + 0.5 * Math.cos((Math.PI * (i + 0.5 - m)) / m)),
  );
  const rate = src.sampleRate;
  const at = (p: number) => mapTime(input, mapTime(output, p / rate), true) * rate;
  function profile(x: PcmAudio, first: number, last: number) {
    const base = Math.floor(first / step) - long - 2,
      end = Math.ceil(last / step) + long + 2;
    const origin = base * step;
    const start = Math.max(0, origin),
      stop = Math.min(x.length, end * step);
    const energy = new Float64Array(end - base);
    const y = new Float32Array(stop - start);
    for (let c = 0; c < x.numberOfChannels; c++) {
      x.copyTo(y, 0, c, start, y.length);
      for (let i = 0; i < y.length; ) {
        const k = Math.floor((i + start - origin) / step);
        const e = Math.min(y.length, origin + (k + 1) * step - start);
        let p = 0;
        for (; i < e; i++) p += y[i] * y[i];
        energy[k] += p;
      }
    }
    return (time: number) => {
      const p = time / step - base,
        i = Math.floor(p),
        f = p - i;
      const mean = (w: Float64Array) => {
        let s = 0;
        for (let j = 0; j < w.length; j++) {
          const k = i - w.length / 2 + j;
          s += w[j] * (energy[k] + f * (energy[k + 1] - energy[k]));
        }
        return (2 * s) / w.length;
      };
      let peak = 0;
      for (let j = i - long; j < i + long; j++) peak = Math.max(peak, energy[j]);
      return { short: mean(windows[0]), long: mean(windows[1]), peak };
    };
  }
  // Sustained harmonics can have a high crest factor even at a
  // constant level. Follow the detector on its original frame grid.
  const fractionalCenter = (block / (2 * hop)) % 1;
  const mask = (i: number) =>
    ((confidence[i - 1] ?? confidence[0]) + 2 * confidence[i] + (confidence[i + 1] ?? confidence.at(-1))) / (4 * 255);
  function periodicity(position: number) {
    const phase = Math.max(0, Math.min(confidence.length - 1, position / hop - fractionalCenter));
    const j = Math.floor(phase);
    const a = mask(j);
    return a + (phase - j) * (mask(Math.min(j + 1, confidence.length - 1)) - a);
  }
  return ({ out, offset, start, end }: StretchJob) => {
    const grid = step * 2;
    const a = (Math.floor(start / grid) - 2) * grid,
      b = (Math.ceil(end / grid) + 2) * grid;
    const estimate = profile(wet, a, b);
    const source = profile(src, at(a), at(b));
    const gains = new Float64Array((b - a) / grid + 1);
    for (let i = 0, p = a; p <= b; i++, p += grid) {
      const position = at(p),
        ref = source(position),
        v = estimate(p);
      const floor = ref.long * 1e-3 + 1e-23;
      const weight = Math.min(1, Math.max(0, (ref.peak / (ref.long + floor) - 2.5) / 2));
      const gain = (w: number, s: number) => {
        const ratio = (w + floor) / (s + floor);
        const d = 10 * Math.log10(ratio);
        return Math.sign(d) * Math.max(0, Math.abs(d) - 0.12);
      };
      const d = gain(ref.short, v.short),
        slow = gain(ref.long, v.long);
      // A sharp event can change level by 6 dB in one stage. Bound
      // the correction, and ignore partial RMS windows at the edges.
      const edge = Math.min(p, wet.length - p, position, src.length - position);
      const trust = Math.max(0, Math.min(1, edge / (step * long)));
      const corr =
        (1 - periodicity(p)) * trust * Math.max(-6, Math.min(6, (1 - weight) * slow * 0.8 + weight * d * 0.95));
      gains[i] = 10 ** (corr / 20);
    }
    for (let c = 0; c < out.length; c++) {
      const x = out[c];
      wet.copyTo(x, start - offset, c, start, end - start);
      for (let i = 2; i < gains.length - 2; i++) {
        const p = a + i * grid;
        const g0 = (gains[i - 1] + 2 * gains[i] + gains[i + 1]) / 4;
        const g1 = (gains[i] + 2 * gains[i + 1] + gains[i + 2]) / 4;
        const slope = (g1 - g0) / grid;
        for (let k = Math.max(p, start); k < Math.min(end, p + grid); k++) x[k - offset] *= g0 + (k - p) * slope;
      }
    }
  };
}
