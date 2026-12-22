import { PAGE_SIZE, sharedPCM, type PcmAudio } from '../dsp/pcm';
import { yieldToBrowser } from '../dsp/yield';
import type { Library } from './model';
import { neededMedia, type Plan } from './graph';
import { needsPreroll, type Bank, type Planes } from './render';
import { SLAB, makeFilter, type Source } from './source';

// Slabs originating in Editor history are immutable and may only be
// shared. In non-isolated contexts transfer exclusively new copies.
export function transferBank(bank: Bank) {
  const buffers: ArrayBuffer[] = [];
  if (!sharedPCM) {
    for (const source of bank.values()) {
      if (Array.isArray(source)) continue;
      for (const block of source.blocks)
        if (block) for (const plane of block) buffers.push(plane.buffer as ArrayBuffer);
    }
  }
  return buffers;
}

// One source slab spans eight pages. After local edits some pages can be
// replaced independently, so check all of them before borrowing a view.
function readSlab(audio: PcmAudio, start: number, c: number) {
  const count = Math.min(SLAB, audio.length - start);
  if (!sharedPCM) return audio.read(c, start, count);
  const view = audio.sharedView(c, start, count);
  if (view) return view;
  const out = new Float32Array(new SharedArrayBuffer(count * 4));
  audio.copyTo(out, 0, c, start, count);
  return out;
}

const memoryGiB = (globalThis.navigator as Navigator & { deviceMemory?: number })?.deviceMemory ?? 4;
const maxCache = Math.min(160, Math.max(32, 20 * memoryGiB)) * 1024 ** 2;
const cache = new Map<PcmAudio, { blocks: Planes[]; bytes: number }>();
let bytes = 0;
function forget(audio: PcmAudio) {
  bytes -= cache.get(audio).bytes;
  cache.delete(audio);
}
export function releaseClosed(library: Library) {
  if (!cache.size) return;
  const open = new Set(Array.from(library.values(), (m) => m.buffer));
  for (const audio of cache.keys()) if (!open.has(audio)) forget(audio);
}

function slab(audio: PcmAudio, index: number, stage = false) {
  const cached = cache.get(audio);
  const copy = cached?.blocks[index];
  if (copy) {
    // Private copies transfer ownership exactly once. A second consumer
    // (for example a simultaneous print) needs its own writable copy.
    if (!sharedPCM && !stage) {
      delete cached.blocks[index];
      for (const plane of copy) {
        bytes -= plane.byteLength;
        cached.bytes -= plane.byteLength;
      }
      if (!cached.bytes) forget(audio);
    }
    return copy;
  }
  const block = audio.planes.map((_, c) => readSlab(audio, index * SLAB, c));
  if (sharedPCM || stage) {
    const entry = cached ?? { blocks: [], bytes: 0 };
    entry.blocks[index] = block;
    // Count only additional copies made for private/modified pages.
    for (let i = 0; i < block.length; i++)
      if (audio.planes[i][(index * SLAB) / PAGE_SIZE]?.buffer !== block[i].buffer) {
        bytes += block[i].byteLength;
        entry.bytes += block[i].byteLength;
      }
    cache.delete(audio);
    cache.set(audio, entry);
    while (bytes > maxCache) forget(cache.keys().next().value);
  }
  return block;
}

