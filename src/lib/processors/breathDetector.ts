import type { Kernel } from '../dsp/kernel';
import { Resampler } from '../dsp/resample';
import { batchSize, Frames, type Spectrum } from './frames';
import { packed } from './breathWeights';
import type { Progress } from './repair';

// Each 32 ms window is centered on a hop of 8 ms. Only the detector
// uses the 16 kHz copy. Average channel powers so opposite polarities
// cannot cancel a syllable before classification.
const analysisRate = 16000;
const hop = 128;
export const breathStep = hop / analysisRate;
const features = 20;
const edges = [2, 5, 9, 14, 20, 27, 36, 47, 60, 74, 90, 108, 128, 151, 177, 207, 240];

function describe(
  bins: Spectrum[][],
  frame: number,
  x: Float32Array,
  i: number,
  treble: number,
  protectedFrames: Uint8Array,
) {
  let total = 0,
    upper = 0,
    low = 0,
    lowPeak = 0,
    highPeak = 0;
  for (let band = 0; band < 16; band++) {
    let sum = 0;
    for (let k = edges[band]; k < edges[band + 1]; k++) {
      let power = 0;
      for (let c = 0; c < bins.length; c++) {
        const { r, i } = bins[c][frame];
        power += r[k] * r[k] + i[k] * i[k];
      }
      if (k < 48) lowPeak = Math.max(lowPeak, power);
      else highPeak = Math.max(highPeak, power);
      if (k >= treble) upper += power;
      sum += power;
    }
    x[i + band] = sum;
    total += sum;
    if (band === 6) low = total;
  }
  total += 1e-17;
  // Energy concentrated almost entirely in the sibilant range
  // is unsafe to gate, even inside a longer event.
  if (upper > total * 0.68) protectedFrames[i / features] = 1;
  const floor = total * 1e-6;
  for (let b = 0; b < 16; b++) x[i + b] = (10 * Math.log10(Math.max(floor, x[i + b]) / total) + 23) * 0.065;
  // Narrow partials are much more prominent in a vowel than in moving air.
  x[i + 16] = 2 + 2 * Math.log10((lowPeak + floor * 0.01) / (low + floor));
  x[i + 17] = 2 + 2 * Math.log10((highPeak + floor * 0.01) / (total - low + floor));
  return Math.max(-130, 10 * Math.log10(total / (98256 * bins.length)));
}

// Two-sided level references follow the surrounding foreground and
// background, independent of a recording's overall gain.
function context(x: Float32Array, level: Float32Array) {
  let high = -Infinity,
    low = Infinity;
  for (let f = 0; f < level.length; f++) {
    high = Math.max(high - 0.044, level[f]);
    low = Math.min(low + 0.19, level[f]);
    x[f * features + 18] = high;
    x[f * features + 19] = low;
  }
  high = -Infinity;
  low = Infinity;
  for (let f = level.length - 1; f >= 0; f--) {
    const k = f * features;
    high = Math.max(high - 0.044, level[f]);
    low = Math.min(low + 0.19, level[f]);
    x[k + 18] = Math.max(-2, (level[f] - Math.max(x[k + 18], high) + 21) * 0.053);
    x[k + 19] = Math.min(2, (level[f] - Math.min(x[k + 19], low) - 20) * 0.052);
  }
}

