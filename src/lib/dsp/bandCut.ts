import { fft, inverseFft } from '../fft';

export interface BandCut {
  lowHz: number;
  highHz: number;
  depthDb: number;
}

export const minimumWidth = 160;
const size = 8192;
const step = 4096;

export function bandRadius(rate: number) {
  return Math.min(1536, Math.round(rate * .016));
}

export function checkBand({ lowHz, highHz, depthDb }: BandCut, rate: number) {
  if (!(lowHz >= 0 && highHz <= rate / 2 && highHz - lowHz >= minimumWidth)) {
    return 'Choose a band at least ' + minimumWidth + ' Hz wide between 0 and ' + rate / 2 + ' Hz.';
  }
  if (!(depthDb > 0 && depthDb <= 36)) return 'Choose a reduction between 1 and 36 dB.';
}

// A symmetric, Blackman-Harris windowed sinc around sample zero. Scaling
// the stop band at its midpoint sets the requested depth without normalizing
// the recording. A centered kernel cancels the usual FIR group delay.
function design({ lowHz, highHz, depthDb }: BandCut, rate: number) {
  const radius = bandRadius(rate);
  const real = new Float64Array(size);
  const imag = new Float64Array(size);
  let center = 0;
  for (let i = -radius; i <= radius; i++) {
    const a = Math.PI * i;
    const t = a / radius;
    const window = .35875 + .48829 * Math.cos(t) + .14128 * Math.cos(2 * t) + .01168 * Math.cos(3 * t);
    const x = i ? (Math.sin(2 * highHz * a / rate) - Math.sin(2 * lowHz * a / rate)) / a
      : 2 * (highHz - lowHz) / rate;
    const coeff = x * window;
    center += coeff * Math.cos((lowHz + highHz) * a / rate);
    real[(i + size) % size] = coeff;
  }
  fft(real, imag);
  const delta = (10 ** (-depthDb / 20) - 1) / center;
  const response = real.map(value => 1 + delta * value);
  return { response, real, imag };
}

let cache: ReturnType<typeof design> & { key: string };

// Overlap-save convolution. Each worker gets a halo on both sides of its
// tile. Pack stereo into one complex FFT since the response is real and
// identical for both channels. Only the owned center samples enter history.
export function filterBand(input: Float32Array[], offset: number, count: number, band: BandCut, rate: number) {
  const error = checkBand(band, rate);
  if (error) throw new RangeError(error);
  const key = [rate, band.lowHz, band.highHz, band.depthDb].join('/');
  if (key !== cache?.key) cache = { key, ...design(band, rate) };
  const { real, imag, response } = cache;
  const radius = bandRadius(rate);
  const output = input.map(() => new Float32Array(count));
  for (let i = 0; i < count; i += step) {
    const length = Math.min(step, count - i);
    const start = i + offset - radius;
    const first = Math.max(0, start), end = i + offset + length + radius;
    real.fill(0);
    imag.fill(0);
    real.set(input[0].subarray(first, end), first - start);
    if (input[1]) imag.set(input[1].subarray(first, end), first - start);
    fft(real, imag);
    for (let j = 0; j < size; j++) {
      real[j] *= response[j];
      imag[j] *= response[j];
    }
    inverseFft(real, imag);
    output[0].set(real.subarray(radius, radius + length), i);
    if (output[1]) output[1].set(imag.subarray(radius, radius + length), i);
  }
  return output;
}