// Entering Console is an opportunity to prepare the transferable copies
// needed for non-isolated browsers, compressed imports and edited pages.
// Work in short idle slices. Never open a device or evict an existing
// cached source speculatively. Play takes over at the next slab boundary.
export function stageMedia(plan: Plan, library: Library, busy: () => boolean) {
  let stopped = false;
  async function run() {
    let until = performance.now() + 3;
    for (const id of neededMedia(plan)) {
      if (id < 0) continue; // A rendered time map has its own bounded cache.
      const audio = library.get(id).buffer;
      if (audio.streaming) continue;
      for (let i = 0; i * SLAB < audio.length; i++) {
        if (stopped || busy() || bytes + SLAB * audio.numberOfChannels * 4 > maxCache) return;
        slab(audio, i, true);
        if (performance.now() >= until) {
          await yieldToBrowser();
          until = performance.now() + 3;
        }
      }
    }
  }
  const start = () => {
    if (!stopped) void run().catch(() => {}); // Normal preparation can retry on demand.
  };
  const idle = typeof requestIdleCallback === 'function';
  const handle = idle ? requestIdleCallback(start) : window.setTimeout(start, 32);
  const clear = () => {
    stopped = true;
    if (!sharedPCM) {
      cache.clear();
      bytes = 0;
    }
  };
  const timer = window.setTimeout(clear, 30000);
  return () => {
    clear();
    window.clearTimeout(timer);
    if (idle) cancelIdleCallback(handle);
    else window.clearTimeout(handle);
  };
}

export type Window = { first: number; end: number };

// Keep absolute voice bounds for clip fades and resampling. Stateful
// inserts must see their entire input history before the print begins.
export function printWindow(plan: Plan, range: Window) {
  const first = needsPreroll(plan) ? 0 : range.first;
  const end = range.end;
  return {
    ...plan,
    channels: plan.channels.map((c) => ({
      ...c,
      voices: c.voices.filter((v) => v.last > first && v.first < end),
    })),
  };
}

function printSlabs(plan: Plan, bank: Bank, range: Window) {
  const first = needsPreroll(plan) ? 0 : range.first;
  const indices = new Map<number, Set<number>>();
  for (const ch of plan.channels)
    for (const v of ch.voices) {
      const source = bank.get(v.source) as Source;
      const f = source.filter;
      const ratio = f ? f.step / f.period : 1;
      const pad = f ? f.taps / 2 : 0;
      const a = Math.max(0, Math.floor((Math.max(v.first, first) + v.delta) * ratio) - pad);
      const b = Math.min(source.length, Math.ceil((Math.min(v.last, range.end) + v.delta) * ratio) + pad);
      const set = indices.get(v.source) ?? new Set<number>();
      for (let index = Math.floor(a / SLAB); index * SLAB < b; index++) set.add(index);
      indices.set(v.source, set);
    }
  return indices;
}

export async function buildBank(
  plan: Plan,
  library: Library,
  signal: AbortSignal,
  step: (p: number) => void,
  simd: () => Promise<Uint8Array | undefined>,
  loaded?: Bank,
  range?: Window,
) {
  signal.throwIfAborted();
  const bank: Bank = new Map();
  const filters = new Map<number, ReturnType<typeof makeFilter>>();
  let deadline = performance.now() + 6;
  for (const id of neededMedia(plan)) {
    if (loaded?.has(id)) continue;
    const { length, sampleRate } = library.get(id).buffer;
    if (sampleRate !== plan.rate && !filters.has(sampleRate)) {
      const bytes = await simd();
      signal.throwIfAborted();
      filters.set(sampleRate, makeFilter(sampleRate, plan.rate, bytes));
    }
    bank.set(id, { length, filter: filters.get(sampleRate), blocks: [] });
  }
  const required = range && printSlabs(plan, bank, range);
  let done = 0;
  for (const [id, source] of bank) {
    const audio = library.get(id).buffer;
    const { blocks } = source as Source;
    const indices = required?.get(id);
    const count = Math.ceil(audio.length / SLAB);
    const fill = indices ?? Array(count).keys();
    let i = 0;
    for (const index of fill) {
      blocks[index] = id < 0 ? audio.planes.map((_, c) => readSlab(audio, index * SLAB, c)) : slab(audio, index);
      i++;
      if (performance.now() >= deadline) {
        step((done + i / (indices?.size ?? count)) / bank.size);
        await yieldToBrowser();
        signal.throwIfAborted();
        deadline = performance.now() + 6;
      }
    }
    done++;
  }
  step(1);
  return bank;
}
