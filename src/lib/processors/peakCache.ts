import type { Kernel } from '../dsp/kernel';
import type { Mark } from './changes';
import { declip, peakTrace, type DeClip } from './dynamics';

// A repair estimate does not depend on the restoration strength. Keep
// just the changed source indices and their full-strength estimates on
// the warm worker. Fall back to recomputing for very large repairs.
const pageSize = 8192;
type Page = { channel: number; index: Uint32Array; estimate: Float32Array; count: number };

export class PeakCache {
  private pages: Page[] = [];
  private entry?: { source: number; threshold: number; maxMs: number; note: string };

  constructor(private maxPages = 128) {} // 8 MiB across both channels

  clear() {
    this.pages.length = 0;
    this.entry = undefined;
  }

  process(
    source: number,
    planes: Float32Array[],
    rate: number,
    options: DeClip,
    progress?: (n: number) => void,
    mark?: Mark,
    kernel?: Kernel,
  ) {
    const { entry } = this;
    const { threshold, maxMs, strength } = options;
    if (!strength) return { trace: peakTrace(planes, rate), note: '0 peaks restored' };
    if (source && entry?.source === source && entry.threshold === threshold && entry.maxMs === maxMs) {
      const trace = peakTrace(planes, rate);
      for (const page of this.pages) {
        const x = planes[page.channel],
          values = page.channel === 0 ? trace.values : trace.right;
        for (let j = 0; j < page.count; j++) {
          const index = page.index[j],
            original = x[index];
          x[index] = original + ((page.estimate[j] - original) * strength) / 100;
          mark?.(index);
          const bin = Math.floor(index / trace.step);
          values[bin] = Math.max(values[bin], 20 * Math.log10(x[index] / original));
        }
      }
      progress?.(1);
      return { trace, note: entry.note };
    }
    this.clear();
    let full = false,
      page: Page;
    const save = (channel: number, index: number, estimate: number) => {
      if (full) return;
      if (!page || channel !== page.channel || page.count === pageSize) {
        if (this.pages.length >= this.maxPages) {
          full = true;
          this.clear();
          return;
        }
        page = { channel, index: new Uint32Array(pageSize), estimate: new Float32Array(pageSize), count: 0 };
        this.pages.push(page);
      }
      page.index[page.count] = index;
      page.estimate[page.count++] = estimate;
    };
    const result = declip(planes, rate, options, progress, mark, kernel, source ? save : undefined);
    if (source && !full) this.entry = { source, threshold, maxMs, note: result.note };
    return result;
  }
}
