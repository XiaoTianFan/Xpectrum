// UI analysis only. Nothing in this module is loaded by the worklet.
import { fft } from '../fft';
import { dB, dbToGain } from './model';
import { fftSize, type RackReading } from './rackMeter';
import { insertOn, type ResolvedInsert } from './rack';

// Several worklet snapshots can arrive between two display frames.
// Retain their peaks but use only the newest spectrum window and controls.
// A bypass transition or a silence packet starts a new measurement.
export function rackFrame(previous: RackReading | undefined, next: RackReading): RackReading {
  if (!previous?.frames || !next.frames || previous.insert !== next.insert || previous.track !== next.track)
    return next;
  const enabled = (r: RackReading) => r.controls?.enabled && insertOn(r.controls, r.insert);
  if (enabled(previous) !== enabled(next)) return next;
  return {
    ...next,
    peakIn: Math.max(previous.peakIn, next.peakIn),
    peakOut: Math.max(previous.peakOut, next.peakOut),
    reduction: Math.max(previous.reduction, next.reduction),
  };
}

const N = fftSize;
const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));

export class StereoSpectrum {
  private real = new Float64Array(N);
  private imag = new Float64Array(N);
  readonly input = new Float32Array(N / 2);
  readonly output = new Float32Array(N / 2);
  // Pack L + iR into one FFT. Averaging the powers of opposite bins
  // recovers mean stereo power, even with a hard pan or L = -R.
  analyse(ring: Float32Array, cursor: number, result: Float32Array) {
    const real = this.real,
      imag = this.imag;
    for (let i = 0; i < N; i++) {
      const j = (cursor + i) & (N - 1);
      real[i] = ring[j] * hann[i];
      imag[i] = ring[N + j] * hann[i];
    }
    fft(real, imag);
    for (let i = 1; i < N / 2; i++) {
      const j = N - i;
      const mean = ((real[i] ** 2 + imag[i] ** 2 + real[j] ** 2 + imag[j] ** 2) * 4) / (N * N);
      result[i] = 10 * Math.log10(Math.max(1e-14, mean));
    }
  }
}

// Steady-state compressor transfer. The moving indicator uses measured
// input and output because attack and release cannot fit a static curve.
export function transfer(input: number, f: ResolvedInsert) {
  const x = input - f.threshold,
    half = f.knee / 2;
  const above = x <= -half ? 0 : x >= half ? x : (x + half) ** 2 / (4 * half);
  const gain = dbToGain(f.makeup - above * (1 - 1 / f.ratio));
  return input + dB(1 + (gain - 1) * f.blend * 0.01);
}
