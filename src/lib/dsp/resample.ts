export type Chunk = { offset: number; count: number; start: number; length: number };

const radius = (ratio: number, lobes = 48) => Math.ceil(lobes * Math.max(1, ratio));

// A rounded rate ratio can put an exact half-frame one floating-point
// step below the tie (e.g. 66,000 samples from 48 to 44.1 kHz). Keep
// headers, packet boundaries, peak scans and auditions on one sample grid.
export function convertedFrames(length: number, ratio: number) {
  const count = length / ratio;
  return Math.max(1, Math.round(count + count * Number.EPSILON));
}

// Bound memory even for long exports. Never extend a resampler's input
// window into the gap between disjoint selections.
export function* chunks(length: number, ratio: number): Generator<Chunk> {
  const frames = convertedFrames(length, ratio);
  const pad = ratio === 1 ? 0 : radius(ratio);
  const step = Math.floor(32768 / Math.max(1, ratio));
  for (let offset = 0; offset < frames; offset += step) {
    const count = Math.min(step, frames - offset);
    const start = Math.max(0, Math.floor(offset * ratio) - pad);
    const stop = Math.min(length, Math.ceil((offset + count) * ratio) + pad);
    yield { start, length: stop - start, offset, count };
  }
}

// Windowed-sinc low-pass resampling. Retain absolute sample phase across
// chunks and reuse coefficients for the common integer sample-rate ratios.
export class Resampler {
  private filters = new Map<number, Float64Array>();
  // Audio rendering uses the long filter. A detector can use a shorter
  // filter when the resampled audio never reaches the output.
  constructor(private ratio: number, private lobes = 48) {}

  convert(planes: Float32Array[], { offset, count, start }: Chunk) {
    const ratio = this.ratio;
    if (ratio === 1) return planes;
    const size = radius(ratio, this.lobes);
    const cutoff = .95 / Math.max(1, ratio);
    const result = planes.map(() => new Float32Array(count));
    for (let i = 0; i < count; i++) {
      const at = (offset + i) * ratio - start;
      const base = Math.floor(at);
      const phase = Math.round((at - base) * 4096);
      let coeff = this.filters.get(phase);
      if (!coeff) {
        coeff = new Float64Array(size * 2);
        let sum = 0;
        for (let k = 0; k < coeff.length; k++) {
          const d = Math.PI * (k - size + 1 - phase / 4096);
          const window = .42 + .5 * Math.cos(d / size) + .08 * Math.cos(2 * d / size);
          sum += coeff[k] = window * (d ? Math.sin(d * cutoff) / d : cutoff);
        }
        for (let k = 0; k < coeff.length; k++) coeff[k] /= sum;
        this.filters.set(phase, coeff);
      }
      const first = base - size + 1;
      const lo = Math.max(0, -first), hi = Math.min(coeff.length, planes[0].length - first);
      for (let c = 0; c < planes.length; c++) {
        let sample = 0;
        for (let k = lo; k < hi; k++) sample += coeff[k] * planes[c][first + k];
        result[c][i] = sample;
      }
    }
    return result;
  }
}
