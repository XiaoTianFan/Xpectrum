import {
  BINS as B,
  WINDOW_SIZE as N,
  HOP_SIZE as H,
  OVERLAP,
  normalization,
  javascriptKernel,
  type Kernel,
} from '../dsp/kernel';

export const batchSize = 32;

export type Spectrum = { r: Float32Array; i: Float32Array };

// The editor FFT already processes four overlapping Hann windows at a
// time. Reuse it for complex analysis and synthesis (including Nyquist).
// Each channel owns its frame views, but all can share a kernel workspace.
export class Frames {
  private readonly data: Float32Array;
  private readonly width: number;
  readonly bins: Spectrum[];
  constructor(
    private readonly kernel: Kernel = javascriptKernel(),
    private readonly spacing: 1 | 2 | 4 = 1,
  ) {
    const width = B / spacing + 1;
    this.width = width;
    this.data = new Float32Array(batchSize * 2 * width);
    this.bins = Array.from({ length: batchSize }, (_, f) => ({
      r: this.data.subarray(f * 2 * width, (f * 2 + 1) * width),
      i: this.data.subarray((f * 2 + 1) * width, (f + 1) * 2 * width),
    }));
  }

  read(x: Float32Array, center: number, count: number) {
    const { input, output, readBand } = this.kernel;
    const { width, spacing } = this;
    const offset = center - B / spacing,
      size = N + (count - 1) * H;
    const from = Math.max(0, offset),
      to = Math.min(x.length, offset + size / spacing);
    // For low-rate audio put one sample in every second/fourth slot.
    // The first N/spacing FFT bins are exactly the shorter transform,
    // with the same sampled Hann window. No sample interpolation.
    if (spacing > 1 || from > offset || to < offset + size) input.fill(0, 0, size);
    if (spacing > 1) {
      for (let j = from; j < to; j++) input[(j - offset) * spacing] = x[j];
    } else if (to > from) input.set(x.subarray(from, to), from - offset);
    readBand(count, width);
    this.data.set(output.subarray(0, count * 2 * width));
  }

  // Accumulate only inside [start,end). The OLA normalization accounts
  // for the aligned, overlapping windows from the adjacent batches too.
  add(y: Float32Array, center: number, count: number, start = 0, end = y.length) {
    const { input, output, inverseBand } = this.kernel;
    const { width, spacing } = this;
    input.set(this.data.subarray(0, count * 2 * width));
    if (spacing > 1)
      for (let j = 0; j < count; j++) {
        // The shorter Nyquist bin becomes an interior conjugate pair.
        input[(j * 2 + 1) * width - 1] *= 0.5;
        input[(j * 2 + 2) * width - 1] = 0;
      }
    inverseBand(count, width);
    const offset = center - B / spacing;
    const from = Math.max(start - offset, 0),
      to = Math.min(end - offset, (N + (count - 1) * H) / spacing);
    if (spacing > 1) {
      for (let j = from; j < to; j++)
        y[j + offset] += output[j * spacing] * spacing * normalization[OVERLAP * H + ((j * spacing) % H)];
      return;
    }
    for (let j = from; j < to; j++) y[j + offset] += output[j] * normalization[OVERLAP * H + (j % H)];
  }
}
