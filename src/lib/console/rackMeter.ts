import type { Rack } from './inserts';
import type { InsertId, ResolvedInsert } from './rack';

// Only one detailed insert window can be open. Read the signal at that
// exact point in the chain, independently of the Console/Meters output tap.
export type RackTarget = { track: string; insert: InsertId };
export type RackReading = RackTarget & {
  rate: number;
  frames: number;
  peakIn: number;
  peakOut: number;
  reduction: number; // actual linked detector attenuation in dB, before makeup
  cursor: number;
  input?: Float32Array;
  output?: Float32Array;
  controls?: ResolvedInsert;
};
export const fftSize = 2048;
const ringMask = fftSize - 1;
type Samples = Float64Array;

// The EQ and resonator overlay both spectra. Reuse two stereo rings. The normal clock
// structured-clones their last window, never the complete recording.
export class RackProbe {
  private input?: Float32Array;
  private output?: Float32Array;
  private index = 0;
  private frames = 0;
  private before = 0;
  private after = 0;
  private reduction = 0;
  private wasActive = false;
  private controls?: ResolvedInsert;
  constructor(
    readonly target: RackTarget,
    private rate: number,
  ) {
    if (target.insert === 'eq' || target.insert === 'resonator') {
      this.input = new Float32Array(fftSize * 2);
      this.output = new Float32Array(fftSize * 2);
    }
  }

  capture(
    left: Samples,
    right: Samples,
    start: number,
    end: number,
    post: boolean,
    reduction = 0,
    controls?: ResolvedInsert,
  ) {
    const ring = post ? this.output : this.input;
    let peak = post ? this.after : this.before,
      index = this.index;
    for (let i = start; i < end; i++) {
      const l = left[i],
        r = right[i];
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      if (ring) {
        ring[index] = l;
        ring[index + fftSize] = r;
        index = (index + 1) & ringMask;
      }
    }
    if (post) {
      this.controls = controls;
      this.reduction = Math.max(this.reduction, reduction);
      this.after = peak;
      this.frames += end - start;
      this.index = index;
    } else this.before = peak;
  }

  read(): RackReading | undefined {
    if (!this.frames && !this.wasActive) return;
    this.wasActive = !!this.frames;
    if (!this.wasActive) {
      this.input?.fill(0);
      this.output?.fill(0);
    }
    const sample: RackReading = {
      ...this.target,
      rate: this.rate,
      frames: this.frames,
      peakIn: this.before,
      peakOut: this.after,
      reduction: this.reduction,
      cursor: this.index,
      input: this.input,
      output: this.output,
      controls: this.controls,
    };
    this.frames = this.before = this.after = this.reduction = 0;
    return sample;
  }
}

export class RackScope {
  private target?: RackTarget;
  private rack?: Rack;
  watch(target?: RackTarget) {
    if (this.rack) this.rack.probe = undefined;
    this.rack = undefined;
    this.target = target;
  }
  attach(nodes: Map<string, { rack: Rack }>) {
    const next = this.target ? nodes.get(this.target.track)?.rack : undefined;
    if (next === this.rack) return;
    if (this.rack) this.rack.probe = undefined;
    if (next) next.probe = new RackProbe(this.target, next.rate);
    this.rack = next;
  }
  read() {
    return this.rack?.probe?.read();
  }
}

let owner: { target: RackTarget; draw: (data: RackReading) => void } | undefined;
const subscribers = new Set<(target?: RackTarget) => void>();
export function subscribeRack(request: (target?: RackTarget) => void) {
  subscribers.add(request);
  request(owner?.target);
  return () => {
    subscribers.delete(request);
  };
}
export function displayRack(reading: RackReading) {
  if (reading && owner?.target.track === reading.track && owner.target.insert === reading.insert) owner.draw(reading);
}
export function observeRack(target: RackTarget, draw: (data: RackReading) => void) {
  const listener = (owner = { target, draw });
  for (const request of subscribers) request(target);
  return () => {
    if (owner !== listener) return;
    owner = undefined;
    for (const request of subscribers) request();
  };
}
