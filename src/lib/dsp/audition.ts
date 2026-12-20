import type { AppState, SelectionArea } from '../../store';
import { isolate } from './isolate';
import { loadKernel, type Kernel } from './kernel';
import { PAGE_SIZE, type PcmAudio } from './pcm';

export type Audition = 'solo' | 'invert';
// Playback Invert is relative to the current edit target. The reader
// and export scopes are always relative to the original drawn outlines.
export function monitorMode({ audition, selectionInverted }: Pick<AppState, 'audition' | 'selectionInverted'>) {
  if (!selectionInverted || !audition) return audition;
  return audition === 'solo' ? 'invert' : 'solo';
}

// Focused search results are temporary audition targets only. Keep the
// editor selection and any shared A/B loop intact until Add matches.
export function playbackRegions(state: AppState) {
  if (state.findingSimilar && state.candidatePreview?.focused) return state.candidatePreview.focused;
  return state.loopOverride ?? state.selections;
}

// With the monitor off, Loop still follows the selected time. A spectral
// cut keeps the same A/B boundaries. A time-only complement skips the cut.
export function timelineMode(state: AppState) {
  if (state.findingSimilar && state.candidatePreview?.focused) return state.audition;
  if (!state.audition && state.isLooping && !state.loopOverride && state.selectionInverted &&
    state.selections.every(s => s.type === 'time')) return 'invert';
  return monitorMode(state);
}

export type SampleSpan = { start: number; end: number };

// A single scratch workspace is safe because each projection is synchronous.
// The export and playback readers both use this same projection.
let workspace: Promise<Kernel> | undefined;

// The worklet receives ordinary PCM. Cache only a few seconds of projected
// audio so short loops, speed changes and meter reads reuse the same samples.
export class RegionReader {
  private kernel?: Kernel;
  private pages = new Map<number, Float32Array[]>();

  constructor(private audio: PcmAudio, private selections: SelectionArea[], private spans: SampleSpan[],
    private mode: Audition, private gainHardness?: number) {}

  async prepare() {
    this.kernel = await (workspace ??= loadKernel());
  }

  private page(start: number) {
    let data = this.pages.get(start);
    if (!data) {
      const frames = Math.min(PAGE_SIZE, this.audio.length - start);
      data = isolate(this.audio, start, frames, this.selections, this.kernel, this.gainHardness);
      // At most 2 MiB for stereo, independent of the length of the file.
      if (this.pages.size >= 16) this.pages.delete(this.pages.keys().next().value);
      this.pages.set(start, data);
    }
    return data;
  }

  copyTo(output: Float32Array, offset: number, channel: number, start: number, count: number) {
    const invert = this.mode === 'invert';
    if (invert) this.audio.copyTo(output, offset, channel, start, count);
    // Outside the exact export intervals, preserve the original (including
    // any unselected samples within a single FFT window of a boundary).
    const copy = (from: number, to: number) => {
      while (from < to) {
        const base = from - from % PAGE_SIZE;
        const data = this.page(base)[channel];
        const n = Math.min(to - from, data.length - (from - base));
        const dest = offset + from - start;
        if (invert) {
          for (let j = 0; j < n; j++) output[dest + j] -= data[from - base + j];
        } else output.set(data.subarray(from - base, from - base + n), dest);
        from += n;
      }
    };
    if (!invert || this.gainHardness !== undefined) return copy(start, start + count);
    for (const span of this.spans) {
      if (span.start >= start + count) break;
      if (span.end > start) copy(Math.max(start, span.start), Math.min(start + count, span.end));
    }
  }
}
