import type { Acceleration } from './recurrent';
import { fft, inverseFft } from '../fft';
import { BINS, FFT_SIZE as N, HOP, reflect } from './segments';
import { estimated, type StemModel } from './mix';

// The two networks use different training conventions. Both expect a
// centred, reflected stereo STFT with frequency-major tensors.
export type Infer = (input: Float32Array, frames: number) => Promise<Float32Array[]>;
const hann = Float32Array.from({ length: N }, (_, j) => 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / N));

export function transform(planes: Float32Array[], model: StemModel, accelerator?: Acceleration) {
  const fast = model === 'umx';
  const length = planes[0].length;
  const frames = length / HOP + 1;
  const count = BINS * frames;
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
  if (fast && accelerator) return { spectrum: accelerator.spectrum(planes, gain, count), gain, frames, count, length };
  const spectrum = new Float32Array(4 * count);
  const r = new Float32Array(N),
    i = new Float32Array(N);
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
  right: Float32Array,
  context: ReturnType<typeof transform>,
  fast: boolean,
  mono: boolean,
) {
  const { length, frames, count, gain } = context;
  const samples = new Float32Array(length);
  const r = new Float32Array(N),
    i = new Float32Array(N);
  for (let t = 0; t < frames; t++) {
    for (let k = 0, b = t; k < BINS; k++, b += frames) {
      r[k] = mono ? 0.5 * (data[b] + right[b]) : data[b];
      i[k] = mono ? 0.5 * (data[b + count] + right[b + count]) : data[b + count];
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

function blend(phase: number, spatial: number, amount: number) {
  return phase + amount * (spatial - phase);
}

// One stereo Wiener update per frequency. Initial soft masks provide
// estimates of each source's spatial covariance. Blend the spatial estimate
// with the phase-preserving mask to limit leakage on ill-conditioned bins.
export function refine(x: Float32Array, magnitudes: Float32Array[], frames: number) {
  const count = frames * BINS;
  // Once a bin is solved, reuse its six complex input channels for the
  // three stereo estimates. The mix and predicted magnitudes are no longer
  // needed. Avoid allocating 42 MB of complex output for a full section.
  const result = [...magnitudes, x.subarray(0, 2 * count), x.subarray(2 * count)];
  const masks = new Float64Array(frames * 8);
  const powers = new Float64Array(frames * 4);
  const cov = new Float64Array(16);
  for (let f = 0; f < count; f += frames) {
    cov.fill(0);
    for (let j = f; j < f + frames; j++) {
      const rightIndex = j + count;
      const left = magnitudes[0][j] + magnitudes[1][j] + magnitudes[2][j] + magnitudes[3][j];
      const right =
        magnitudes[0][rightIndex] + magnitudes[1][rightIndex] + magnitudes[2][rightIndex] + magnitudes[3][rightIndex];
      const lr = x[j],
        li = x[j + count],
        rr = x[j + 2 * count],
        ri = x[j + 3 * count];
      const ll = lr * lr + li * li,
        rr2 = rr * rr + ri * ri,
        real = lr * rr + li * ri,
        imag = li * rr - lr * ri;
      for (let s = 0; s < 4; s++) {
        const a = s * 4;
        const k = (j - f) * 8 + s * 2;
        const u = magnitudes[s][j],
          v = magnitudes[s][rightIndex];
        const ml = left > 1e-20 ? u / left : +(s === 2);
        const mr = right > 1e-20 ? v / right : +(s === 2);
        masks[k] = ml;
        masks[k + 1] = mr;
        const p = u * u + v * v;
        powers[k >> 1] = Math.sqrt(p * Math.sqrt(p));
        // Trust source-dominant frames for direction. Share confidence
        // across channels so differences in level survive the update.
        const certainty = (ml + mr) * (ml + mr);
        const l = ml * certainty,
          r = mr * certainty;
        cov[a] += ll * l * l;
        cov[a + 1] += rr2 * r * r;
        cov[a + 2] += real * l * r;
        cov[a + 3] += imag * l * r;
      }
    }
    for (let a = 0; a < 16; a += 4) {
      const scale = 2 / (cov[a] + cov[a + 1] + 1e-30);
      for (let k = a; k < a + 4; k++) cov[k] *= scale;
      cov[a] += 0.001;
      cov[a + 1] += 0.001;
    }
    for (let j = f; j < f + frames; j++) {
      let l = 0,
        r = 0,
        cr = 0,
        ci = 0;
      for (let s = 0; s < 4; s++) {
        const a = s * 4;
        const p = powers[(j - f) * 4 + s];
        l += cov[a] * p;
        r += cov[a + 1] * p;
        cr += cov[a + 2] * p;
        ci += cov[a + 3] * p;
      }
      const det = l * r - cr * cr - ci * ci;
      const singular = det <= (l + r) ** 2 * 1e-12 + 1e-60;
      const lr = x[j],
        li = x[j + count],
        rr = x[j + 2 * count],
        ri = x[j + 3 * count];
      const inverse = singular ? 0 : 1 / det;
      const ur = (r * lr - cr * rr + ci * ri) * inverse;
      const ui = (r * li - cr * ri - ci * rr) * inverse;
      const vr = (l * rr - cr * lr - ci * li) * inverse;
      const vi = (l * ri - cr * li + ci * lr) * inverse;
      const ll = lr * lr + li * li,
        rr2 = rr * rr + ri * ri;
      // Back off smoothly to the original masks on hard-panned input.
      const balance = (ll - rr2) / (ll + rr2 + 1e-30);
      const amount = singular ? 0 : 0.9 * (1 - (balance * balance) ** 2);
      for (let i = 0; i < estimated.length; i++) {
        const s = estimated[i],
          a = s * 4;
        const k = (j - f) * 8 + s * 2;
        const ml = masks[k],
          mr = masks[k + 1];
        const p = powers[k >> 1];
        const u = cov[a],
          v = cov[a + 1],
          b = cov[a + 2],
          d = cov[a + 3];
        const left = result[2 * i],
          right = result[2 * i + 1];
        left[j] = blend(lr * ml, p * (u * ur + b * vr - d * vi), amount);
        left[j + count] = blend(li * ml, p * (u * ui + b * vi + d * vr), amount);
        right[j] = blend(rr * mr, p * (v * vr + b * ur + d * ui), amount);
        right[j + count] = blend(ri * mr, p * (v * vi + b * ui - d * ur), amount);
      }
    }
  }
  return result;
}

export async function inferSegment(planes: Float32Array[], model: StemModel, infer: Infer, accelerator?: Acceleration) {
  // Silence must remain digital silence, even when a model has biased
  // outputs. Avoid an expensive inference for fully silent segments.
  if (planes.every((channel) => !channel.some((v) => v !== 0))) {
    return estimated.flatMap(() => planes.map((x) => new Float32Array(x.length)));
  }
  const fast = model === 'umx';
  const context = transform(planes, model, accelerator);
  const { spectrum, frames, count } = context;
  let channels: Float32Array[];
  if (fast) {
    const magnitude = new Float32Array(2 * count);
    for (let c = 0; c < 2; c++)
      for (let j = 0; j < count; j++) {
        const k = c * count * 2 + j;
        magnitude[c * count + j] = Math.sqrt(spectrum[k] ** 2 + spectrum[k + count] ** 2);
      }
    channels = (accelerator?.refine ?? refine)(spectrum, await infer(magnitude, frames), frames);
  } else {
    const [stems] = await infer(spectrum, frames);
    // Preserve the complex masks. Spread a small share of any reconstruction
    // error across the estimates. The full-rate residual lives in Other.
    for (let j = 0; j < 4 * count; j++) {
      const diff = spectrum[j] - stems[j] - stems[j + 4 * count] - stems[j + 8 * count] - stems[j + 12 * count];
      for (let s = 0; s < 4; s++) stems[j + s * 4 * count] += diff * 0.25;
    }
    channels = estimated.flatMap((s) =>
      [0, 1].map((c) => {
        const start = (s * 4 + c * 2) * count;
        return stems.subarray(start, start + 2 * count);
      }),
    );
  }
  return estimated.flatMap((_, i) => {
    const pair = channels.slice(2 * i, 2 * i + 2);
    if (fast && accelerator) return accelerator.synthesise(pair, planes.length, context.gain, context.length);
    return planes.map((_, c) => synthesize(pair[c], pair[1], context, fast, planes.length === 1));
  });
}
