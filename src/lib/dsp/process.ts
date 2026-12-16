import type { ChannelStrategy, SelectionArea } from '../../store';
import { BINS, normalization, HOP_SIZE, Kernel, OVERLAP, WINDOW_SIZE } from './kernel';
import { fillMask, FrameSpan, melMap } from './mask';
import type { AudioPatch } from './pcm';

export interface Gain {
  selections: SelectionArea[];
  gainDb: number;
  channelStrategy: ChannelStrategy;
}

export interface Job extends FrameSpan {
  frames: number;
  sampleRate: number;
  sampleCount: number;
  samples: Float32Array[];
  gain?: Gain;
}

export type JobFactory = (recycled?: Float32Array[]) => Job;

export interface BlockResult {
  start: number;
  levels: Uint16Array;
  peaks: Float32Array;
  patch?: AudioPatch;
  dirty?: ReturnType<typeof fillMask>;
  clippedSamples: number;
}

export function addDelta(samples: Float32Array, delta: Float32Array, firstFrame: number, frames: number, owned: number) {
  let clipped = 0;
  for (let offset = 0; offset < samples.length; offset += HOP_SIZE) {
    const hop = firstFrame + offset / HOP_SIZE;
    const first = Math.max(0, hop - frames + 1);
    const last = Math.min(hop, OVERLAP);
    const inv = (first * (OVERLAP + 1) + last) * HOP_SIZE;
    const size = Math.min(HOP_SIZE, samples.length - offset);
    for (let j = 0; j < size; j++) {
      const index = offset + j;
      if (delta[index] === 0) continue;
      const value = samples[index] + delta[index] * normalization[inv + j];
      if (index < owned && (value > 1 || value < -1)) clipped++;
      samples[index] = Math.min(1, Math.max(-1, value));
    }
  }
  return clipped;
}

export function processBlock(kernel: Kernel, job: Job): BlockResult | null {
  const { start, end, frames, sampleRate, samples, gain } = job;
  const count = end - start;
  const height = BINS / samples.length;
  const map = melMap(sampleRate, height);
  kernel.rowBins.set(map.bins);
  const peaks = new Float32Array(count);
  const result: BlockResult = { start, peaks, levels: kernel.levels, clippedSamples: 0 };

  // Include the gain frames that contribute to the audio under this block's
  // analysis windows. Adjacent jobs read overlapping input but own disjoint PCM.
  const first = gain ? alignedStart(start) : start;
  const last = gain ? Math.min(frames, end + OVERLAP) : end;
  const offset = (start - first) * HOP_SIZE;
  const length = Math.min(job.sampleCount - start * HOP_SIZE, (count + OVERLAP) * HOP_SIZE);
  const owned = end === frames ? length : count * HOP_SIZE;
  // One frequency selection is constant along the entire time axis.
  const repeated = gain?.selections.length === 1 && gain.selections[0].type === 'frequency';
  if (gain) {
    result.dirty = fillMask(gain.selections, first, repeated ? 1 : last - first, frames, map.rows, kernel.weights);
    if (!result.dirty) return null;
    if (repeated) result.dirty.dirtyFrameRange.end = last - 1;
    result.patch = { start: start * HOP_SIZE, samples: [] };
  }

  for (let c = 0; c < samples.length; c++) {
    const audio = samples[c].subarray(offset, offset + length);
    const selected = gain && (gain.channelStrategy === 'all' || c === (gain.channelStrategy === 'left' ? 0 : 1));
    if (selected) {
      kernel.input.set(samples[c]);
      kernel.gain(last - first, 10 ** (gain.gainDb / 20) - 1, repeated);
      if (kernel.mix && length % HOP_SIZE === 0) {
        result.clippedSamples += kernel.mix(offset, length, start, frames, owned);
        audio.set(kernel.input.subarray(0, owned));
      } else {
        result.clippedSamples += addDelta(audio, kernel.output.subarray(offset), start, frames, owned);
        kernel.input.set(audio);
      }
    } else {
      kernel.input.set(audio);
    }
    result.patch?.samples.push(selected ? audio.subarray(0, owned) : null);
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
