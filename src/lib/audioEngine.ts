import type { AudioHistoryState } from '../store';
import { BINS, BLOCK, frameCount, HOP_SIZE, WINDOW_SIZE } from './dsp/kernel';
import { editSpans, FrameSpan } from './dsp/mask';
import { bandRadius, checkBand, type BandCut } from './dsp/bandCut';
import { PAGE_SIZE, PcmAudio } from './dsp/pcm';
import type { Wave } from './dsp/wave';
import { runJobs, JobProgress } from './dsp/pool';
import { BlockResult, Gain, inputSpan, JobFactory } from './dsp/process';

export { frameCount, WINDOW_SIZE, HOP_SIZE };
export { warmUpDsp } from './dsp/pool';

export interface SpectrumTile {
  levels: Uint16Array;
  peaks: Float32Array;
  peakPower: number;
}

export interface Spectrogram {
  tiles: SpectrumTile[];
  peakPower: number;
  frames: number;
  channels: number;
}

function processSpans(buffer: PcmAudio, spans: FrameSpan[], gain?: Gain, progress?: JobProgress, band?: BandCut) {
  const frames = frameCount(buffer.length);
  const jobs: JobFactory[] = [];
  for (const span of spans) {
    // Split long spans at tile boundaries. Interior results can be installed
    // directly, while a short selection always uses a single worker round trip.
    for (let start = span.start; start < span.end;) {
      const end = span.end - start <= BLOCK ? span.end : start + BLOCK - start % BLOCK;
      const first = start;
      const input = inputSpan({ start, end }, frames, !!gain);
      if (gain && input.start + input.length >= frames * HOP_SIZE + WINDOW_SIZE - HOP_SIZE) {
        // Partial final hops also contribute to the padded inverse windows.
        input.length = buffer.length - input.start;
      }
      if (band) {
        const radius = bandRadius(buffer.sampleRate);
        const left = Math.min(input.start, radius);
        input.length = (end === frames ? buffer.length - input.start : input.length + radius) + left;
        input.start -= left;
      }
      jobs.push(recycled => ({
        start: first, end, frames, sampleCount: buffer.length, sampleRate: buffer.sampleRate, gain, band,
        samples: buffer.planes.map((_, c) => buffer.read(c, input.start, input.length, gain ? undefined : recycled?.[c])),
      }));
      start = end;
    }
  }
  return runJobs(jobs, progress);
}

function spectrumFromBlocks(buffer: PcmAudio, blocks: BlockResult[], previous?: Spectrogram): Spectrogram {
  const tiles = previous ? previous.tiles.slice() : [];
  for (const block of blocks) {
    let offset = 0;
    while (offset < block.peaks.length) {
      const frame = block.start + offset;
      const index = Math.floor(frame / BLOCK);
      const dest = frame % BLOCK;
      const count = Math.min(BLOCK - dest, block.peaks.length - offset);
      if (!previous || (dest === 0 && count === previous.tiles[index].peaks.length && count === block.peaks.length)) {
        tiles[index] = { levels: block.levels, peaks: block.peaks, peakPower: Math.max(...block.peaks) };
      } else {
        if (tiles[index] === previous.tiles[index]) {
          const { levels, peaks } = previous.tiles[index];
          tiles[index] = { levels: levels.slice(), peaks: peaks.slice(), peakPower: 0 };
        }
        const tile = tiles[index];
        tile.peaks.set(block.peaks.subarray(offset, offset + count), dest);
        tile.levels.set(block.levels.subarray(offset * BINS, (offset + count) * BINS), dest * BINS);
        tile.peakPower = Math.max(...tile.peaks);
      }
      offset += count;
    }
  }
  const peakPower = tiles.reduce((peak, tile) => Math.max(peak, tile.peakPower), 0);
  return { tiles, peakPower, frames: frameCount(buffer.length), channels: buffer.numberOfChannels };
}

// Read only when a worker has capacity, even on very long recordings.
// A tile owns a whole number of PCM pages. The last one also owns the
// partial hop past the final full analysis window.
export async function analyzeWave(wave: Wave, read: (offset: number, bytes: number) => Promise<DataView>, progress: JobProgress) {
  const { channels, rate: sampleRate, length: sampleCount, stride, offset } = wave;
  const frames = frameCount(sampleCount);
  const jobs: JobFactory[] = [];
  for (let start = 0; start < frames; start += BLOCK) {
    const end = Math.min(start + BLOCK, frames);
    const input = inputSpan({ start, end }, frames, false);
    const count = end === frames ? sampleCount - input.start : input.length;
    jobs.push(async () => ({
      start, end, frames, sampleRate, sampleCount, samples: [],
      wave: { format: wave, bytes: await read(offset + input.start * stride, count * stride) },
    }));
  }
  const blocks = await runJobs(jobs, progress);
  const planes = Array.from({ length: channels }, () => [] as Float32Array[]);
  for (const block of blocks) {
    const count = block.start + BLOCK >= frames ? sampleCount - block.start * HOP_SIZE : BLOCK * HOP_SIZE;
    block.decoded.forEach((samples, c) => {
      for (let i = 0; i < count; i += PAGE_SIZE) planes[c].push(samples.subarray(i, Math.min(i + PAGE_SIZE, count)));
    });
  }
  const audioBuffer = PcmAudio.fromPages(planes, sampleRate, sampleCount);
  return { audioBuffer, spectrogram: spectrumFromBlocks(audioBuffer, blocks), frames,
    bins: BINS, duration: audioBuffer.duration, sampleRate, channels };
}

