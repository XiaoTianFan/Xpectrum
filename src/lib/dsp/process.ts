import { waveChannel, type Wave } from './wave';
import type { ChannelStrategy, SelectionArea } from '../../store';
import { BINS, normalization, HOP_SIZE, Kernel, OVERLAP, WINDOW_SIZE } from './kernel';
import { extendMask, fillMask, FrameSpan, melMap } from './mask';
import { gainMask } from './feather';
import { bandRadius, filterBand, type BandCut } from './bandCut';
import type { AudioPatch } from './pcm';

export interface Gain {
  selections: SelectionArea[];
  gainDb: number;
  hardness?: number;
  inverted?: boolean;
  floating?: boolean;
  channelStrategy: ChannelStrategy;
}

export interface Job extends FrameSpan {
  frames: number;
  sampleRate: number;
  sampleCount: number;
  samples: Float32Array[];
  wave?: { format: Wave; bytes: DataView; shared?: boolean };
  gain?: Gain;
  band?: BandCut;
}

export type JobFactory = (recycled?: Float32Array[]) => Job | Promise<Job>;

export interface BlockResult {
  start: number;
  levels: Uint16Array;
  peaks: Float32Array;
  decoded?: Float32Array[];
  patch?: AudioPatch;
  dirty?: ReturnType<typeof fillMask>;
  clippedSamples: number;
}

export function addDelta(samples: Float32Array, delta: Float32Array, firstFrame: number, frames: number, owned: number, inverseGain?: number, floating = false) {
  let clipped = 0;
  for (let offset = 0; offset < samples.length; offset += HOP_SIZE) {
    const hop = firstFrame + offset / HOP_SIZE;
    const first = Math.max(0, hop - frames + 1);
    const last = Math.min(hop, OVERLAP);
    const inv = (first * (OVERLAP + 1) + last) * HOP_SIZE;
    const size = Math.min(HOP_SIZE, samples.length - offset);
    for (let j = 0; j < size; j++) {
      const index = offset + j;
      if (delta[index] === 0 && inverseGain === undefined) continue;
      const projection = delta[index] * normalization[inv + j];
      // Apply the residual directly, exactly as playback subtracts the
      // masked signal. Inverting FFT bins would lose the Nyquist sample.
      const change = inverseGain === undefined ? projection : inverseGain * (samples[index] - projection);
      const value = samples[index] + change;
      if (index < owned && (value > 1 || value < -1)) clipped++;
      samples[index] = floating ? value : Math.min(1, Math.max(-1, value));
    }
  }
  return clipped;
}

