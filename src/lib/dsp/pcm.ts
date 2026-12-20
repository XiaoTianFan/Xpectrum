import type { SourcePeaks } from './surround';

// History shares unmodified PCM pages. No page is transferred to another thread:
// jobs and the worklet receive owned copies so undo never points to detached data.
export const PAGE_SIZE = 16384;

export interface AudioPatch {
  start: number;
  // Owned by the result. A null channel is unchanged.
  samples: (Float32Array | null)[];
}

export class PcmAudio {
  readonly numberOfChannels: number;
  readonly duration: number;

  private constructor(
    readonly sampleRate: number,
    readonly length: number,
    readonly planes: readonly (readonly Float32Array[])[],
    private readonly contiguous?: readonly Float32Array[],
    readonly sourcePeaks?: SourcePeaks,
    private readonly generate?: (channel: number, start: number, length: number, out: Float32Array, offset: number) => void,
  ) {
    this.numberOfChannels = planes.length;
    this.duration = length / sampleRate;
  }

  get streaming() { return !!this.generate; }

  // A preview can be arbitrarily long. Produce only the pages the transport
  // asks for, caching all channels together for seeks, loops and rate changes.
  static stream(rate: number, channels: number, length: number, block: number,
    render: (offset: number, count: number) => Float32Array[],
    mode: 'independent' | 'continuous' = 'independent', capacity = 48) {
    const cache = new Map<number, Float32Array[]>();
    let next = 0;
    return new PcmAudio(rate, length, Array.from({ length: channels }, () => []), undefined, undefined,
      (channel, start, count, dst, offset) => {
        while (count > 0) {
          const base = start - start % block;
          let frames = cache.get(base);
          if (!frames) {
            // A stateful transform starts a new phase history after a seek.
            // Never splice an old future page into that new sequence.
            if (mode === 'continuous' && base !== next) cache.clear();
            frames = render(base, Math.min(block, length - base));
            next = base + block;
            if (cache.size >= capacity) cache.delete(cache.keys().next().value);
            cache.set(base, frames);
          }
          const skip = start - base, n = Math.min(count, block - skip);
          dst.set(frames[channel].subarray(skip,skip+n), offset);
          offset += n;
          start += n;
          count -= n;
        }
      });
  }

  static from(buffer: AudioBuffer) {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
    return PcmAudio.fromChannels(channels, buffer.sampleRate);
  }

  static fromChannels(channels: Float32Array[], sampleRate: number, sourcePeaks?: SourcePeaks) {
    const length = channels[0].length;
    const planes = channels.map(samples => Array.from({ length: Math.ceil(length / PAGE_SIZE) },
      (_, i) => samples.subarray(i * PAGE_SIZE, (i + 1) * PAGE_SIZE)));
    return new PcmAudio(sampleRate, length, planes, channels, sourcePeaks);
  }

  static fromPages(planes: Float32Array[][], sampleRate: number, length: number, sourcePeaks?: SourcePeaks) {
    return new PcmAudio(sampleRate, length, planes, undefined, sourcePeaks);
  }

  // The final FFT window of a short file is zero padded.
  read(channel: number, start = 0, length = this.length - start, scratch?: Float32Array) {
    if (this.contiguous && !scratch && start + length <= this.length) {
      return this.contiguous[channel].slice(start, start + length);
    }
    const output = sampleBuffer(length, scratch);
    this.copyTo(output, 0, channel, start, length);
    if (start + length > this.length) output.fill(0, Math.max(0, this.length - start));
    return output;
  }

  // Read a section into an existing destination, including across page boundaries.
  copyTo(output: Float32Array, offset: number, channel: number, start: number, length: number) {
    const end = Math.min(this.length, start + length);
    if (this.generate) return this.generate(channel,start,end-start,output,offset);
    for (let index = start; index < end;) {
      const page = this.planes[channel][Math.floor(index / PAGE_SIZE)];
      const inPage = index % PAGE_SIZE;
      const count = Math.min(end - index, page.length - inPage);
      output.set(page.subarray(inPage, inPage + count), offset + index - start);
      index += count;
    }
  }

  withPatches(patches: AudioPatch[]) {
    const planes = this.planes.map(plane => plane.slice());
    for (const patch of patches) {
      patch.samples.forEach((samples, c) => {
        if (!samples) return;
        const end = Math.min(this.length, patch.start + samples.length);
        for (let index = patch.start; index < end;) {
          const pageIndex = Math.floor(index / PAGE_SIZE);
          const offset = index % PAGE_SIZE;
          let page = planes[c][pageIndex];
          const count = Math.min(end - index, page.length - offset);
          const chunk = samples.subarray(index - patch.start, index - patch.start + count);
          if (count === page.length) {
            // Jobs own disjoint sample ranges. A complete page can adopt its
            // transferred backing store without another allocation and copy.
            planes[c][pageIndex] = chunk;
          } else {
            if (page === this.planes[c][pageIndex]) page = planes[c][pageIndex] = page.slice();
            page.set(chunk, offset);
          }
          index += count;
        }
      });
    }
    return new PcmAudio(this.sampleRate, this.length, planes, undefined, this.sourcePeaks);
  }
}

export function sampleBuffer(length: number, scratch?: Float32Array) {
  return scratch && scratch.buffer.byteLength - scratch.byteOffset >= length * Float32Array.BYTES_PER_ELEMENT
    ? new Float32Array(scratch.buffer, scratch.byteOffset, length) : new Float32Array(length);
}

// Only copy changed pages when starting after an edit or undo. A full reload is
// cheaper when changing documents or replacing more than half of the pages.
export function playbackUpdate(previous: PcmAudio | null, next: PcmAudio) {
  if (previous && previous.length === next.length && previous.numberOfChannels === next.numberOfChannels) {
    const pages: { channel: number; index: number }[] = [];
    next.planes.forEach((plane, channel) => {
      plane.forEach((page, index) => {
        if (previous.planes[channel][index] !== page) pages.push({ channel, index });
      });
    });
    if (pages.length * 2 < next.planes.length * next.planes[0].length) {
      const patches = pages.map(({ channel, index }) => ({
        channel, offset: index * PAGE_SIZE, samples: next.planes[channel][index].slice(),
      }));
      return {
        message: { type: 'patch' as const, patches },
        transfer: patches.map(patch => patch.samples.buffer),
      };
    }
  }
  const channels = next.planes.map((_, c) => next.read(c));
  return {
    message: { type: 'load' as const, channels, length: next.length },
    transfer: channels.map(channel => channel.buffer),
  };
}
