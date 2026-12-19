import { fft, inverseFft } from '../fft';
import { BINS, FFT_SIZE as N, HOP, reflect } from './segments';
import { estimated, type StemModel } from './mix';

// The two networks use different training conventions. Both expect a
// centred, reflected stereo STFT with frequency-major tensors.
export type Infer = (input: Float32Array, frames: number) => Promise<Float32Array[]>;
const hann = Float32Array.from({ length: N }, (_, j) => 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / N));

export function transform(planes: Float32Array[], model: StemModel) {
  const fast = model === 'umx';
  const length = planes[0].length;
  const frames = length / HOP + 1;
  const count = BINS * frames;
  const spectrum = new Float32Array(4 * count);
  const r = new Float32Array(N),
    i = new Float32Array(N);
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
  for (let c = 0; c < 2; c++) {
    const channel = planes[c] ?? l;
    for (let t = 0; t < frames; t++) {
      const start = t * HOP - N / 2;
      for (let j = 0; j < N; j++) {
        const value = channel[reflect(start + j, length)] - mean;
        r[j] = value * gain * (fast ? hann[j] : 1);
      }
      i.fill(0);
      fft(r, i);
      for (let k = 0, b = c * count * 2 + t; k < BINS; k++, b += frames) {
        spectrum[b] = r[k];
        spectrum[b + count] = i[k];
      }
    }
  }
  return { spectrum, gain, frames, count, length };
}

function synthesize(
  data: Float32Array,
  offset: number,
  context: ReturnType<typeof transform>,
  fast: boolean,
  mono: boolean,
) {
  const { length, frames, count, gain } = context;
  const samples = new Float32Array(length);
  const r = new Float32Array(N),
    i = new Float32Array(N);
  for (let t = 0; t < frames; t++) {
    for (let k = 0, b = offset + t; k < BINS; k++, b += frames) {
      r[k] = mono ? 0.5 * (data[b] + data[b + count * 2]) : data[b];
      i[k] = mono ? 0.5 * (data[b + count] + data[b + count * 3]) : data[b + count];
      if (k && k < N / 2) {
        r[N - k] = r[k];
        i[N - k] = -i[k];
      }
    }
    i[0] = i[N / 2] = 0;
    inverseFft(r, i);
    const start = t * HOP - N / 2;
    for (let j = Math.max(0, -start); j < Math.min(N, length - start); j++)
      samples[start + j] += r[j] * (fast ? hann[j] : 1);
  }
  for (let j = 0; j < length; j++) {
    // Interior of a fourfold overlap. End half-windows lack one neighbour.
    const edge = j < HOP ? j + 3 * HOP : j >= length - HOP ? j - length + HOP : -1;
    const weight = fast ? 1.5 - (edge < 0 ? 0 : hann[edge] ** 2) : edge < 0 ? 4 : 3;
    samples[j] /= gain * weight;
  }
  return samples;
}

