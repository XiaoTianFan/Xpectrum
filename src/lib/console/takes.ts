import { type TempoPoint, afterBeats, pulse } from './tempo';
import { GrowingSpectrum } from '../audioEngine';
import { SLAB } from './source';
import { samples } from './graph';
import { PAGE_SIZE, PcmAudio, sharedPCM } from '../dsp/pcm';
import type { ImportedRecording } from '../recordings';
import type { Planes } from './render';
import type { Take } from './processor';
import { correction, inputChannels, type DeviceConfig, type RouteInfo } from './devices';
import { analyze } from './documents';

type Destination = { lane?: string; name: string; map: string };
export type RecordOptions = {
  targets: Destination[];
  monitorMap: string;
  monitorLevel: number;
  through: boolean;
  backing: boolean;
  timed: boolean;
  origin: number;
  length: number;
  bars: number;
  bpm: number;
  tempo?: TempoPoint[];
  beats: number;
  replace: boolean;
  crossfade: number;
};
export type PendingTake = {
  name: string;
  audio: PcmAudio;
  growing?: GrowingSpectrum;
  lane?: string;
  time: number;
  replace: boolean;
  crossfade: number;
};

export class Recorder {
  readonly take: Take;
  private planes: Planes[];
  readonly routes: number[][];
  private frames = 0;
  private pending: Planes[] = [];
  private slab?: Planes;
  private reserved = 0;
  private stages = new Map<string, GrowingSpectrum>();
  private placement: number;
  constructor(
    private options: RecordOptions,
    private info: RouteInfo,
    prefs: DeviceConfig,
    shared = sharedPCM,
  ) {
    const { rate } = info;
    const maps = options.targets.map((t) => inputChannels(t.map, info.inputs ?? 2));
    const inputs = [...new Set(maps.flat())];
    this.routes = maps.map((map) => map.map((i) => inputs.indexOf(i)));
    this.planes = inputs.map(() => []);
    const lead = samples(
      options.origin - afterBeats(pulse(options), options.origin, -options.bars * options.beats),
      rate,
    );
    // A first take with no backing or click has no device playback to
    // align against. Preserve its first samples even in an empty Console.
    const shift = correction(prefs, info, options.timed);
    // A negative correction can precede the first available input frame.
    // Keep that frame in place instead of pretending to have captured pre-roll.
    const unavailable = Math.max(0, -(shift + lead));
    const origin = samples(options.origin, rate);
    const limit = samples(options.origin + options.length, rate) - origin;
    if (options.length && !limit) throw new Error('The punch range is too short at this sample rate.');
    if (limit && limit <= unavailable) throw new Error('The timing offset exceeds the recording range.');
    this.placement = (origin + unavailable) / rate;
    this.take = {
      committed: shared ? new Uint32Array(new SharedArrayBuffer(4)) : undefined,
      origin,
      lead,
      correction: Math.max(-lead, shift),
      inputs,
      length: limit ? limit - unavailable : 0,
      backing: options.backing,
      through:
        options.through && options.backing
          ? options.targets.map(({ lane }, i) => ({ track: lane, left: maps[i][0], right: maps[i][1] ?? maps[i][0] }))
          : undefined,
    };
  }

  reserve() {
    // Eight seconds at ordinary input counts, with a ceiling on memory
    // for wide interfaces. Only allocate what a short punch needs.
    const capacity = Math.max(
      8,
      Math.min(
        Math.ceil((8 * this.info.rate) / PAGE_SIZE),
        Math.floor((16 * 1024 ** 2) / (this.planes.length * PAGE_SIZE * 4)),
      ),
    );
    const count = this.take.length ? Math.min(capacity, Math.ceil(this.take.length / PAGE_SIZE)) : capacity;
    // Worklet consumes the end of the array first.
    return Array.from({ length: count }, () => this.page()).reverse();
  }
  page() {
    if (this.take.length && this.reserved >= this.take.length) return;
    const offset = this.reserved % SLAB;
    this.reserved += PAGE_SIZE;
    if (!this.take.committed) return this.planes.map(() => new Float32Array(PAGE_SIZE));
    if (!offset) this.slab = this.planes.map(() => new Float32Array(new SharedArrayBuffer(SLAB * 4)));
    const page = this.slab.map((p) => p.subarray(offset, offset + PAGE_SIZE));
    this.pending.push(page);
    return page;
  }

  write(page: Planes | undefined, length: number) {
    // Shared pages arrive as acknowledgments. Reuse the original views
    // so adjacent pages can be borrowed as a contiguous native slab.
    const planes = this.take.committed ? this.pending.shift() : page;
    this.planes.forEach((p, i) => p.push(planes[i].subarray(0, length)));
    this.frames += length;
    if (length !== PAGE_SIZE) return;
    for (const map of this.routes) {
      const key = map.join(',');
      let growing = this.stages.get(key);
      if (!growing) this.stages.set(key, (growing = new GrowingSpectrum()));
      growing.append(
        map.map((c) => this.planes[c]),
        this.info.rate,
        this.frames,
      );
    }
  }
  result(): PendingTake[] {
    // On an interruption the worklet may never deliver its final page.
    // Read only the completely written prefix, published once per quantum.
    if (this.take.committed) {
      const delta = (Atomics.load(this.take.committed, 0) - this.frames) >>> 0;
      let remaining = delta <= this.pending.length * PAGE_SIZE ? delta : 0;
      while (remaining && this.pending.length) {
        const n = Math.min(PAGE_SIZE, remaining);
        this.write(undefined, n);
        remaining -= n;
      }
    }
    if (!this.frames) return [];
    return this.options.targets.map(({ lane, name }, i) => ({
      lane,
      name,
      time: this.placement,
      replace: this.options.replace,
      crossfade: this.options.crossfade,
      growing: this.stages.get(this.routes[i].join(',')),
      audio: PcmAudio.fromPages(
        this.routes[i].map((c) => this.planes[c]),
        this.info.rate,
        this.frames,
      ),
    }));
  }
}

export async function processTakes(takes: PendingTake[], progress: (value: number) => void) {
  const imports: ImportedRecording[] = [];
  const { signal } = new AbortController();
  const prepared = new Map<GrowingSpectrum, Awaited<ReturnType<typeof analyze>>>();
  for (const [i, take] of takes.entries()) {
    // Duplicate arms on the same hardware channels have identical PCM.
    // Share the immutable analysis and keep each Editor history separate.
    const previous = prepared.get(take.growing);
    const sourceFileName = take.name + '.wav';
    const audio = previous
      ? {
          ...previous,
          sourceFileName,
          audioBuffer: take.audio,
          operation: { ...previous.operation, id: crypto.randomUUID() },
        }
      : await analyze(take.audio, sourceFileName, signal, (f) => progress((i + f) / takes.length), take.growing);
    if (take.growing) prepared.set(take.growing, audio);
    imports.push({
      audio,
      placement: { lane: take.lane, time: take.time, replace: take.replace, crossfade: take.crossfade },
    });
  }
  return imports;
}
