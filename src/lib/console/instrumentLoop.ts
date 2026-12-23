import type { Sampler } from './samplerEngine';
import type { Synth } from './synth';

type Voice = Sampler | Synth;
export type PreparedPart = { at: number; data: Float64Array };
export type PreparedParts = Map<string, PreparedPart>;

// Worklet-only, before the strip. Cache complete dry cycles only. Faders,
// sends, insert tails, metering and channel automation run on every pass.
// A double per channel keeps the mixer's summation and headroom intact.
export const cycleSize = (n: number) => Math.ceil(n / 8192) * 8192;
export const maxCycleFrames = 2 * 1024 * 1024; // 32 MiB shared across the graph
const ramp = 64;
// One checkpoint per 512 frames for the sampler display. At most
// 512 KiB across all loops and no extra work for synthesizers.
const stride = 512;

export class InstrumentLoop {
  private data?: Float64Array;
  private part?: PreparedPart;
  prepare(part: PreparedPart) {
    this.seek();
    this.valid = false;
    this.data = this.cursor = undefined;
    this.start = this.end = 0;
    this.part = part;
  }
  get prepared() {
    return this.part?.data.length / 2 || 0;
  }
  private cursor?: Int32Array;
  positions(out: Int32Array, voice: Sampler) {
    if (this.playing && this.cursor) {
      const i = Math.floor((this.next - 1 - this.start) / stride) * 32;
      for (let j = 0; j < 32; j++) out[j] = this.cursor[i + j];
    } else voice.positions(out);
  }
  private start = 0;
  private end = 0;
  private next = -1;
  private valid = false;
  private filling = false;
  private playing = false;
  private lastL = 0;
  private lastR = 0;
  private join = 0;
  private diffL = 0;
  private diffR = 0;
  reserve(voice: Voice, start: number, end: number) {
    if (this.start === start && this.end === end) return;
    this.interrupt(voice);
    this.start = start;
    this.end = end;
    const len = cycleSize(end - start) * 2;
    if (!len) {
      this.data = undefined;
      this.cursor = undefined;
    } else if (this.data?.length !== len) {
      try {
        this.data = new Float64Array(len);
        if ('positions' in voice) this.cursor = new Int32Array((len / 2 / stride) * 32);
      } catch {
        this.data = undefined;
      }
    }
  }
  seek() {
    this.part = undefined;
    this.next = -1;
    this.playing = this.filling = false;
    this.join = 0;
  }
  // If an edit or live gesture breaks a repeat, resume the engine at
  // the actual playhead. Declick the same bounded seek used by transport.
  interrupt(voice: Voice) {
    this.part = undefined;
    if (this.playing) {
      voice.seek();
      if (this.next !== this.end) this.join = ramp;
    }
    this.valid = this.filling = this.playing = false;
  }
  render(voice: Voice, l: Float64Array, r: Float64Array, t: number, n: number, clean: boolean) {
    // Only complete parts with all release tails are admitted. A
    // transport seek, note edit, live key or synth change invalidates
    // this path. Buses, sends, automation and effects still run live.
    const part = this.part;
    if (part) {
      if (!clean || (this.next !== t && t > part.at) || voice.hasLiveNotes()) this.interrupt(voice);
      else {
        this.next = t + n;
        const j = t - part.at,
          size = part.data.length / 2;
        const lo = Math.max(0, -j),
          hi = Math.min(n, size - j);
        if (hi <= lo) {
          this.playing = false;
          return false;
        }
        this.playing = true;
        let sounding = false;
        for (let i = lo; i < hi; i++) {
          l[i] = part.data[j + i];
          r[i] = part.data[size + j + i];
          sounding ||= l[i] !== 0 || r[i] !== 0;
        }
        this.lastL = l[n - 1];
        this.lastR = r[n - 1];
        return sounding;
      }
    }
    const data = this.data;
    const inRange = data && clean && t >= this.start && t + n <= this.end;
    if (
      inRange &&
      t === this.start &&
      (this.next === this.end || this.next === -1) &&
      !this.join &&
      !voice.hasLiveNotes()
    ) {
      this.playing = this.valid;
      this.filling = !this.valid;
    } else if (!inRange || this.next !== t) {
      if (this.playing) this.interrupt(voice);
      this.filling = false;
    }
    this.next = t + n;
    const j = t - this.start,
      k = j + this.end - this.start;
    if (this.playing) {
      let sounding = false;
      for (let i = 0; i < n; i++) {
        l[i] = data[j + i];
        r[i] = data[k + i];
        sounding ||= l[i] !== 0 || r[i] !== 0;
      }
      this.lastL = l[n - 1];
      this.lastR = r[n - 1];
      return sounding;
    }
    let sounding = voice.render(l, r, t, n);
    if (this.join) {
      if (this.join === ramp) {
        this.diffL = this.lastL - l[0];
        this.diffR = this.lastR - r[0];
      }
      for (let i = 0; i < n && this.join; i++) {
        const g = this.join-- / ramp;
        l[i] += g * this.diffL;
        r[i] += g * this.diffR;
      }
      sounding = true;
    }
    if (this.filling) {
      for (let i = 0; i < n; i++) {
        data[j + i] = l[i];
        data[k + i] = r[i];
      }
      if (this.cursor && 'positions' in voice) {
        // A single callback may straddle a checkpoint.
        for (let i = Math.ceil(j / stride); i * stride < j + n; i++) voice.positions(this.cursor, i * 32);
      }
      this.valid = this.next === this.end;
    }
    return sounding;
  }
}