// One stereo Wiener update per frequency. Initial soft masks provide
// estimates of each source's spatial covariance. Blend the spatial estimate
// with the phase-preserving mask to limit leakage on ill-conditioned bins.
export function refine(x: Float32Array, magnitudes: Float32Array[], frames: number) {
  const count = frames * BINS;
  const result = new Float32Array(count * 4 * 4);
  const cov = new Float64Array(16),
    matrices = new Float64Array(16);
  for (let f = 0; f < count; f += frames) {
    cov.fill(0);
    for (let j = f; j < f + frames; j++) {
      let left = 0,
        right = 0;
      for (let s = 0; s < 4; s++) {
        left += magnitudes[s][j];
        right += magnitudes[s][j + count];
      }
      const lr = x[j],
        li = x[j + count],
        rr = x[j + 2 * count],
        ri = x[j + 3 * count];
      for (let s = 0; s < 4; s++) {
        const a = s * 4,
          k = a * count + j;
        const ml = left > 1e-10 ? magnitudes[s][j] / left : +(s === 2);
        const mr = right > 1e-10 ? magnitudes[s][j + count] / right : +(s === 2);
        result[k] = lr * ml;
        result[k + count] = li * ml;
        result[k + 2 * count] = rr * mr;
        result[k + 3 * count] = ri * mr;
        cov[a] += (lr * lr + li * li) * ml * ml;
        cov[a + 1] += (rr * rr + ri * ri) * mr * mr;
        cov[a + 2] += (lr * rr + li * ri) * ml * mr;
        cov[a + 3] += (li * rr - lr * ri) * ml * mr;
      }
    }
    for (let a = 0; a < 16; a += 4) {
      const scale = 2 / (cov[a] + cov[a + 1] + 1e-20);
      for (let k = a; k < a + 4; k++) cov[k] *= scale;
      cov[a] += 0.005;
      cov[a + 1] += 0.005;
    }
    for (let j = f; j < f + frames; j++) {
      let l = 0,
        r = 0,
        cr = 0,
        ci = 0;
      for (let s = 0; s < 4; s++) {
        const a = s * 4;
        const p = magnitudes[s][j] ** 2 + magnitudes[s][j + count] ** 2;
        l += matrices[a] = cov[a] * p;
        r += matrices[a + 1] = cov[a + 1] * p;
        cr += matrices[a + 2] = cov[a + 2] * p;
        ci += matrices[a + 3] = cov[a + 3] * p;
      }
      const det = l * r - cr * cr - ci * ci;
      if (det <= 1e-20) continue;
      const lr = x[j],
        li = x[j + count],
        rr = x[j + 2 * count],
        ri = x[j + 3 * count];
      const ur = (r * lr - cr * rr + ci * ri) / det;
      const ui = (r * li - cr * ri - ci * rr) / det;
      const vr = (l * rr - cr * lr - ci * li) / det;
      const vi = (l * ri - cr * li + ci * lr) / det;
      for (let a = 0; a < 16; a += 4) {
        const u = matrices[a],
          v = matrices[a + 1],
          b = matrices[a + 2],
          d = matrices[a + 3];
        const k = a * count + j;
        result[k] += 0.65 * (u * ur + b * vr - d * vi - result[k]);
        result[k + count] += 0.65 * (u * ui + b * vi + d * vr - result[k + count]);
        result[k + 2 * count] += 0.65 * (v * vr + b * ur + d * ui - result[k + 2 * count]);
        result[k + 3 * count] += 0.65 * (v * vi + b * ui - d * ur - result[k + 3 * count]);
      }
    }
  }
  return result;
}

export async function inferSegment(planes: Float32Array[], model: StemModel, infer: Infer) {
  // Silence must remain digital silence, even when a model has biased
  // outputs. Avoid an expensive inference for fully silent segments.
  if (planes.every((channel) => !channel.some((v) => v !== 0))) {
    return estimated.flatMap(() => planes.map((x) => new Float32Array(x.length)));
  }
  const fast = model === 'umx';
  const context = transform(planes, model);
  const { spectrum, frames, count } = context;
  let stems: Float32Array;
  if (fast) {
    const magnitude = new Float32Array(2 * count);
    for (let c = 0; c < 2; c++)
      for (let j = 0; j < count; j++) {
        const k = c * count * 2 + j;
        magnitude[c * count + j] = Math.sqrt(spectrum[k] ** 2 + spectrum[k + count] ** 2);
      }
    stems = refine(spectrum, await infer(magnitude, frames), frames);
  } else {
    [stems] = await infer(spectrum, frames);
    // Preserve the complex masks. Spread a small share of any reconstruction
    // error across the estimates. The full-rate residual lives in Other.
    for (let j = 0; j < 4 * count; j++) {
      const diff = spectrum[j] - stems[j] - stems[j + 4 * count] - stems[j + 8 * count] - stems[j + 12 * count];
      for (let s = 0; s < 4; s++) stems[j + s * 4 * count] += diff * 0.25;
    }
  }
  return estimated.flatMap((s) =>
    planes.map((_, c) => synthesize(stems, (s * 4 + c * 2) * count, context, fast, planes.length === 1)),
  );
}
