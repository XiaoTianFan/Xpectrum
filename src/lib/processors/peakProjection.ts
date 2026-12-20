import { fft, inverseFft } from '../fft';
import { WINDOW_SIZE as N, HOP_SIZE, BINS, type Kernel } from '../dsp/kernel';
import { solveToeplitz } from './inpaint';

// A short AR model fits the shoulders well. It cannot always distinguish
// a harmonic from the high-frequency residue of clipping. Re-fit only
// the missing samples using inverse local spectral power as a penalty.
// Each pass covers every sample with two power-complementary Vorbis
// windows. Offset the second pass by a quarter frame to avoid reinforcing
// errors at the same frame boundaries. Keep this in sync with dsp/kernel.rs.
const H = N / 2;
const window = Float32Array.from({ length: N }, (_, i) =>
  Math.sin((Math.PI / 2) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))),
);
const size = N + 3 * H;
const maxLag = 192;
const offset = N - H;
const group = 4 * H;
const floors = [0.009 ** 2, 0.004 ** 2];
export const spectralMargin = floors.length * (N + 2 * maxLag);

// Portable counterpart of peak_projection in dsp/kernel.rs.
function portable() {
  const input = new Float32Array(size),
    output = new Float32Array(size + 4 * maxLag);
  const re = new Float64Array(N),
    im = new Float64Array(N);
  const power = new Float64Array(BINS + 5),
    weight = new Float64Array(N);
  function peakProjection(lags: number, floor: number) {
    output.fill(0, 0, size);
    for (let j = 0; j < 4; j++) {
      for (let k = 0; k < N; k++) re[k] = input[j * H + k] * window[k];
      im.fill(0);
      fft(re, im);
      let avg = 0;
      for (let k = 0; k <= BINS; k++) avg += power[k + 2] = re[k] * re[k] + im[k] * im[k];
      const t = 1e-15 + (avg * floor) / (BINS + 1);
      for (let k = 0; k <= BINS; k++) {
        const p = power[k + 2],
          high = Math.max(power[k], power[k + 1], p, power[k + 3], power[k + 4]);
        weight[k] = weight[(N - k) % N] = t / (t + Math.sqrt(p * high));
      }
      for (let k = 0; k < N; k++) {
        re[k] *= weight[k];
        im[k] *= weight[k];
      }
      inverseFft(re, im);
      for (let k = 0; k < N; k++) output[j * H + k] += re[k] * window[k];
      re.set(weight);
      im.fill(0);
      inverseFft(re, im);
      output.set(re.subarray(0, lags), size + j * lags);
    }
  }
  return { input, output, peakProjection };
}

export class PeakProjection {
  private fft: ReturnType<typeof portable>;
  private active: Uint8Array;
  private gradient: Float32Array;
  private rows: Float32Array;
  private corr = new Float64Array(maxLag);
  private solution = new Float64Array(maxLag);
  private reverse = new Float64Array(maxLag);

  constructor(capacity: number, kernel?: Kernel) {
    this.fft = kernel?.peakProjection
      ? { input: kernel.input, output: kernel.output, peakProjection: kernel.peakProjection }
      : portable();
    const groups = Math.ceil(capacity / group) + 1;
    this.active = new Uint8Array(groups);
    this.gradient = new Float32Array(group * groups + offset);
    this.rows = new Float32Array(4 * groups * maxLag);
  }

  refine(original: Float32Array, proposal: Float32Array, segments: number[], copy: Float32Array) {
    let lags = 0;
    this.active.fill(0);
    for (let k = 0; k < segments.length; k += 2) {
      const a = segments[k],
        b = segments[k + 1];
      if (b - a > maxLag) continue;
      lags = Math.max(lags, b - a);
      const first = Math.floor(a / group),
        last = Math.floor((b - 1 + offset + HOP_SIZE) / group);
      for (let j = first; j <= last; j++) this.active[j] = 1;
    }
    if (!lags) return;
    copy.set(proposal);
    const { input, output, peakProjection } = this.fft;
    const { gradient, rows, corr, solution, reverse } = this;
    for (let pass = 0; pass < floors.length; pass++) {
      const shift = pass * HOP_SIZE;
      gradient.fill(0);
      for (let g = 0; g < this.active.length; g++) {
        if (!this.active[g]) continue;
        const start = g * group - offset - shift;
        if (start < 0 || start + size > proposal.length) input.fill(0, 0, size);
        input.set(proposal.subarray(Math.max(0, start), start + size), Math.max(0, -start));
        peakProjection(lags, floors[pass]);
        for (let j = 0; j < size; j++) gradient[g * group + j] += output[j];
        rows.set(output.subarray(size, size + 4 * lags), 4 * g * lags);
      }
      for (let k = 0; k < segments.length; k += 2) {
        const a = segments[k],
          b = segments[k + 1],
          n = b - a;
        if (n > maxLag) continue;
        const center = a + (n >> 1) + shift;
        corr.fill(0, 0, n);
        // Over a short gap the window changes slowly. Freeze its
        // square at the centre only for the Hessian; the gradient uses
        // the full analysis and synthesis windows at every sample.
        for (let j = 0; j < 2; j++) {
          const weight = window[offset + (center % H) - j * H] ** 2;
          const f = (Math.floor(center / H) + j) * lags;
          for (let i = 0; i < n; i++) corr[i] += weight * rows[f + i];
        }
        for (let i = 0; i < n; i++) solution[i] = -gradient[offset + shift + a + i];
        if (!solveToeplitz(corr, solution, reverse, n, n - 1, 0.00002)) continue;
        const sign = Math.sign(original[a]),
          bound = Math.abs(original[a]) * 2.25;
        for (let i = 0; i < n; i++) {
          const v = sign * (proposal[a + i] + solution[i]);
          proposal[a + i] = sign * Math.max(sign * original[a + i], Math.min(bound, v));
        }
      }
    }
    protectShoulders(copy, proposal, segments);
  }
}

// In heavily clipped bursts the damaged signal itself dominates the
// measured spectrum. Avoid letting it pull a supported shoulder back
// to a flat line. Count damaged samples in a short local neighbourhood.
function protectShoulders(before: Float32Array, after: Float32Array, segments: number[]) {
  let left = 0,
    right = 0,
    covered = 0;
  for (let k = 0; k < segments.length; k += 2) {
    const a = segments[k],
      b = segments[k + 1];
    const center = (a + b) >> 1,
      lo = center - HOP_SIZE / 2,
      hi = center + HOP_SIZE / 2;
    while (right < segments.length && segments[right] < hi) {
      covered += segments[right + 1] - segments[right];
      right += 2;
    }
    while (left < right && segments[left + 1] <= lo) {
      covered -= segments[left + 1] - segments[left];
      left += 2;
    }
    const inside = covered - Math.max(0, lo - segments[left]) - Math.max(0, segments[right - 1] - hi);
    const amount = Math.min(1, Math.max(0, (inside / HOP_SIZE - 0.45) / 0.25));
    if (!amount) continue;
    for (let i = a; i < b; i++) {
      const v = before[i];
      if (Math.abs(after[i]) < Math.abs(v)) after[i] += amount * (v - after[i]);
    }
  }
}
