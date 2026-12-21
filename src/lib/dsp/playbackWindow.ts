import { PAGE_SIZE, PcmAudio, hasPlaybackPages } from './pcm';
import { PlaybackLoop, type PlaybackSource } from './playbackLoop';

const BLOCK = 4 * PAGE_SIZE;
const LIMIT = 8;

export function needsPlaybackWindow(audio: PcmAudio) {
  return audio.streaming || (audio.length * audio.numberOfChannels * Float32Array.BYTES_PER_ELEMENT > 16 * 1024 * 1024
    && !hasPlaybackPages(audio));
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
    // Limit spectral reconstruction per tick and keep the worklet's
    // lookahead inside the audition cache shared with the meters.
    const source = this.audio instanceof PlaybackLoop ? this.audio.audio : this.audio;
    const block = source.streaming ? 4096 : this.audio instanceof PlaybackLoop && this.audio.mode ? PAGE_SIZE : BLOCK;
    const frames = Math.min(block, this.audio.length - start);
    const channels = this.audio.planes.map((_, c) => this.audio.read(c, start, frames, recycled?.[c]));
    this.cursor += frames;
    this.pending++;
    return { start, channels };
  }
}
