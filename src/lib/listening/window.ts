import { PcmAudio } from '../dsp/pcm';
import type { Hardware } from './hardware';

export const hardwareBlock = 65536;
export type ListenRange = { from: number; to: number };
type Window = {
  effect: Hardware;
  start: number;
  through: number;
  blocks: Float32Array[][];
};
const playing = new WeakMap<PcmAudio, Window>();

// Keep a small window near the playing cursor while the worker owns the
// full arrays. The complete result moves back by transfer after metering.
// Matching input loudness needs that final measurement.
export function openWindow(audio: PcmAudio, effect: Hardware, position: number) {
  if (audio.duration < 12 || effect.match) return;
  const rate = audio.sampleRate;
  const at = audio.length * Math.min(1, Math.max(position / 100, 0));
  const from = Math.max(0, Math.floor((at - 0.12 * rate) / hardwareBlock) * hardwareBlock);
  // At most 8 MiB of additional stereo samples at any rate.
  const to = Math.min(audio.length, from + 16 * hardwareBlock, at + Math.max(8 * rate, 0.06 * audio.length));
  const partial: Window = { effect, start: from, through: from, blocks: [] };
  playing.set(audio, partial);
  return {
    range: { from, to },
    add: (offset: number, block: Float32Array[]) => {
      if (
        offset !== partial.through ||
        block.length !== audio.numberOfChannels ||
        block.some((p) => p.length !== Math.min(hardwareBlock, audio.length - offset))
      )
        throw Error('Incomplete listening preview.');
      partial.blocks.push(block);
      partial.through += block[0].length;
    },
    close: () => {
      if (playing.get(audio) === partial) playing.delete(audio);
    },
  };
}
export function hardwarePrefix(audio: PcmAudio, effect: Hardware) {
  const partial = playing.get(audio);
  if (partial?.effect !== effect || !partial.blocks.length) return;
  const buffer = PcmAudio.stream(
    audio.sampleRate,
    audio.numberOfChannels,
    audio.length,
    hardwareBlock,
    (from, count) =>
      partial.blocks[(from - partial.start) / hardwareBlock] ?? audio.planes.map((_, c) => audio.read(c, from, count)),
    'independent',
    2,
  );
  return { buffer, partial };
}
