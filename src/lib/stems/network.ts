import { preserveImage } from './coherence';
import type { Acceleration } from './recurrent';
import { BINS, FFT_SIZE as N, HOP, MODEL_RATE } from './segments';
import { estimated } from './mix';

// The two networks use different training conventions. Both expect a
// centred, reflected stereo STFT with frequency-major tensors.
export type Infer = (input: Float32Array, frames: number) => Promise<Float32Array[]>;

export function calibration(planes: Float32Array[], fast: boolean) {
  const length = planes[0].length;
  const l = planes[0],
    right = planes[1] ?? l;
  let sum = 0,
    power = 0,
    energy = 0;
  for (let n = 0; n < length; n++) {
    const mid = 0.5 * (l[n] + right[n]);
    sum += mid;
    power += mid * mid;
    energy += 0.5 * (l[n] ** 2 + right[n] ** 2);
  }
  const mean = fast ? 0 : sum / length;
  // Keep a usable scale on antiphase material and digital silence.
  const rms = Math.sqrt(Math.max(1e-12, (energy / length) * 0.04, power / length - mean * mean));
  const gain = fast ? Math.min(10, Math.max(0.05, 0.12 / rms)) : 1 / (Math.sqrt(N) * rms);
  return { mean, gain, silent: energy === 0 };
}

export function silence(planes: Float32Array[]) {
  return estimated.flatMap(() => planes.map((x) => new Float32Array(x.length)));
}

export async function inferFast(planes: Float32Array[], infer: Infer, dsp: Acceleration) {
  const { gain, silent } = calibration(planes, true);
  if (silent) return silence(planes);
  const length = planes[0].length;
  const frames = length / HOP + 1;
  const count = BINS * frames;
  const spectrum = dsp.spectrum(planes, gain, count);
  const magnitude = new Float32Array(2 * count);
  for (let c = 0; c < 2; c++)
    for (let j = 0; j < count; j++) {
      const k = c * count * 2 + j;
      magnitude[c * count + j] = Math.sqrt(spectrum[k] ** 2 + spectrum[k + count] ** 2);
    }
  const channels = dsp.refine(spectrum, await infer(magnitude, frames), frames);
  const results = estimated.flatMap((_, i) =>
    dsp.synthesise(channels.slice(2 * i, 2 * i + 2), planes.length, gain, length),
  );
  return preserveImage(planes, results, MODEL_RATE);
}
