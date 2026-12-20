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
  let next = -1;
  function profile(x: PcmAudio) {
    let energy = new Float64Array(0);
    const scratch = new Float32Array(4096);
    let base = 0,
      end = 0;
    // Consecutive chunks share almost a whole analysis window.
    // Keep only energies we measured on this uninterrupted read.
    function update(first: number, last: number, continuing: boolean) {
      const from = Math.floor(first / step) - long - 2;
      const to = Math.ceil(last / step) + long + 2;
      const total = to - from;
      const overlap = continuing && from >= base ? Math.max(0, Math.min(to, end) - from) : 0;
      if (total > energy.length) {
        const target = new Float64Array(total * 2);
        if (overlap) target.set(energy.subarray(from - base, from - base + overlap));
        energy = target;
      } else if (overlap) energy.copyWithin(0, from - base, from - base + overlap);
      energy.fill(0, overlap, total);
      base = from;
      end = to;
      const start = Math.max(0, (from + overlap) * step);
      const stop = Math.min(x.length, end * step);
      const count = stop - start;
      if (count <= 0) return;
      // Keep the scratch space bounded even on a long request.
      // This size is divisible by every supported analysis step.
      for (let pos = start; pos < stop; pos += scratch.length) {
        const size = Math.min(scratch.length, stop - pos);
        for (let c = 0; c < x.numberOfChannels; c++) {
          x.copyTo(scratch, 0, c, pos, size);
          let k = pos / step - base;
          for (let i = 0; i < size; ) {
            const until = Math.min(size, i + step);
            let value = 0;
            for (; i < until; i++) value += scratch[i] * scratch[i];
            energy[k++] += value;
          }
        }
      }
    }
    function evaluate(time: number) {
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
    }
    return { update, evaluate };
  }
  const estimate = profile(wet),
    source = profile(src);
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
    estimate.update(a, b, next === start);
    source.update(at(a), at(b), next === start);
    next = end;
    const gains = new Float64Array((b - a) / grid + 1);
    for (let i = 0, p = a; p <= b; i++, p += grid) {
      const position = at(p),
        ref = source.evaluate(position),
        v = estimate.evaluate(p);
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
