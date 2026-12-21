import type { Measurements } from './measurements';
import { BINS, HOP_SIZE, WINDOW_SIZE, javascriptKernel, type Kernel } from '../dsp/kernel';
import type { Progress } from './repair';
import { batchSize, Frames } from './frames';
import type { SampleSpan } from '../dsp/audition';
import { roomSettings, roomBands, decayAt, type RoomProfile, type Reflection } from './roomCurve';
import { roomPrediction, roomSpacing } from './roomPrediction';
import { cancelReflection, mixReflection } from './reflection';
import type { Trace } from './dynamics';

export type Dereverb = {
  kind: 'dereverb';
  reduction: number;
  decay: number;
  early: number;
  sensitivity: number;
  smoothing: number;
  mode: 'auto' | 'adjusted' | 'manual';
  scope?: SampleSpan[];
};
export const defaultDereverb: Dereverb = {
  kind: 'dereverb',
  reduction: 12,
  decay: 800,
  early: 40,
  sensitivity: 55,
  smoothing: 45,
  mode: 'auto',
};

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
  purpose: 'room' | 'formant',
  trace?: Trace,
  prediction?: ReturnType<typeof roomPrediction>,
  inPlace = false,
) {
  const length = planes[0].length;
  const formant = purpose === 'formant';
  const spacing = formant ? 1 : roomSpacing(rate);
  const hop = HOP_SIZE / spacing;
  const lastBin = BINS / spacing;
  const size = WINDOW_SIZE / spacing;
  const hz = [0];
  while (hz.at(-1) < rate / 2) {
    const f = hz.at(-1);
    const step = formant ? Math.max(31, f * 0.025) : Math.max(65, f * 0.055);
    hz.push(f + Math.max(step, rate / size));
  }
  const index = new Uint16Array(lastBin + 1);
  const mix = new Float64Array(lastBin + 1);
  for (let k = 0, j = 0; k <= lastBin; k++) {
    const f = (k * rate) / size;
    while (hz[j + 1] < f) j++;
    index[k] = j;
    mix[k] = (f - hz[j]) / (hz[j + 1] - hz[j]);
  }
  const power = new Float64Array(hz.length);
  const gain = new Float64Array(hz.length);
  const update = design(hz, (hop * 1000) / rate);
  // If the caller owns the samples, retain just the three overlapping
  // hops of input before adding the spectral delta in place.
  const output = inPlace ? planes : planes.map((x) => x.slice());
  const staging = inPlace ? planes.map(() => new Float32Array((batchSize + 3) * hop)) : null;
  const batches = planes.map(() => new Frames(kernel, spacing));
  const gains = new Float64Array(lastBin + 1);
  const bins = new Float64Array(lastBin + 1);
  const frames = batches.map((b) => b.bins[0]);
  for (let center = -hop; center < length + lastBin; center += batchSize * hop) {
    const count = Math.min(batchSize, Math.ceil((length + lastBin - center) / hop));
    for (let c = 0; c < planes.length; c++) {
      if (staging) {
        const buf = staging[c],
          start = center + hop;
        buf.copyWithin(0, batchSize * hop);
        buf.fill(0, 3 * hop);
        buf.set(planes[c].subarray(start, start + count * hop), 3 * hop);
        batches[c].read(buf, lastBin, count);
      } else batches[c].read(planes[c], center, count);
    }
    for (let j = 0; j < count; j++) {
      const p = center + j * hop;
      power.fill(0);
      if (formant) bins.fill(0);
      for (let c = 0; c < frames.length; c++) {
        const frame = (frames[c] = batches[c].bins[j]);
        for (let k = 0; k <= lastBin; k++) {
          const e = frame.r[k] ** 2 + frame.i[k] ** 2;
          if (formant) bins[k] += e;
          power[index[k]] += e * (1 - mix[k]);
          power[index[k] + 1] += e * mix[k];
        }
      }
      update(power, gain);
      for (let k = 0; k <= lastBin; k++) {
        const b = index[k];
        gains[k] = gain[b] + mix[k] * (gain[b + 1] - gain[b]);
      }
      if (formant) matchFormantEnergy(gains, bins);
      prediction?.apply(frames, gains);
      let before = 0,
        after = 0;
      for (const frame of frames) {
        const { r, i } = frame;
        for (let k = 0; k <= lastBin; k++) {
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
  settings: Dereverb,
  progress: Progress,
  kernel: Kernel = javascriptKernel(),
  profile?: RoomProfile,
  cache?: Measurements,
) {
  const opt = roomSettings(settings, profile);
  const bands = profile?.decay && opt.mode !== 'manual' ? roomBands(profile, opt) : null;
  const hop = HOP_SIZE / roomSpacing(rate);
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
    // The linked detector compares energy at two different times. Allow
    // a longer hold where the predictor independently confirms late energy.
    const scale = bands ? 1 + 0.4 * (prediction?.weight ?? 0) : 1;
    const decay = hz.map((f) => 10 ** ((-6 * ms) / (bands ? decayAt(bands, f) * scale : opt.decay)));
    const close = 1 - Math.exp(-ms / 16);
    const follow = 1 - Math.exp(-ms / 18);
    const open = 1 - Math.exp(-ms / 13);
    const threshold = 10 ** ((4.2 - 0.04 * (prediction?.sensitivity ?? opt.sensitivity)) / 10);
    let pos = 0;
    return (power, gain) => {
      const delayed = history[pos];
      for (let j = 0; j < hz.length; j++) {
        const e = power[j] + 0.35 * ((power[j - 1] ?? 0) + (power[j + 1] ?? 0));
        tail[j] = Math.max(delayed[j], decay[j] * tail[j]);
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
  let reflection: Reflection;
  const direct = cancelReflection(
    input,
    rate,
    opt,
    kernel,
    (n) => progress(0.09 * n),
    (tap) => {
      reflection = tap;
    },
    cache,
  );
  const work = direct ?? input;
  const prediction = roomPrediction(
    work,
    rate,
    opt,
    kernel,
    (n) => progress(0.09 + n * 0.33),
    !!bands,
    cache,
    !!direct,
  );
  const planes = reshape(
    work,
    rate,
    design,
    (n) => progress(0.42 + n * (direct ? 0.53 : 0.58)),
    kernel,
    'room',
    direct ? undefined : trace,
    prediction,
    !!direct,
  );
  if (direct) mixReflection(input, planes, opt.reduction, hop, trace.values, (n) => progress(0.95 + 0.05 * n));
  const count = trace.values.reduce((n, v) => n + Number(v >= 1), 0);
  const note = count
    ? ((count * hop) / rate).toFixed(2) + ' s with at least 1 dB reduction'
    : 'No strong late reflections detected.';
  const weak = !!prediction?.weak && !direct && !profile?.measured;
  return { planes, trace, note, roomEvidence: { tap: reflection, weak } };
}

function matchFormantEnergy(gains: Float64Array, bins: Float64Array) {
  // Normalize using the gains actually interpolated at each FFT bin.
  // Measuring band centres instead loses level at steep resonances.
  let dry = 0,
    wet = 0;
  for (let k = 0; k <= BINS; k++) {
    const e = k === 0 || k === BINS ? 0.5 * bins[k] : bins[k];
    dry += e;
    wet += e * gains[k] * gains[k];
  }
  // Cap total boost at 24 dB, including level compensation.
  // Redistribute the remaining energy away from deep nulls.
  const cap = 16;
  const match = Math.min(4, Math.sqrt((dry + 1e-10) / (wet + 1e-10)));
  let full = 0,
    rest = 0;
  for (let k = 0; k <= BINS; k++) {
    const g = gains[k] * match;
    const e = k === 0 || k === BINS ? 0.5 * bins[k] : bins[k];
    if (g > cap) full += e * cap * cap;
    else rest += e * g * g;
    gains[k] = Math.min(cap, g);
  }
  if (full && rest > 1e-10) {
    const correction = Math.min(1.25, Math.sqrt(Math.max(0, dry - full) / rest));
    for (let k = 0; k <= BINS; k++) gains[k] = Math.min(cap, gains[k] * correction);
  }
}

// Shift a smoothed spectral envelope over unchanged carriers. Estimate
// power density (correcting for band width), then sample at f / ratio.
// Limit deep-null boosts, avoid moving the Nyquist edge and match energy.
export function shiftFormants(
  input: Float32Array[],
  rate: number,
  semitones: number,
  smoothing: number,
  progress: Progress,
  kernel: Kernel = javascriptKernel(),
  inPlace = false,
) {
  if (!semitones) return input;
  const ratio = 2 ** (semitones / 12);
  return reshape(
    input,
    rate,
    (hz, ms) => {
      const envelope = new Float64Array(hz.length);
      const density = new Float64Array(hz.length);

      const bandwidth = hz.map((f, j) => ((hz[j + 1] ?? f) - (hz[j - 1] ?? f)) / 2);
      const alpha = Math.exp(-ms / 13);
      // A normalized Gaussian kernel in Hz keeps the same bandwidth
      // across resonances despite the nonuniform analysis grid.
      const width = Math.max(1, 0.9 * smoothing);
      const filters = hz.map((f) => {
        let low = 0,
          high = hz.length;
        while (hz[low] < f - width * 3.75) low++;
        while (hz[high - 1] > f + width * 3.75) high--;
        const w = Float64Array.from({ length: high - low }, (_, i) =>
          Math.exp(-0.5 * ((hz[low + i] - f) / width) ** 2),
        );
        const normal = w.reduce((s, x, i) => s + x * bandwidth[i + low], 0);
        return { low, weights: w.map((x) => x / normal) };
      });
      const map = hz.map((f) => {
        const source = f / ratio;
        let k = 0;
        while (k < hz.length - 2 && hz[k + 1] < source) k++;
        const blend = Math.min(1, (source - hz[k]) / (hz[k + 1] - hz[k]));
        const edge = Math.max(0, Math.min(1, (rate / 2 - Math.max(f, source)) / (rate * 0.08), f / 180));
        return { k, blend, edge };
      });
      return (power, gain) => {
        for (let j = 0; j < hz.length; j++) {
          density[j] = alpha * density[j] + (1 - alpha) * power[j];
        }
        for (let j = 0; j < hz.length; j++) {
          const { low, weights } = filters[j];
          let e = 0;
          for (let k = 0; k < weights.length; k++) e += weights[k] * density[low + k];
          envelope[j] = Math.log(e + 1e-14);
        }
        for (let j = 0; j < hz.length; j++) {
          const { k, blend, edge } = map[j];
          const target = envelope[k] + blend * (envelope[k + 1] - envelope[k]);
          gain[j] = Math.exp(Math.max(-2.4, Math.min(2.4, 0.6 * (target - envelope[j]))) * edge);
        }
      };
    },
    progress,
    kernel,
    'formant',
    undefined,
    undefined,
    inPlace,
  );
}