export function processBlock(kernel: Kernel, job: Job): BlockResult | null {
  const { start, end, frames, sampleRate, gain, band } = job;
  const decoded = job.wave && Array.from({ length: job.wave.format.channels }, (_, c) =>
    waveChannel(job.wave.format, job.wave.bytes, c, job.wave.shared));
  const input = decoded ?? job.samples;
  const height = BINS / input.length;
  const count = end - start;
  const map = melMap(sampleRate, height);
  kernel.rowBins.set(map.bins);
  const peaks = new Float32Array(count);
  const result: BlockResult = { start, peaks, levels: kernel.levels, clippedSamples: 0 };

  if (decoded) result.decoded = decoded;

  // Include the gain frames that contribute to the audio under this block's
  // analysis windows. Adjacent jobs read overlapping input but own disjoint PCM.
  const first = gain ? alignedStart(start) : start;
  const last = gain ? Math.min(frames, end + OVERLAP) : end;
  const offset = (start - first) * HOP_SIZE;
  // Each sample needs four Hann windows, even at the file boundaries.
  // Without padding, dividing a filtered delta by the vanishing edge of
  // one window amplifies tiny spectral changes into full-scale clicks.
  // Keep groups of four aligned for the SIMD and adjacent-tile paths.
  const left = gain && start < OVERLAP ? 4 : 0;
  const paddedEnd = end === frames ? Math.ceil(job.sampleCount / HOP_SIZE) : end + OVERLAP;
  const windows = paddedEnd - first + left;
  const inputOffset = offset + left * HOP_SIZE;
  const remaining = job.sampleCount - start * HOP_SIZE;
  // Include any trailing samples after the last full STFT window.
  const length = (band || gain) && end === frames ? remaining : Math.min(remaining, (count + OVERLAP) * HOP_SIZE);
  const owned = end === frames ? length : count * HOP_SIZE;
  const samples = band ? filterBand(input, Math.min(start * HOP_SIZE, bandRadius(sampleRate)),
    length, band, sampleRate) : input;
  if (band) result.patch = { start: start * HOP_SIZE, samples: [] };
  // One frequency selection is constant along the entire time axis.
  const repeated = gain?.selections.length === 1 && gain.selections[0].type === 'frequency';
  // A whole-duration time selection is a scalar, including the Nyquist
  // component. Keep a printed bus sample-for-sample equivalent to applying
  // the same gain at a fader. Only partial masks need an FFT round trip.
  const uniform = gain?.floating && !gain.inverted && gain.selections.some(s =>
    s.type === 'time' && Math.min(s.startX, s.endX) <= 0 && Math.max(s.startX, s.endX) >= 1);
  let masked = false;
  if (uniform) {
    result.dirty = { dirtyFrameRange: { start, end: end - 1 }, dirtyBinRange: { start: 0, end: BINS - 1 } };
    result.patch = { start: start * HOP_SIZE, samples: [] };
  } else if (gain) {
    const weights = repeated ? kernel.weights : kernel.weights.subarray(left * BINS);
    result.dirty = gainMask(gain.selections, first, repeated ? 1 : last - first, frames, map.rows, weights, sampleRate, gain.hardness);
    masked = !!result.dirty;
    if (gain.inverted) result.dirty = {
      dirtyFrameRange: { start, end: end - 1 }, dirtyBinRange: { start: 0, end: BINS - 1 },
    };
    if (!result.dirty) return null;
    if (repeated) result.dirty.dirtyFrameRange.end = last - 1;
    else extendMask(kernel.weights, left, left + last - first, windows);
    result.patch = { start: start * HOP_SIZE, samples: [] };
  }

  for (let c = 0; c < samples.length; c++) {
    const audio = samples[c].subarray(offset, offset + length);
    const selected = gain && (gain.channelStrategy === 'all' || c === (gain.channelStrategy === 'left' ? 0 : 1));
    if (selected && uniform) {
      const scale = 10 ** (gain.gainDb / 20);
      for (let i = 0; i < audio.length; i++) {
        audio[i] *= scale;
        if (i < owned && Math.abs(audio[i]) > 1) result.clippedSamples++;
      }
      kernel.input.set(audio);
    } else if (selected) {
      if (left || paddedEnd > last || job.sampleCount < WINDOW_SIZE) kernel.input.fill(0);
      kernel.input.set(samples[c], left * HOP_SIZE);
      const delta = 10 ** (gain.gainDb / 20) - 1;
      if (masked) kernel.gain(windows, gain.inverted ? 1 : delta, repeated);
      else kernel.output.fill(0, inputOffset, inputOffset + length);
      if (!gain.floating && !gain.inverted && kernel.mix && length % HOP_SIZE === 0) {
        result.clippedSamples += kernel.mix(inputOffset, length, start + OVERLAP, paddedEnd + OVERLAP, owned);
        audio.set(kernel.input.subarray(0, owned));
      } else {
        result.clippedSamples += addDelta(audio, kernel.output.subarray(inputOffset), start + OVERLAP, paddedEnd + OVERLAP, owned,
          gain.inverted ? delta : undefined, gain.floating);
        kernel.input.set(audio);
      }
    } else {
      kernel.input.set(audio);
    }
    if (band) {
      for (let i = 0; i < owned; i++) if (Math.abs(audio[i]) > 1) result.clippedSamples++;
    }
    result.patch?.samples.push(selected || band ? audio.subarray(0, owned) : null);
    if (audio.length < WINDOW_SIZE) kernel.input.fill(0, audio.length, WINDOW_SIZE);
    kernel.analyze(count, height, c * height);
    for (let i = 0; i < count; i++) peaks[i] = Math.max(peaks[i], kernel.peaks[i]);
  }
  result.levels = kernel.levels.slice(0, count * BINS);
  return result;
}

// All jobs group a given window with the same three SIMD neighbors. This
// fixes floating-point addition order where their resynthesized audio overlaps.
function alignedStart(start: number) {
  return Math.max(0, Math.floor((start - OVERLAP) / 4) * 4);
}

export function inputSpan(span: FrameSpan, frames: number, edit: boolean) {
  const start = edit ? alignedStart(span.start) : span.start;
  const end = edit ? Math.min(frames, span.end + OVERLAP) : span.end;
  return { start: start * HOP_SIZE, length: (end - start - 1) * HOP_SIZE + WINDOW_SIZE };
}
