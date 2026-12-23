import type { Plan, Channel } from './graph';
import { instrumentEnd, noteSummary, type InstrumentCurves } from './instrument';
import { maxCycleFrames, type PreparedPart, type PreparedParts } from './instrumentLoop';
import type { PartJob } from './synthPart';

type Stored = { source: PartJob; part: PreparedPart };
function curvesFor(c: Channel) {
  const points = c.strip.curves;
  return Object.fromEntries(
    Object.entries(points).filter(([key, p]) => key.startsWith('synth.') && p?.length),
  ) as InstrumentCurves;
}
function ready(c: Channel, rate: number, cached: Stored) {
  const { state, curves } = cached.source;
  if (cached.source.rate !== rate || state.patch !== c.instrument?.patch || state.notes !== c.instrument?.notes)
    return false;
  const next = c.strip.curves;
  for (const k in curves) if (curves[k] !== next[k]) return false;
  for (const k in next) if (k.startsWith('synth.') && next[k]?.length && next[k] !== curves[k]) return false;
  return true;
}

// Precompute only complete, scheduled patches for a busy session. Favor
// expensive chords and resonators. Never ask for media or an audio route.
// Live notes, MIDI recording and keyboard monitoring use the normal path.
export function planParts(plan: Plan, capacity = maxCycleFrames) {
  const queue: { id: string; job: PartJob; weight: number }[] = [];
  let load = 0;
  const { rate } = plan;
  for (const channel of plan.channels) {
    const state = channel.instrument;
    if (!state?.notes.length || state.sampler) continue;
    const notes = state.notes;
    const last = noteSummary(notes).end;
    const at = Math.max(
      0,
      Math.round(
        (noteSummary(notes).ordered ? notes[0].start : notes.reduce((s, n) => Math.min(s, n.start), Infinity)) * rate +
          1e-5,
      ),
    );
    const frames = Math.ceil(instrumentEnd(state, channel.strip.curves) * rate) + 160 - at;
    if (!Number.isFinite(frames) || frames <= 0 || frames > capacity) continue;
    let seconds = 0;
    for (const n of notes) seconds += n.duration;
    const density = Math.min(seconds / Math.max(0.1, last - at / rate), state.patch.polyphony);
    load += density;
    const weight = density * (1 + (state.patch.body ? 1 : 0) + (state.patch.unison ? 0.6 : 0));
    queue.push({ id: channel.id, job: { state, rate, at, frames, curves: curvesFor(channel) }, weight });
  }
  if (load < 20) return [];
  return queue
    .sort((a, b) => b.weight - a.weight)
    .filter(({ job }) => {
      if (job.frames > capacity) return false;
      capacity -= job.frames;
      return true;
    });
}
export class InstrumentAhead {
  private worker?: Worker;
  private cache = new Map<string, Stored>();
  cancel(clear = false) {
    this.worker?.terminate();
    this.worker = undefined;
    if (clear) this.cache.clear();
  }
  warm(plan: Plan, capacity = maxCycleFrames, alternateRate?: number) {
    this.cancel();
    // The instrument clock is in seconds. Before the first device has
    // opened, alternate common rates in one queue under one memory cap.
    const candidates = planParts(plan, capacity);
    if (alternateRate && candidates.length) {
      const alternate = planParts({ ...plan, rate: alternateRate }, capacity);
      let left = capacity;
      const primary = candidates.splice(0);
      for (let i = 0; i < Math.max(primary.length, alternate.length); i++) {
        for (const row of [primary[i], alternate[i]]) {
          if (row && row.job.frames <= left) {
            candidates.push(row);
            left -= row.job.frames;
          }
        }
      }
    }
    const channels = new Map(plan.channels.map((c) => [c.id, c]));
    const keep = new Set(candidates.map((c) => c.job.rate + '/' + c.id));
    for (const [id] of this.cache) if (!keep.has(id)) this.cache.delete(id);
    const todo = candidates.filter(({ id, job }) => {
      const key = job.rate + '/' + id;
      const stored = this.cache.get(key);
      if (stored && ready(channels.get(id), job.rate, stored)) return false;
      this.cache.delete(key);
      return true;
    });
    if (!todo.length) return;
    try {
      const w = (this.worker = new Worker(new URL('./synthPart.worker.ts', import.meta.url), { type: 'module' }));
      let i = 0;
      w.onmessage = ({ data }: MessageEvent<PreparedPart>) => {
        if (this.worker !== w) return;
        const { id, job } = todo[i++];
        if (data.at !== job.at || data.data?.length !== 2 * job.frames) {
          this.cancel();
          return;
        }
        this.cache.set(job.rate + '/' + id, { source: job, part: data });
        if (i === todo.length) this.cancel();
        else
          try {
            w.postMessage(todo[i].job);
          } catch {
            this.cancel();
          }
      };
      w.onerror = (e) => {
        e.preventDefault();
        if (this.worker === w) this.cancel();
      };
      w.postMessage(todo[i].job);
    } catch {
      this.cancel();
    }
  }
  // Play never waits for a worker. Share immutable pages when available
  // and transfer ownership exactly once on nonisolated pages.
  take(plan: Plan, frame: number, transfer: Transferable[]) {
    this.cancel();
    let parts: PreparedParts;
    for (const [k, stored] of this.cache) if (stored.source.rate !== plan.rate) this.cache.delete(k);
    for (const channel of plan.channels) {
      const key = plan.rate + '/' + channel.id;
      const cached = this.cache.get(key);
      if (!cached) continue;
      if (!ready(channel, plan.rate, cached)) {
        this.cache.delete(key);
        continue;
      }
      const { part } = cached;
      if (frame > part.at || (plan.loop && plan.start > part.at)) continue;
      (parts ??= new Map()).set(channel.id, part);
      if (part.data.buffer instanceof ArrayBuffer) {
        transfer.push(part.data.buffer);
        this.cache.delete(key);
      }
    }
    return parts;
  }
}
