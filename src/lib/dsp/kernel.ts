import { fft, inverseFft } from '../fft';

export const WINDOW_SIZE = 2048;
export const HOP_SIZE = 512;
export const BINS = WINDOW_SIZE / 2;
export const BLOCK = 256;
export const OVERLAP = WINDOW_SIZE / HOP_SIZE - 1;

export function frameCount(length: number) {
  return Math.max(1, Math.floor((length - WINDOW_SIZE) / HOP_SIZE) + 1);
}

// Up to three additional aligned frames, plus both overlap margins.
const CAPACITY = BLOCK + 12;
const SAMPLES = (CAPACITY + OVERLAP) * HOP_SIZE;

export const hann = Float32Array.from({ length: WINDOW_SIZE }, (_, i) =>
  0.5 * (1 - Math.cos((2 * Math.PI * i) / (WINDOW_SIZE - 1))));

// Inverse sums of squared Hann windows. Each pair of first/last
// contributing windows maps to one hop, even at the edges of short files.
const overlaps = OVERLAP + 1;
export const normalization = Float32Array.from({ length: overlaps ** 2 * HOP_SIZE }, (_, index) => {
  const first = Math.floor(index / HOP_SIZE / overlaps);
  const last = Math.floor(index / HOP_SIZE) % overlaps;
  let sum = 0;
  for (let i = first; i <= last; i++) sum += hann[i * HOP_SIZE + index % HOP_SIZE] ** 2;
  return sum > 1e-10 ? 1 / sum : 0;
});

export interface Kernel {
  input: Float32Array;
  output: Float32Array;
  weights: Uint8Array;
  rowBins: Uint16Array;
  levels: Uint16Array;
  peaks: Float32Array;
  analyze(frames: number, height: number, top: number): void;
  gain(frames: number, delta: number, repeated?: boolean): void;
  mix?(offset: number, length: number, start: number, frames: number, owned: number): number;
  peakPair?: {
    fit(order: number, start1: number, end1: number, start2: number, end2: number): number;
    first: Float64Array;
    second: Float64Array;
  };
  peakSurvey?(length: number, capacity: number): number;
  peakProjection?(lags: number, floor: number): void;
  breathLayer?(frames: number, dilation: number): void;
  roomCovariance?(length: number, lag: number, stride: number, taps: number): void;
  readBand(frames: number, width: number): void;
  inverseBand(frames: number, width: number): void;
}

interface Exports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  input(): number;
  output(): number;
  weights(): number;
  row_bins(): number;
  normalization(): number;
  mix: Kernel['mix'];
  peak_models(): number;
  peak_pair: NonNullable<Kernel['peakPair']>['fit'] | undefined;
  peak_survey: Kernel['peakSurvey'];
  peak_projection: Kernel['peakProjection'];
  breath_layer: Kernel['breathLayer'];
  room_covariance: Kernel['roomCovariance'];
  levels(): number;
  peaks(): number;
  analyze: Kernel['analyze'];
  gain: Kernel['gain'];
  read_band: Kernel['readBand'];
  inverse_band: Kernel['inverseBand'];
}

export function wasmKernel(instance: WebAssembly.Instance): Kernel {
  const api = instance.exports as Exports;
  // The first call creates the fixed workspace and may grow WASM memory.
  const input = api.input();
  const memory = api.memory.buffer;
  new Float32Array(memory, api.normalization(), normalization.length).set(normalization);
  return {
    input: new Float32Array(memory, input, SAMPLES),
    output: new Float32Array(memory, api.output(), SAMPLES),
    weights: new Uint8Array(memory, api.weights(), CAPACITY * BINS),
    rowBins: new Uint16Array(memory, api.row_bins(), BINS),
    levels: new Uint16Array(memory, api.levels(), CAPACITY * BINS),
    peaks: new Float32Array(memory, api.peaks(), CAPACITY),
    analyze: api.analyze,
    gain: api.gain,
    mix: api.mix,
    peakPair: api.peak_pair && {
      fit: api.peak_pair,
      first: new Float64Array(memory, api.peak_models(), 49),
      second: new Float64Array(memory, api.peak_models() + 49 * Float64Array.BYTES_PER_ELEMENT, 49),
    },
    peakSurvey: api.peak_survey,
    peakProjection: api.peak_projection,
    breathLayer: api.breath_layer,
    roomCovariance: api.room_covariance,
    readBand: api.read_band,
    inverseBand: api.inverse_band,
  };
}

