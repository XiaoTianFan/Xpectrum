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
const width = B + 1;
export type Spectrum = { r: Float32Array; i: Float32Array };

// The editor FFT already processes four overlapping Hann windows at a
// time. Reuse it for complex analysis and synthesis (including Nyquist).
// Each channel owns its frame views, but all can share a kernel workspace.
export class Frames {
  private data = new Float32Array(batchSize * 2 * width);
  readonly bins = Array.from({ length: batchSize }, (_, f) => ({
    r: this.data.subarray(f * 2 * width, (f * 2 + 1) * width),
    i: this.data.subarray((f * 2 + 1) * width, (f + 1) * 2 * width),
  }));
  constructor(private kernel: Kernel = javascriptKernel()) {}

  read(x: Float32Array, center: number, count: number) {
    const { input, output, readBand } = this.kernel;
    const offset = center - B,
      size = N + (count - 1) * H;
    const from = Math.max(0, offset),
      to = Math.min(x.length, offset + size);
    if (from > offset || to < offset + size) input.fill(0, 0, size);
    if (to > from) input.set(x.subarray(from, to), from - offset);
    readBand(count, width);
    this.data.set(output.subarray(0, count * 2 * width));
  }

  // Accumulate only inside [start,end). The OLA normalization accounts
  // for the aligned, overlapping windows from the adjacent batches too.
  add(y: Float32Array, center: number, count: number, start = 0, end = y.length) {
    const { input, output, inverseBand } = this.kernel;
    input.set(this.data.subarray(0, count * 2 * width));
    inverseBand(count, width);
    const offset = center - B;
    const from = Math.max(start - offset, 0),
      to = Math.min(end - offset, N + (count - 1) * H);
    for (let j = from; j < to; j++) y[j + offset] += output[j] * normalization[OVERLAP * H + (j % H)];
  }
}
