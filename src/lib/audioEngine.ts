import type { AudioHistoryState } from '../store';
import { BINS, BLOCK, HOP_SIZE, WINDOW_SIZE } from './dsp/kernel';
import { editSpans, FrameSpan } from './dsp/mask';
import { PcmAudio } from './dsp/pcm';
import { runJobs } from './dsp/pool';
import { BlockResult, Gain, inputSpan, JobFactory } from './dsp/process';

export { WINDOW_SIZE, HOP_SIZE };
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

export async function decodeAudioFile(file: File, audioCtx: AudioContext): Promise<AudioBuffer> {
  return audioCtx.decodeAudioData(await file.arrayBuffer());
}

export function frameCount(length: number) {
  return Math.max(1, Math.floor((length - WINDOW_SIZE) / HOP_SIZE) + 1);
}

function processSpans(buffer: PcmAudio, spans: FrameSpan[], gain?: Gain) {
  const frames = frameCount(buffer.length);
  const jobs: JobFactory[] = [];
  for (const span of spans) {
    // Split long spans at tile boundaries. Interior results can be installed
    // directly, while a short selection always uses a single worker round trip.
    for (let start = span.start; start < span.end;) {
      const end = span.end - start <= BLOCK ? span.end : start + BLOCK - start % BLOCK;
      const first = start;
      const input = inputSpan({ start, end }, frames, !!gain);
      jobs.push(recycled => ({
        start: first, end, frames, sampleCount: buffer.length, sampleRate: buffer.sampleRate, gain,
        samples: buffer.planes.map((_, c) => buffer.read(c, input.start, input.length, gain ? undefined : recycled?.[c])),
      }));
      start = end;
    }
  }
  return runJobs(jobs);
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

export async function processAudioToSpectrogram(source: AudioBuffer | PcmAudio) {
  const audioBuffer = source instanceof PcmAudio ? source : PcmAudio.from(source);
  const { duration, sampleRate, numberOfChannels: channels } = audioBuffer;
  if (channels < 1 || channels > 2) throw new Error('Only mono and stereo audio are supported.');
  const frames = frameCount(audioBuffer.length);
  const blocks = await processSpans(audioBuffer, [{ start: 0, end: frames }]);
  const spectrogram = spectrumFromBlocks(audioBuffer, blocks);
  return { audioBuffer, spectrogram, frames, bins: BINS, duration, sampleRate, channels };
}

export async function editAudio(state: AudioHistoryState, gain: Gain) {
  if (gain.channelStrategy === 'right' && state.channels < 2) return null;
  const spans = editSpans(gain.selections, state.frames);
  const blocks = await processSpans(state.audioBuffer, spans, gain);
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
