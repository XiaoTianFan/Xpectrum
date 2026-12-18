import { PAGE_SIZE, PcmAudio } from './pcm';
import { PlaybackLoop, type PlaybackSource } from './playbackLoop';

// Keep one sample peak per 256 frames per input, not a second surround
// recording in memory. Page the index so streaming decoders need no duration.
const stride = 256;
const pageSize = 4096;

export class SourcePeaks {
  private pages: Float32Array[][] = [];
  offset = 0;

  constructor(readonly channels: number) {
    this.pages = Array.from({ length: channels }, () => []);
  }

  capture(channel: number, samples: Float32Array, start: number) {
    const pages = this.pages[channel];
    for (let i = 0; i < samples.length;) {
      const index = Math.floor((start + i) / stride);
      const page = pages[Math.floor(index / pageSize)] ??= new Float32Array(pageSize);
      const bin = index % pageSize;
      const until = Math.min(samples.length, (index + 1) * stride - start);
      let peak = page[bin];
      for (; i < until; i++) if (Number.isFinite(samples[i])) peak = Math.max(peak, Math.abs(samples[i]));
      page[bin] = peak;
    }
  }

  // Keep disjoint loop ranges separate and visit at most one full pass.
  read(source: PlaybackSource, start: number, end: number, out: Float32Array) {
    out.fill(0);
    if (!(source instanceof PlaybackLoop)) return this.range(start, end, out);
    end = Math.min(end, start + source.period);
    for (let i = start; i < end;) {
      const phase = i % source.period;
      const span = source.ranges.find(r => phase < r.offset + r.end - r.start);
      const from = span.start + phase - span.offset;
      const count = Math.min(end - i, span.end - from);
      this.range(from, from + count, out);
      i += count;
    }
  }

  private range(start: number, end: number, out: Float32Array) {
    const last = Math.ceil((this.offset + end) / stride);
    for (let i = Math.floor((this.offset + start) / stride); i < last; i++) {
      for (let c = 0; c < this.channels; c++) {
        const peak = this.pages[c][Math.floor(i / pageSize)]?.[i % pageSize] ?? 0;
        out[c] = Math.max(out[c], peak);
      }
    }
  }
}

// Fold additional channels in standard order into the existing L/R pair.
// Centre and surround contributions are at −3 dB, with no LFE in stereo.
export function foldChannel(channels: number, c: number, input: Float32Array, left: Float32Array, right: Float32Array) {
  if (c === 3 && channels >= 6) return;
  const center = channels !== 4 && (c === 2 || (channels === 7 && c === 4));
  const side = (c - (channels === 5 || channels === 7 ? 1 : 0)) % 2;
  for (let i = 0; i < input.length; i++) {
    const v = Number.isFinite(input[i]) ? input[i] * Math.SQRT1_2 : 0;
    if (center || !side) left[i] += v;
    if (center || side) right[i] += v;
  }
}

export function mixDecoded(channels: Float32Array[], rate: number) {
  if (channels.length <= 2) return PcmAudio.fromChannels(channels, rate);
  const length = channels[0].length;
  const peaks = new SourcePeaks(channels.length);
  const planes: Float32Array[][] = [[], []];
  for (let start = 0; start < length; start += PAGE_SIZE) {
    for (let c = 0; c < channels.length; c++) {
      const input = channels[c].subarray(start, start + PAGE_SIZE);
      peaks.capture(c, input, start);
      if (c < 2) planes[c].push(input.slice());
      else foldChannel(channels.length, c, input, planes[0].at(-1), planes[1].at(-1));
    }
  }
  return PcmAudio.fromPages(planes, rate, length, peaks);
}