// Compile once in the page. A WebAssembly.Module can be cloned to each
// dedicated worker without sharing any mutable memory or requiring isolation.
let compiled: Promise<WebAssembly.Module | null> | undefined;

export function compileKernel() {
  return compiled ??= (async () => {
    try {
      const response = await fetch(new URL('./kernel.wasm', import.meta.url));
      if (!response.ok) return null;
      if (WebAssembly.compileStreaming && response.headers.get('content-type') === 'application/wasm') {
        return await WebAssembly.compileStreaming(response);
      }
      return await WebAssembly.compile(await response.arrayBuffer());
    } catch {
      // Includes browsers without SIMD and policies that disable WebAssembly.
      return null;
    }
  })();
}

export async function loadKernel(module?: WebAssembly.Module | null): Promise<Kernel> {
  const code = module === undefined ? await compileKernel() : module;
  if (!code) return javascriptKernel();
  try {
    return wasmKernel(await WebAssembly.instantiate(code));
  } catch {
    // A worker can have a more restrictive policy than its parent.
    return javascriptKernel();
  }
}

// Same ABI as the Rust module, including packed display power and unnormalized
// windowed deltas. Reuse the FFT scratch buffers across windows.
export function javascriptKernel(): Kernel {
  const input = new Float32Array(SAMPLES);
  const output = new Float32Array(SAMPLES);
  const weights = new Uint8Array(CAPACITY * BINS);
  const rowBins = new Uint16Array(BINS);
  const levels = new Uint16Array(CAPACITY * BINS);
  const peaks = new Float32Array(CAPACITY);
  const real = new Float32Array(WINDOW_SIZE);
  const imag = new Float32Array(WINDOW_SIZE);
  const power = new Float32Array(BINS);
  const bits = new Uint32Array(power.buffer);

  function forward(frame: number) {
    const offset = frame * HOP_SIZE;
    for (let j = 0; j < WINDOW_SIZE; j++) real[j] = input[offset + j] * hann[j];
    imag.fill(0);
    fft(real, imag);
  }

  return {
    input, output, weights, rowBins, levels, peaks,
    analyze(frames, height, top) {
      for (let f = 0; f < frames; f++) {
        forward(f);
        let peak = 0;
        for (let k = 0; k < BINS; k++) {
          power[k] = real[k] * real[k] + imag[k] * imag[k];
          peak = Math.max(peak, power[k]);
        }
        peaks[f] = peak;
        for (let y = 0; y < height; y++) levels[f * BINS + top + y] = bits[rowBins[y]] >>> 15;
      }
    },
    readBand(frames, width) {
      for (let f = 0; f < frames; f++) {
        forward(f);
        output.set(real.subarray(0, width), f * 2 * width);
        output.set(imag.subarray(0, width), (f * 2 + 1) * width);
      }
    },
    inverseBand(frames, width) {
      output.fill(0, 0, (frames + OVERLAP) * HOP_SIZE);
      for (let f = 0; f < frames; f++) {
        real.fill(0);
        imag.fill(0);
        for (let k = 0; k < width; k++) {
          const i = f * 2 * width + k;
          real[k] = input[i];
          imag[k] = input[i + width];
          if (k > 0) {
            real[WINDOW_SIZE - k] = real[k];
            imag[WINDOW_SIZE - k] = -imag[k];
          }
        }
        inverseFft(real, imag);
        for (let j = 0; j < WINDOW_SIZE; j++) output[f * HOP_SIZE + j] += real[j] * hann[j];
      }
    },
    gain(frames, delta, repeated) {
      output.fill(0, 0, (frames + OVERLAP) * HOP_SIZE);
      for (let f = 0; f < frames; f++) {
        forward(f);
        for (let k = 0; k < BINS; k++) {
          const scale = delta * weights[(repeated ? 0 : f * BINS) + k] / 255;
          real[k] *= scale;
          imag[k] *= scale;
          if (k > 0) {
            real[WINDOW_SIZE - k] = real[k];
            imag[WINDOW_SIZE - k] = -imag[k];
          }
        }
        real[BINS] = imag[BINS] = 0;
        inverseFft(real, imag);
        const offset = f * HOP_SIZE;
        for (let j = 0; j < WINDOW_SIZE; j++) output[offset + j] += real[j] * hann[j];
      }
    },
  };
}
