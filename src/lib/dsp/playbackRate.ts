import type { PlaybackSource } from './playbackLoop';
import { sampleBuffer } from './pcm';

export const speeds = [.5, .75, 1, 1.25, 1.5, 2] as const;
export type Speed = typeof speeds[number];

// Playback modifications are monitoring only. The editor and meters continue
// to address the original source in whole samples, including across loop cuts.
export function sourceSample(frame: number, start: number, speed: Speed, length: number) {
  return Math.min(length, start + Math.round(frame * speed));
}

const radius = 128;
const taps = radius * 2 + 1;

// All supported rates are multiples of 1/4. Four fractional delays suffice
// for bandlimited varispeed. Downsampling without the low pass would fold
// energy above the new Nyquist frequency back into the audible band.
function phases(speed: Speed) {
  const cutoff = .96 / Math.max(1, speed);
  return Array.from({ length: 4 }, (_, phase) => {
    const kernel = new Float64Array(taps);
    let sum = 0;
    for (let i = 0; i < taps; i++) {
      const x = Math.PI * (i - radius - phase / 4);
      const theta = x / radius;
      const window = .42 + .5 * Math.cos(theta) + .08 * Math.cos(2 * theta);
      kernel[i] = window * (x ? Math.sin(x * cutoff) / x : cutoff);
      sum += kernel[i];
    }
    return kernel.map(value => value / sum);
  });
}

// WSOLA. Keep every channel on one time map by measuring similarity on
// the more energetic channel and applying the winning lag to both channels.
export function bestLag(tail: Float32Array[], input: Float32Array[], center: number, limit: number, stride: number) {
  const length = tail[0].length;
  let channel = 0, power = 0;
  for (let c = 0; c < tail.length; c++) {
    let sum = 0;
    for (let j = 0; j < length; j += stride) sum += tail[c][j] ** 2;
    if (sum > power) { power = sum; channel = c; }
  }
  if (power < 1e-12) return center;
  const previous = tail[channel], next = input[channel];
  let best = -Infinity, lag = center;
  const score = (at: number) => {
    let energy = 0, dot = 0;
    for (let j = 0; j < length; j += stride) {
      const y = next[at + j];
      dot += y * previous[j];
      energy += y * y;
    }
    // Favor the expected time for equal correlations (sustains and silence).
    const value = 2 * dot / (power + energy) - .03 * Math.abs(at - center) / length;
    if (value > best) { best = value; lag = at; }
  };
  score(center);
  const step = Math.max(1, Math.floor(stride / 2));
  for (let at = 0; at <= limit; at += step) score(at);
  const coarse = lag;
  for (let at = Math.max(0, coarse - step); at <= Math.min(limit, coarse + step); at++) score(at);
  return lag;
}

// Generate short reusable lookahead blocks off the real-time audio thread.
// The worklet receives ordinary PCM. 1× takes the original direct path.
export class RateWindow {
  readonly length: number;
  private readonly hop: number;
  private readonly mix: Float32Array;
  private readonly tail: Float32Array[];
  private readonly scratch: Float32Array[];
  private readonly kernels?: Float64Array[];
  private pending = 0;
  private hasTail = false;

  constructor(private source: PlaybackSource, private start: number, private speed: Speed, keepPitch: boolean,
    private cursor = 0) {
    this.length = Math.ceil((source.length - start) / speed);
    this.hop = Math.round(source.sampleRate * .02);
    this.mix = Float32Array.from({ length: this.hop }, (_, i) => .5 - .5 * Math.cos(Math.PI * i / this.hop));
    this.tail = source.planes.map(() => new Float32Array(this.hop));
    this.scratch = source.planes.map(() => new Float32Array(Math.max(4 * this.hop, 3 * this.hop + taps)));
    if (!keepPitch) this.kernels = phases(speed);
  }

  next(recycled?: Float32Array[]) {
    if (recycled) this.pending--;
    if (this.pending >= 8 || this.cursor >= this.length) return;
    const start = this.cursor;
    const frames = Math.min(this.hop * 6, this.length - start);
    const channels = this.source.planes.map((_, c) => sampleBuffer(frames, recycled?.[c]));
    for (let i = 0; i < frames; i += this.hop) {
      const count = Math.min(this.hop, frames - i);
      if (this.kernels) this.resample(channels, i, count);
      else this.stretch(channels, i, count);
      this.cursor += count;
    }
    this.pending++;
    return { start, channels };
  }

  private resample(out: Float32Array[], offset: number, count: number) {
    const first = this.start + this.cursor * this.speed;
    const from = Math.floor(first) - radius;
    const size = Math.ceil(count * this.speed) + taps;
    for (let c = 0; c < out.length; c++) {
      const input = this.scratch[c];
      // Never read audio from an unselected gap. PlaybackLoop handles wraps.
      const pad = Math.max(0, -from);
      input.fill(0, 0, pad);
      this.source.read(c, from + pad, size - pad, input.subarray(pad));
      for (let j = 0; j < count; j++) {
        const at = first + j * this.speed;
        const k = this.kernels[(at * 4) % 4];
        const index = Math.floor(at) - from - radius;
        let value = 0;
        for (let n = 0; n < taps; n++) value += k[n] * input[index + n];
        out[c][offset + j] = value;
      }
    }
  }

  private stretch(out: Float32Array[], offset: number, count: number) {
    const hop = this.hop, search = Math.floor(hop / 2);
    const at = sourceSample(this.cursor, this.start, this.speed, this.source.length);
    const center = Math.min(at, Math.max(this.start, this.source.length - count));
    const first = Math.max(this.start, center - search);
    const limit = Math.max(0, Math.min(center + search, this.source.length - count) - first);
    const input = this.scratch.map((samples, c) => this.source.read(c, first, limit + 2 * hop, samples));
    // A replacement recording can start well into the output timeline.
    // Its first grain has no predecessor to overlap with.
    const lag = this.hasTail ? bestLag(this.tail, input, center - first, limit,
      Math.max(1, Math.round(this.source.sampleRate / 8000))) : center - first;
    for (let c = 0; c < out.length; c++) {
      for (let j = 0; j < count; j++) {
        const mix = this.hasTail ? this.mix[j] : 1;
        out[c][offset + j] = (1 - mix) * this.tail[c][j] + mix * input[c][lag + j];
      }
      this.tail[c].set(input[c].subarray(lag + hop, lag + 2 * hop));
    }
    this.hasTail = true;
  }
}
