import type { SourcePeaks } from './surround';

// History shares unmodified PCM pages. Never transfer a history page to
// another thread. Readers may share immutable storage on isolated hosts.
export const PAGE_SIZE = 16384;
export const SLAB_SIZE = PAGE_SIZE * 8;
export const sharedPCM = typeof SharedArrayBuffer !== 'undefined' && !!globalThis.crossOriginIsolated;

// Adopt a freshly decoded block before it is split into immutable pages.
// This is the one retained copy. Editor jobs still get private writable
// buffers via read(), even when the original backing store is shared.
export function residentBlock(samples: Float32Array) {
  if (!sharedPCM || samples.buffer instanceof SharedArrayBuffer) return samples;
  const block = new Float32Array(new SharedArrayBuffer(samples.byteLength));
  block.set(samples);
  return block;
}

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

  // Borrow only immutable, contiguous samples, never an edit buffer.
  // Patches may have replaced even a single page inside the interval.
  sharedView(channel: number, start: number, length: number) {
    if (typeof SharedArrayBuffer === 'undefined' || this.generate || start < 0 || length <= 0 || start + length > this.length) return;
    const pages = this.planes[channel];
    const index = Math.floor(start / PAGE_SIZE);
    const page = pages[index];
    if (!(page?.buffer instanceof SharedArrayBuffer)) return;
    const end = Math.ceil((start + length) / PAGE_SIZE);
    for (let i = index + 1; i < end; i++) {
      const next = pages[i];
      if (next.buffer !== page.buffer ||
        next.byteOffset !== page.byteOffset + (i - index) * PAGE_SIZE * 4) return;
    }
    return new Float32Array(page.buffer, page.byteOffset + start % PAGE_SIZE * 4, length);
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

// A recorded take, printed bus or WAV can be played directly from the
// Editor's immutable pages. Coalesce contiguous views so the structured
// clone contains one descriptor per slab, independent of the PCM size.
// Small edits can replace a few private pages. Bound both the transfer
// and the descriptor count, then use the existing streaming path.
type PlaybackPages = { pages: Float32Array[][]; pageSize: number; mixed: boolean };
const layouts = new WeakMap<PcmAudio, PlaybackPages | null>();
function pageLayout(audio: PcmAudio): PlaybackPages | null {
  if (typeof SharedArrayBuffer === 'undefined' || audio.streaming || !audio.length) return null;
  const known = layouts.get(audio);
  if (known !== undefined) return known;
  const remember = (layout: PlaybackPages | null) => {
    layouts.set(audio, layout);
    return layout;
  };
  if (audio.length > 4096 * SLAB_SIZE || !audio.planes.some(channel =>
    channel.some(page => page.buffer instanceof SharedArrayBuffer))) return remember(null);
  const pages: Float32Array[][] = [];
  for (let i = 0; i < audio.length; i += SLAB_SIZE) {
    const group = audio.planes.map((_, c) => audio.sharedView(c, i, Math.min(SLAB_SIZE, audio.length - i)));
    if (group.some(s => !s)) break;
    pages.push(group);
  }
  if (pages.length === Math.ceil(audio.length / SLAB_SIZE))
    return remember({ pages, pageSize: SLAB_SIZE, mixed: false });
  if (audio.planes[0].length > 4096) return remember(null);
  pages.length = 0;
  let bytes = 0;
  for (let i = 0; i < audio.planes[0].length; i++) {
    const group = audio.planes.map(channel => channel[i]);
    for (const page of group) if (page.buffer instanceof ArrayBuffer) bytes += page.byteLength;
    if (bytes > 2 * 1024 ** 2) return remember(null);
    pages.push(group);
  }
  return remember({ pages, pageSize: PAGE_SIZE, mixed: true });
}

export const hasPlaybackPages = (audio: PcmAudio) => !!pageLayout(audio);
export function playbackPages(audio: PcmAudio) {
  const layout = pageLayout(audio);
  if (!layout) return;
  const transfer: ArrayBuffer[] = [];
  const pages = !layout.mixed ? layout.pages : layout.pages.map(group => group.map(page => {
    if (!(page.buffer instanceof ArrayBuffer)) return page;
    const copy = page.slice();
    transfer.push(copy.buffer);
    return copy;
  }));
  return { pages, pageSize: layout.pageSize, transfer };
}

// Only copy changed pages when starting after an edit or undo. A full reload is
// cheaper when changing documents or replacing more than half of the pages.
export function playbackUpdate(previous: PcmAudio | null, next: PcmAudio) {
  const paged = playbackPages(next);
  if (paged) {
    const { pages, pageSize, transfer } = paged;
    return { message: { type: 'load' as const, channels: [], pages, pageSize, length: next.length }, transfer };
  }
  // A mutable patch must never target a read-only resident table.
  if (previous && !hasPlaybackPages(previous) && previous.length === next.length && previous.numberOfChannels === next.numberOfChannels) {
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