export async function processAudioToSpectrogram(source: AudioBuffer | PcmAudio, progress?: JobProgress) {
  const audioBuffer = source instanceof PcmAudio ? source : PcmAudio.from(source);
  const { duration, sampleRate, numberOfChannels: channels } = audioBuffer;
  if (channels < 1 || channels > 2) throw new Error('Only mono and stereo audio are supported.');
  const frames = frameCount(audioBuffer.length);
  const blocks = await processSpans(audioBuffer, [{ start: 0, end: frames }], undefined, progress);
  const spectrogram = spectrumFromBlocks(audioBuffer, blocks);
  return { audioBuffer, spectrogram, frames, bins: BINS, duration, sampleRate, channels };
}

// Reuse display tiles outside edited samples. A prepended or appended
// section changes the analysis grid, so rebuild it for the new duration.
export async function refreshRegions(state: AudioHistoryState, audioBuffer: PcmAudio, ranges: FrameSpan[], progress?: JobProgress) {
  if (state.audioBuffer.length !== audioBuffer.length) return processAudioToSpectrogram(audioBuffer, progress);
  const spans: FrameSpan[] = [];
  for (const range of ranges.slice().sort((a, b) => a.start - b.start)) {
    const start = Math.max(0, Math.floor((range.start - WINDOW_SIZE) / HOP_SIZE) + 1);
    const end = Math.min(state.frames, Math.ceil(range.end / HOP_SIZE));
    const last = spans.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else if (start < end) spans.push({ start, end });
  }
  const blocks = await processSpans(audioBuffer, spans, undefined, progress);
  return { audioBuffer, spectrogram: spectrumFromBlocks(audioBuffer, blocks, state.spectrogram) };
}

export async function reduceBand(source: PcmAudio, band: BandCut, progress?: JobProgress) {
  const error = checkBand(band, source.sampleRate);
  if (error) throw new RangeError(error);
  const frames = frameCount(source.length);
  const blocks = await processSpans(source, [{ start: 0, end: frames }], undefined, progress, band);
  if (blocks.some(block => block.clippedSamples > 0)) {
    throw new RangeError('This cut would cause clipping. Lower the recording gain first or try a smaller reduction.');
  }
  const audioBuffer = source.withPatches(blocks.map(block => block.patch!));
  return { audioBuffer, spectrogram: spectrumFromBlocks(audioBuffer, blocks), frames, bins: BINS,
    duration: source.duration, sampleRate: source.sampleRate, channels: source.numberOfChannels };
}

export async function editAudio(state: AudioHistoryState, gain: Gain, progress?: JobProgress) {
  if (gain.channelStrategy === 'right' && state.channels < 2) return null;
  const spans = gain.inverted ? [{ start: 0, end: state.frames }] : editSpans(gain.selections, state.frames);
  const blocks = await processSpans(state.audioBuffer, spans, gain, progress);
  if (!blocks.length) return null;

  const audioBuffer = state.audioBuffer.withPatches(blocks.map(block => block.patch!));
  const spectrogram = spectrumFromBlocks(audioBuffer, blocks, state.spectrogram);
  const dirtyFrameRange = { start: state.frames, end: 0 };
  const dirtyBinRange = { start: BINS, end: 0 };
  let clippedSamples = 0;
  for (const block of blocks) {
    const dirty = block.dirty!;
    dirtyFrameRange.start = Math.min(dirtyFrameRange.start, dirty.dirtyFrameRange.start);
    dirtyFrameRange.end = Math.max(dirtyFrameRange.end, dirty.dirtyFrameRange.end);
    dirtyBinRange.start = Math.min(dirtyBinRange.start, dirty.dirtyBinRange.start);
    dirtyBinRange.end = Math.max(dirtyBinRange.end, dirty.dirtyBinRange.end);
    clippedSamples += block.clippedSamples;
  }
  return { audioBuffer, spectrogram, dirtyFrameRange, dirtyBinRange, clippedSamples };
}
