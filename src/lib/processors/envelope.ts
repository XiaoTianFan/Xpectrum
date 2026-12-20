import { BINS, HOP_SIZE as hop, WINDOW_SIZE, javascriptKernel, type Kernel } from '../dsp/kernel';
import type { Progress } from './repair';
import { batchSize, Frames } from './frames';
import { roomPrediction } from './roomPrediction';
import type { Trace } from './dynamics';

export type Dereverb = { kind: 'dereverb'; reduction: number; decay: number; early: number; sensitivity: number };
export const defaultDereverb: Dereverb = { kind: 'dereverb', reduction: 12, decay: 800, early: 40, sensitivity: 55 };

type Designer = (hz: number[], frameMs: number) => (power: Float64Array, gain: Float64Array) => void;

// Pool stereo power (never the waveforms) into overlapping triangular bands.
// Interpolating one gain field for all channels keeps the interchannel phase
// and level differences intact. Scratch storage is independent of duration.
function reshape(
  planes: Float32Array[],
  rate: number,
  design: Designer,
  progress: Progress,
  kernel: Kernel,
  trace?: Trace,
  prediction?: ReturnType<typeof roomPrediction>,
) {
  const length = planes[0].length;
  const hz = [0];
  while (hz.at(-1) < rate / 2) {
    const f = hz.at(-1);
    hz.push(f + Math.max(65, rate / WINDOW_SIZE, f * 0.055));
  }
  const index = new Uint16Array(BINS + 1);
  const mix = new Float64Array(BINS + 1);
  for (let k = 0, j = 0; k <= BINS; k++) {
    const f = (k * rate) / WINDOW_SIZE;
    while (hz[j + 1] < f) j++;
    index[k] = j;
    mix[k] = (f - hz[j]) / (hz[j + 1] - hz[j]);
  }
  const power = new Float64Array(hz.length);
  const gain = new Float64Array(hz.length);
  const update = design(hz, (hop * 1000) / rate);
  const output = planes.map((x) => x.slice());
  const batches = planes.map(() => new Frames(kernel));
  const gains = new Float64Array(BINS + 1);
  const frames = batches.map((b) => b.bins[0]);
  for (let center = -hop; center < length + BINS; center += batchSize * hop) {
    const count = Math.min(batchSize, Math.ceil((length + BINS - center) / hop));
    for (let c = 0; c < planes.length; c++) batches[c].read(planes[c], center, count);
    for (let j = 0; j < count; j++) {
      const p = center + j * hop;
      power.fill(0);
      for (let c = 0; c < frames.length; c++) {
        const frame = (frames[c] = batches[c].bins[j]);
        for (let k = 0; k <= BINS; k++) {
          const e = frame.r[k] ** 2 + frame.i[k] ** 2;
          power[index[k]] += e * (1 - mix[k]);
          power[index[k] + 1] += e * mix[k];
        }
      }
      update(power, gain);
      for (let k = 0; k <= BINS; k++) {
        const b = index[k];
        gains[k] = gain[b] + mix[k] * (gain[b + 1] - gain[b]);
      }
      prediction?.apply(frames, gains);
      let before = 0,
        after = 0;
      for (const frame of frames) {
        const { r, i } = frame;
        for (let k = 0; k <= BINS; k++) {
          const predict = prediction && k < prediction.bins;
          const a = predict ? prediction.re[k] : gains[k],
            b = predict ? prediction.im[k] : 0;
          if (trace) {
            const e = r[k] ** 2 + i[k] ** 2;
            before += e;
            after += e * (a * a + b * b);
          }
          const x = r[k],
            y = i[k];
          r[k] = (a - 1) * x - b * y;
          i[k] = (a - 1) * y + b * x;
        }
      }
      if (trace && p >= 0 && p < length) {
        const drop = 10 * Math.log10((before + 1e-8) / (after + 1e-8));
        if (drop >= 0.25) trace.values[p / hop] = drop;
      }
    }
    for (let c = 0; c < planes.length; c++) batches[c].add(output[c], center, count);
    progress(Math.min(1, (center + count * hop) / Math.max(1, length)));
  }
  progress(1);
  return output;
}

