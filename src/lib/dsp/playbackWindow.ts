import { PAGE_SIZE, PcmAudio } from './pcm';
import type { PlaybackSource } from './playbackLoop';

const BLOCK = 4 * PAGE_SIZE;
const LIMIT = 8;

export function needsPlaybackWindow(audio: PcmAudio) {
  return audio.length * audio.numberOfChannels * Float32Array.BYTES_PER_ELEMENT > 16 * 1024 * 1024;
}

// Keep up to 4 MiB of stereo PCM in the worklet, independent of file length.
// Two blocks start playback immediately. Position ticks build the remaining
// lookahead, then each consumed block funds its own replacement.
export class PlaybackWindow {
  private pending = 0;

  constructor(private audio: PlaybackSource, private cursor: number) {}

  next(recycled?: Float32Array[]) {
    if (recycled) this.pending--;
    if (this.cursor >= this.audio.length || this.pending >= LIMIT) return;
    const start = this.cursor;
    const frames = Math.min(BLOCK, this.audio.length - start);
    const channels = this.audio.planes.map((_, c) => this.audio.read(c, start, frames, recycled?.[c]));
    this.cursor += frames;
    this.pending++;
    return { start, channels };
  }
}
