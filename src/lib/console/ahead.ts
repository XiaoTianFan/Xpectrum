// Optional look-ahead for heavy mixed-rate sessions. The worker owns
// conversion, the audio callback owns the timeline. Audio never waits:
// missing, busy or out-of-date slots use the same FIR directly.
import type { Planes } from './render';

export const PAGE = 8192;
const SLOTS = 4;
const WANT = 0,
  LIMIT = 1,
  MODE = 2,
  FIRST = 3;
const WRITING = -1,
  READING = -2;
export type Ahead = {
  wake: Int32Array;
  state: Int32Array;
  data: Planes;
};
export function reserveAhead(channels: number, wake: Int32Array): Ahead {
  const data = Array.from({ length: channels }, () => new Float32Array(new SharedArrayBuffer(PAGE * SLOTS * 4)));
  return { wake, data, state: new Int32Array(new SharedArrayBuffer(4 * (FIRST + SLOTS))) };
}

export class Consumer {
  private last = -1;
  private remaining = 0;
  constructor(
    private cache: Ahead,
    private mode: number,
  ) {}
  read(start: number, count: number, limit: number, left: Float32Array, right: Float32Array) {
    const { data, state, wake } = this.cache;
    const mode = Atomics.load(state, MODE);
    // A host can allow SIMD in workers but disallow it in worklets.
    // Don't keep scheduling results with a different rounding policy.
    if (mode && mode !== this.mode) return false;
    const page = Math.floor(start / PAGE);
    if (page !== this.last && this.remaining <= 0) {
      this.last = page;
      // Limit traffic even when many overlapping clips share one source.
      this.remaining = PAGE / 2;
      Atomics.store(state, LIMIT, Math.ceil(limit / PAGE));
      Atomics.store(state, WANT, page + 1);
      if (!Atomics.exchange(wake, 0, 1)) Atomics.notify(wake, 0);
    }
    this.remaining -= count;
    const slot = page % SLOTS;
    const tag = FIRST + slot;
    const offset = start % PAGE;
    if (
      offset + count > PAGE ||
      !mode ||
      Atomics.compareExchange(state, tag, page + 1, READING) !== page + 1
    )
      return false;
    const base = slot * PAGE + offset;
    for (let i = 0; i < count; i++) left[i] = data[0][base + i];
    if (data[1]) for (let i = 0; i < count; i++) right[i] = data[1][base + i];
    Atomics.store(state, tag, page + 1);
    return true;
  }
}

// A slot is published only after both channels are fully written.
// A contended slot is skipped. The worker and audio callback never spin.
export function fillAhead(
  cache: Ahead,
  mode: number,
  frames: number,
  distance: number,
  render: (first: number, end: number, output: Planes, offset: number) => void,
) {
  const { state, data } = cache;
  const current = Atomics.load(state, WANT) - 1;
  const page = current + distance;
  if (current < 0 || page >= Atomics.load(state, LIMIT) || page * PAGE >= frames) return;
  const slot = page % SLOTS,
    tag = FIRST + slot;
  const old = Atomics.load(state, tag);
  if (old < 0 || old === page + 1 || Atomics.compareExchange(state, tag, old, WRITING) !== old) return;
  render(page * PAGE, Math.min(frames, (page + 1) * PAGE), data, slot * PAGE);
  Atomics.store(state, MODE, mode);
  Atomics.store(state, tag, page + 1);
}

export function serviceAhead(wake: Int32Array, tasks: ((distance: number) => void)[]) {
  for (;;) {
    // Only the dedicated worker sleeps here. Commands, recording and
    // meter updates use independent ports.
    Atomics.wait(wake, 0, 0);
    if (Atomics.load(wake, 1)) return;
    Atomics.store(wake, 0, 0);
    for (let distance = 0; distance < SLOTS; distance++) for (const render of tasks) render(distance);
  }
}