// Signed 8-bit weights, one scale per output. Keep the model in the worker
// bundle, with no extra download, network service or runtime dependency.
function unpack() {
  const bytes = Int8Array.from(atob(packed), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const layers = [];
  let at = 0;
  const next = () => {
    at += 4;
    return view.getFloat32(at - 4, true);
  };
  while (at < bytes.length) {
    const inputs = bytes[at++],
      outputs = bytes[at++],
      dilation = bytes[at++];
    const bias = Float32Array.from({ length: outputs }, next);
    const width = dilation ? 3 : 1;
    const scale = Float32Array.from({ length: outputs }, next);
    const weights = new Float32Array(inputs * outputs * width);
    for (let o = 0; o < outputs; o++)
      for (let c = 0; c < inputs; c++)
        for (let tap = 0; tap < width; tap++) weights[(tap * inputs + c) * outputs + o] = bytes[at++] * scale[o];
    layers.push({ inputs, outputs, dilation, bias, weights });
  }
  return layers;
}

const layers = unpack();
const margin = layers.reduce((sum, l) => sum + l.dilation, 0);
const tile = 2048;
function infer(x: Float32Array, frames: number, out: Float32Array, offset: number, kernel?: Kernel) {
  let y: Float32Array;
  for (const { inputs, outputs, dilation, bias, weights } of layers) {
    if (kernel?.breathLayer && dilation && inputs === features && outputs === features) {
      kernel.input.set(x);
      kernel.input.set(bias, frames * features);
      kernel.input.set(weights, frames * features + features);
      kernel.breathLayer(frames, dilation);
      x = kernel.output.subarray(0, frames * features);
      continue;
    }
    y ??= new Float32Array(frames * Math.max(inputs, outputs));
    for (let f = 0; f < frames; f++) {
      const at = f * outputs;
      y.set(bias, at);
      const taps = dilation ? 3 : 1;
      for (let t = 0; t < taps; t++) {
        const from = f + (t - 1) * dilation;
        if (from < 0 || from >= frames) continue;
        let p = t * inputs * outputs;
        for (let c = 0; c < inputs; c++) {
          const v = x[from * inputs + c];
          for (let o = 0; o < outputs; o++) y[at + o] += Math.fround(v * weights[p++]);
        }
      }
      if (dilation) for (let o = 0; o < outputs; o++) if (y[at + o] < 0) y[at + o] *= 0.1;
    }
    const tmp = y;
    y = x;
    x = tmp;
  }
  const skip = offset ? margin : 0;
  out.set(x.subarray(skip, skip + Math.min(tile, out.length - offset)), offset);
}

export function breathScores(
  {
    planes,
    kernel,
    progress,
  }: {
    planes: Float32Array[];
    kernel?: Kernel;
    progress?: Progress;
  },
  rate: number,
) {
  const ratio = rate / analysisRate;
  const size = Math.ceil(planes[0].length / ratio);
  const count = Math.ceil(size / hop);
  const scores = new Float32Array(count);
  const level = new Float32Array(count);
  const input = new Float32Array(count * features);
  const treble = Math.round((Math.min(3400, 0.21 * rate) * 512) / analysisRate);
  const protectedFrames = new Uint8Array(count);
  const resampler = new Resampler(ratio, 9);
  const readers = planes.map(() => new Frames(kernel, 4));
  const bins = readers.map((r) => r.bins);
  // Bound downsampled scratch independently of recording length. Include
  // neighbouring windows, preserving absolute resampler phase across tiles.
  for (let start = 0; start < count; start += tile) {
    const stop = Math.min(count, start + tile);
    const offset = Math.max(0, (start - 2) * hop);
    const length = Math.min(size, (stop + 1) * hop) - offset;
    const block =
      ratio === 1 ? planes : resampler.convert(planes, { offset, count: length, start: 0, length: planes[0].length });
    for (let f = start; f < stop; f += batchSize) {
      const n = Math.min(batchSize, stop - f);
      for (let c = 0; c < planes.length; c++) readers[c].read(block[c], f * hop - (ratio === 1 ? 0 : offset), n);
      for (let j = 0; j < n; j++) level[f + j] = describe(bins, j, input, (f + j) * features, treble, protectedFrames);
    }
    progress?.((0.6 * stop) / count);
  }
  context(input, level);
  for (let f = 0; f < count; f += tile) {
    const start = Math.max(0, f - margin),
      end = Math.min(count, f + tile + margin);
    infer(input.slice(start * features, end * features), end - start, scores, f, kernel);
    progress?.(0.6 + 0.35 * Math.min(1, (f + tile) / count));
  }
  for (let i = 0; i < count; i++) if (protectedFrames[i]) scores[i] = -8;
  return { scores, level };
}
