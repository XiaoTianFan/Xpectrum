import type { Kernel } from '../dsp/kernel';
import type { Mark } from './changes';
import { scanPeaks, applyPeaks, declip, peakTrace, type DeClip, type PeakMemo, type PeakPlan } from './peakRepair';

type Block = PeakPlan & { estimates: Float32Array };

function equal(a: ArrayLike<number>, b: ArrayLike<number>) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Include the padded context and every fitted stereo guide in the key.
// Even a peak just outside this block can change the reconstructed audio.
function matches(a: PeakPlan, b: PeakPlan) {
  return a.left === b.left && a.length === b.length && equal(a.starts, b.starts) && equal(a.guides, b.guides);
}

function pack(plan: PeakPlan, proposed: Float32Array, budget: number) {
  const { starts, guides, left, length } = plan;
  let count = 0;
  for (let k = 0; k < starts.length; k += 2) {
    count += Math.max(0, Math.min(starts[k + 1], left + length) - Math.max(starts[k], left));
  }
  // Include room for the map entry and typed array objects.
  const bytes = 512 + 4 * (count + starts.length) + 8 * guides.length;
  if (bytes > budget) return;
  const estimates = new Float32Array(count);
  let j = 0;
  for (let k = 0; k < starts.length; k += 2) {
    const end = Math.min(starts[k + 1], left + length);
    for (let i = Math.max(starts[k], left); i < end; i++) estimates[j++] = proposed[i];
  }
  return { ...plan, starts: Uint32Array.from(starts), guides: Float64Array.from(guides), estimates, bytes };
}

// Cache sparse full-strength estimates on the warm worker. A change to
// strength needs no detection. Changing threshold or maximum width only
// needs new fits where the detection result or stereo guide changed.
export class PeakCache {
  private survey?: PeakMemo['survey'];
  private blocks = new Map<number, Block & { bytes: number }>();
  private entry?: {
    source: number;
    rate: number;
    length: number;
    channels: number;
    threshold: number;
    maxMs: number;
    note: string;
    complete: boolean;
  };

  constructor(private maxPages = 128) {} // 8 MiB across both channels

  clear() {
    this.blocks.clear();
    this.survey = undefined;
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
    const { threshold, maxMs, strength } = options;
    const channels = planes.length,
      length = planes[0].length;
    if (!strength) return { trace: peakTrace(planes, rate), note: '0 peaks restored' };
    const entry = this.entry;
    if (
      !source ||
      entry?.source !== source ||
      entry.rate !== rate ||
      entry.channels !== channels ||
      entry.length !== length
    )
      this.clear();
    else if (entry.complete && entry.threshold === threshold && entry.maxMs === maxMs) {
      const trace = peakTrace(planes, rate);
      for (const block of this.blocks.values()) applyPeaks(planes, trace, strength, block, block.estimates, true, mark);
      progress?.(1);
      return { trace, note: entry.note };
    }
    if (!source || !this.maxPages) return declip(planes, rate, options, progress, mark, kernel);
    const previous = this.blocks;
    this.blocks = new Map();
    this.entry = undefined;
    const key = (plan: PeakPlan) => plan.base * channels + plan.channel;
    let remaining = this.maxPages * 65536,
      complete = true;
    this.survey ??= planes.map((x) => scanPeaks(x, Math.floor(remaining / 16 / channels), kernel));
    for (const s of this.survey) remaining -= s.positions?.byteLength ?? 0;
    const memo: PeakMemo = {
      survey: this.survey,
      lookup: (plan) => {
        const id = key(plan),
          old = previous.get(id);
        previous.delete(id);
        if (!old || old.bytes > remaining || !matches(old, plan)) return;
        this.blocks.set(id, old);
        remaining -= old.bytes;
        return old.estimates;
      },
      store: (plan, x) => {
        const block = pack(plan, x, remaining);
        if (!block) {
          complete = false;
          return;
        }
        this.blocks.set(key(plan), block);
        remaining -= block.bytes;
      },
    };
    const result = declip(planes, rate, options, progress, mark, kernel, memo);
    this.entry = { source, rate, length, channels, threshold, maxMs, note: result.note, complete };
    return result;
  }
}
