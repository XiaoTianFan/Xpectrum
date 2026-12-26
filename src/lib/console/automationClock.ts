import type { Punch } from './automationTake';
import type { Plan } from './graph';
import type { Clock } from './processor';

const high = 0x100000000;
const pausedThrough = 5;
// The last word belongs to the transport. A pause already requested in
// the UI silences the next block, even if port delivery is delayed. It
// cannot cancel the serial of a subsequent Play, Resume or Seek.
export function pauseRequested(cursor: Int32Array, serial: number) {
  return serial > 0 && Atomics.load(cursor, pausedThrough) >= serial;
}

// A single writer publishes a coherent transport position at quantum
// boundaries. Keep frame numbers beyond 2^32 (24-hour high-rate projects).
// Never block the audio thread or allocate a message per render quantum.
export function publishCursor(cursor: Int32Array, serial: number, position: number, lap: number) {
  Atomics.add(cursor, 0, 1);
  cursor[1] = serial;
  cursor[2] = position;
  cursor[3] = Math.floor(position / high);
  cursor[4] = lap;
  Atomics.add(cursor, 0, 1);
}

type Bounds = Pick<Plan, 'loop' | 'start' | 'end' | 'frames' | 'rate'>;
export class AutomationClock {
  readonly cursor?: Int32Array;
  private origin = 0;
  private frame = 0;
  private lap = 0;
  private serial = 0;
  constructor(shared: boolean) {
    if (shared) this.cursor = new Int32Array(new SharedArrayBuffer((pausedThrough + 1) * Int32Array.BYTES_PER_ELEMENT));
  }
  hold() {
    if (this.cursor && this.serial) Atomics.store(this.cursor, pausedThrough, this.serial);
  }
  reset(serial: number, frame: number, now: number, rate: number) {
    this.serial = serial;
    this.frame = frame;
    this.lap = 0;
    this.origin = Math.round(now * rate);
  }
  report(data: Clock, now: number, rate: number) {
    if (this.cursor || data.serial !== this.serial) return;
    this.frame = data.position;
    this.lap = data.lap;
    this.origin = data.contextFrame ?? Math.round(now * rate);
  }
  read(plan: Bounds, now: number): Punch {
    const { rate } = plan;
    // Without cross-origin isolation, interpolate between synchronized
    // worklet reports using the audio context. Wall time keeps ticking
    // during a device suspension and is deliberately never used here.
    const a = this.cursor;
    // Before the first block of a new Play or Seek has rendered, the
    // context can be running while the new command is still in flight.
    // Do not guess how far that new pass has played. Retain the last
    // coherent snapshot if caught in the middle of a publication.
    let frame = this.frame + (a ? 0 : Math.max(0, Math.round(now * rate) - this.origin));
    let lap = this.lap;
    if (a)
      for (let i = 0; i < 3; i++) {
        const version = Atomics.load(a, 0);
        if (version & 1 || !version || a[1] !== this.serial) continue;
        const value = (a[2] >>> 0) + a[3] * high;
        const turn = a[4];
        if (version === Atomics.load(a, 0)) {
          this.frame = frame = value;
          this.lap = lap = turn;
          break;
        }
      }
    if (plan.loop && plan.end > plan.start && frame >= plan.end) {
      const size = plan.end - plan.start;
      const past = frame - plan.end;
      lap += 1 + Math.floor(past / size);
      frame = plan.start + (past % size);
    }
    return {
      time: Math.min(frame, plan.frames) / rate,
      lap,
      start: plan.loop && frame >= plan.start ? plan.start / rate : 0,
      end: (plan.loop ? plan.end : plan.frames) / rate,
    };
  }
}