// A late-field model. Wait for the early reflections, then let each
// subband's energy decay by 60 dB per RT60. Only suppress a falling band
// when its delayed envelope can explain appreciably more than its current
// energy. Re-open immediately on new attacks, even over a long tail.
export function dereverb(
  input: Float32Array[],
  rate: number,
  opt: Dereverb,
  progress: Progress,
  kernel: Kernel = javascriptKernel(),
) {
  const trace: Trace = {
    step: hop,
    values: new Float32Array(Math.ceil(input[0].length / hop)),
    scale: Math.max(1, opt.reduction),
  };
  if (!opt.reduction) return { planes: input, trace };
  const design: Designer = (hz, ms) => {
    const delay = Math.max(1, Math.round(opt.early / ms));
    const history = Array.from({ length: delay }, () => new Float64Array(hz.length));
    const tail = new Float64Array(hz.length);
    const last = new Float64Array(hz.length);
    const smooth = new Float64Array(hz.length);
    const cut = new Float64Array(hz.length);
    const decay = 10 ** ((-6 * ms) / opt.decay);
    const close = 1 - Math.exp(-ms / 16);
    const follow = 1 - Math.exp(-ms / 18);
    const open = 1 - Math.exp(-ms / 13);
    const threshold = 10 ** ((4.2 - 0.04 * opt.sensitivity) / 10);
    let pos = 0;
    return (power, gain) => {
      const delayed = history[pos];
      for (let j = 0; j < hz.length; j++) {
        const e = power[j] + 0.35 * ((power[j - 1] ?? 0) + (power[j + 1] ?? 0));
        tail[j] = Math.max(delayed[j], decay * tail[j]);
        // Blend instantaneous and smoothed power so individual FFT
        // fluctuations do not open holes in held notes and room tone.
        delayed[j] = (smooth[j] + e) / 2;
        smooth[j] += follow * (e - smooth[j]);
        const excess = tail[j] / ((threshold * (e + smooth[j])) / 2 + 1e-8);
        const target = excess > 1 ? (excess - 1) / (excess + 1) : 0;
        const attack = e > 5 * last[j] + 1e-8;
        last[j] = e;
        cut[j] = attack ? 0 : cut[j] + (target - cut[j]) * (target > cut[j] ? close : open);
        gain[j] = 10 ** ((-opt.reduction * cut[j]) / 20);
      }
      pos = (pos + 1) % delay;
    };
  };
  const prediction = roomPrediction(input, rate, opt, kernel, (n) => progress(n * 0.38));
  const planes = reshape(input, rate, design, (n) => progress(0.38 + n * 0.62), kernel, trace, prediction);
  const count = trace.values.reduce((n, v) => n + Number(v >= 1), 0);
  const note = count
    ? ((count * hop) / rate).toFixed(2) + ' s with at least 1 dB reduction'
    : 'No strong late reflections detected.';
  return { planes, trace, note };
}

// Shift a smoothed source envelope, not the carrier frequencies. Estimate
// power density (correcting for band width), then sample at f / ratio.
// Limit deep-null boosts, avoid moving the Nyquist edge and match energy.
export function shiftFormants(
  input: Float32Array[],
  rate: number,
  semitones: number,
  smoothing: number,
  progress: Progress,
  kernel: Kernel = javascriptKernel(),
) {
  if (!semitones) return input;
  const ratio = 2 ** (semitones / 12);
  return reshape(
    input,
    rate,
    (hz, ms) => {
      const envelope = new Float64Array(hz.length);
      const density = new Float64Array(hz.length);
      const low = new Float64Array(hz.length);
      const bandwidth = hz.map((f, j) => ((hz[j + 1] ?? f) - (hz[j - 1] ?? f)) / 2);
      const alpha = Math.exp(-ms / 13);
      const weights = hz.map((f, j) => Math.exp(-(f - (hz[j - 1] ?? f)) / (Math.SQRT1_2 * smoothing)));
      const map = hz.map((f) => {
        const source = f / ratio;
        let k = 0;
        while (k < hz.length - 2 && hz[k + 1] < source) k++;
        const blend = Math.min(1, (source - hz[k]) / (hz[k + 1] - hz[k]));
        const edge = Math.max(0, Math.min(1, (rate / 2 - Math.max(f, source)) / (rate * 0.08), f / 180));
        return { k, blend, edge };
      });
      return (power, gain) => {
        let before = 0,
          after = 0;
        for (let j = 0; j < hz.length; j++) {
          density[j] = alpha * density[j] + ((1 - alpha) * power[j]) / bandwidth[j];
          low[j] = j ? density[j] + weights[j] * (low[j - 1] - density[j]) : density[j];
        }
        let y = low.at(-1);
        for (let j = hz.length - 1; j >= 0; j--) {
          if (j < hz.length - 1) y = low[j] + weights[j + 1] * (y - low[j]);
          envelope[j] = Math.log(y + 1e-12);
        }
        for (let j = 0; j < hz.length; j++) {
          const { k, blend, edge } = map[j];
          const target = envelope[k] + blend * (envelope[k + 1] - envelope[k]);
          gain[j] = Math.exp(Math.max(-1.7, Math.min(1.7, 0.5 * (target - envelope[j]))) * edge);
          before += power[j];
          after += power[j] * gain[j] ** 2;
        }
        const match = Math.min(2, Math.sqrt((before + 1e-8) / (after + 1e-8)));
        for (let j = 0; j < hz.length; j++) gain[j] *= match;
      };
    },
    progress,
    kernel,
  );
}
