import { PAGE_SIZE, PcmAudio } from '../dsp/pcm';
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
  beats: number;
  replace: boolean;
  crossfade: number;
};
export type PendingTake = {
  name: string;
  audio: PcmAudio;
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
  private placement: number;
  constructor(
    private options: RecordOptions,
    private info: RouteInfo,
    prefs: DeviceConfig,
  ) {
    const { rate } = info;
    const maps = options.targets.map((t) => inputChannels(t.map, info.inputs ?? 2));
    const inputs = [...new Set(maps.flat())];
    this.routes = maps.map((map) => map.map((i) => inputs.indexOf(i)));
    this.planes = inputs.map(() => []);
    const lead = Math.round((rate * options.bars * options.beats * 60) / options.bpm);
    // A first take with no backing or click has no device playback to
    // align against. Preserve its first samples even in an empty Console.
    const shift = correction(prefs, info, options.timed);
    // A negative correction can precede the first available input frame.
    // Keep that frame in place instead of pretending to have captured pre-roll.
    const unavailable = Math.max(0, -(shift + lead));
    const origin = Math.round(options.origin * rate);
    const limit = Math.round((options.origin + options.length) * rate) - origin;
    if (options.length && !limit) throw new Error('The punch range is too short at this sample rate.');
    if (limit && limit <= unavailable) throw new Error('The timing offset exceeds the recording range.');
    this.placement = (origin + unavailable) / rate;
    this.take = {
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

  page() {
    return this.planes.map(() => new Float32Array(PAGE_SIZE));
  }
  write(page: Planes, length: number) {
    this.planes.forEach((p, i) => p.push(page[i].subarray(0, length)));
    this.frames += length;
  }
  result(): PendingTake[] {
    if (!this.frames) return [];
    return this.options.targets.map(({ lane, name }, i) => ({
      lane,
      name,
      time: this.placement,
      replace: this.options.replace,
      crossfade: this.options.crossfade,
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
  for (const [i, take] of takes.entries()) {
    const audio = await analyze(take.audio, take.name + '.wav', signal, (f) => progress((i + f) / takes.length));
    imports.push({
      audio,
      placement: { lane: take.lane, time: take.time, replace: take.replace, crossfade: take.crossfade },
    });
  }
  return imports;
}
