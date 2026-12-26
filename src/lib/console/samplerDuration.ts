import type { InstrumentState, InstrumentCurves } from './instrument';
import {
  keyLayer,
  keyTable,
  noteRange,
  playbackStep,
  type SamplerKey,
  type SamplerPatch,
  type SampleSource,
} from './sampler';
import { SamplerLanes } from './samplerLanes';
import { extreme } from './lanePlayback';

const timing = [
  'trigger',
  'root',
  'tune',
  'fine',
  'vibrato',
  'tracking',
  'wheel',
  'glide',
  'voices',
  'release',
] as const;
const durationKeys = timing.map((k) => 'sampler.' + k);

export function samplerDurationChanged(p: SamplerPatch, a: InstrumentCurves = {}, b: InstrumentCurves = {}) {
  if (a === b) return false;
  if (p.trigger === 'gate' && !a['sampler.trigger']?.length && !b['sampler.trigger']?.length)
    return a['sampler.release'] !== b['sampler.release'];
  if (p.mode === 'keys' && (a['sampler.start'] !== b['sampler.start'] || a['sampler.end'] !== b['sampler.end']))
    return true;
  for (const key of durationKeys) if (a[key] !== b[key]) return true;
  if (p.mode === 'keys') return false;
  for (const k in a)
    if (
      a[k] !== b[k] &&
      k.startsWith('sampler.pad.') &&
      (k.endsWith('.correction') || k.endsWith('.tune') || k.endsWith('.length'))
    )
      return true;
  for (const k in b)
    if (
      !a[k] &&
      k.startsWith('sampler.pad.') &&
      (k.endsWith('.correction') || k.endsWith('.tune') || k.endsWith('.length'))
    )
      return true;
  return false;
}
const settings = [...timing, 'mode', 'mapping', 'layers', 'base', 'start', 'end'] as const;
function sameLayout(a: SamplerPatch, b: SamplerPatch) {
  if (a === b) return true;
  for (const k of settings) if (a[k] !== b[k]) return false;
  if (b.mode === 'keys' || a.slices === b.slices) return true;
  return (
    a.slices.length === b.slices.length &&
    b.slices.every((s, i) => {
      const prev = a.slices[i];
      return (
        prev === s ||
        (prev.frame === s.frame &&
          prev.tune === s.tune &&
          prev.correction === s.correction &&
          prev.root === s.root &&
          prev.length === s.length)
      );
    })
  );
}
// Playback gain, balance, effects and automation on unrelated targets
// never change a one-shot's tail. Keep the cache keyed by immutable notes.
const oneShotTimes = new WeakMap<
  InstrumentState['notes'],
  { source: SampleSource; patch: SamplerPatch; curves: InstrumentCurves; end: number }
>();
export function samplerEnd(state: InstrumentState, curves: InstrumentCurves | undefined, last: number) {
  const { sample: s, sampler: p, notes } = state;
  if (!s || !p) return last;
  const release = extreme(curves?.['sampler.release'], p.release) / 1000;
  if (p.trigger === 'gate' && !curves?.['sampler.trigger']?.length) return last + release;
  const known = oneShotTimes.get(notes);
  if (known?.source === s && sameLayout(known.patch, p) && !samplerDurationChanged(p, known.curves, curves))
    return known.end;
  const lanes = new SamplerLanes();
  lanes.configure(p, curves ?? {}, s);
  const perNote = lanes.active;
  let end = last;
  const bound = (key: SamplerKey, maximum = false) => extreme(curves?.['sampler.' + key], p[key], maximum);
  const offset = bound('tune') + bound('fine') * 0.01 - bound('vibrato', true) * 0.01;
  const slow = bound('tracking', true),
    fast = bound('tracking');
  const wheel = bound('wheel', true) * 0.01;
  const glide =
    p.mode !== 'slices' && extreme(curves?.['sampler.voices'], p.voices, false) === 1 ? bound('glide', true) / 1000 : 0;
  const keys = p.mode === 'zones' && keyTable(p);
  const takes = keys && p.layers === 'cycle' ? new Uint32Array(128) : undefined;
  const zones = keys ? p.slices.map((_, i) => noteRange(p, 0, i)) : new Array<ReturnType<typeof noteRange>>(128);
  let prior = 128;
  const lengths = new Float64Array(128);
  const chronological =
    (takes || glide) && notes.some((n, i) => i > 0 && n.start < notes[i - 1].start)
      ? [...notes].sort((a, b) => a.start - b.start)
      : notes;
  for (const n of chronological) {
    const key = keys ? keyLayer(keys[n.pitch], n.velocity, takes) : n.pitch;
    if (lanes.triggerAt(n.start) === 'gate') {
      end = Math.max(end, n.start + n.duration + release);
      prior = n.pitch;
      continue;
    }
    let length = keys || perNote ? 0 : lengths[n.pitch];
    if (!length) {
      const zone = (zones[key] ??= noteRange(p, n.pitch));
      if (!zone) continue;
      const pad = lanes.zoneAt(zone, n.start);
      const root = pad.root;
      const coarse =
        pad.adjustment + (p.mode === 'slices' ? 0 : (n.pitch - root) * (n.pitch < root ? slow : fast) * 0.01);
      length = lengths[n.pitch] = (pad.end - pad.start) / s.rate / playbackStep(coarse + offset);
    }
    if (n.expression?.length) {
      let extra = 0;
      for (const v of n.expression) extra = Math.max(extra, -v.bend + (v.modulation / 127) * wheel);
      length *= 2 ** (extra / 12);
    }
    // Upward portamento can leave more of the sample at note-off.
    // Bound the delay by the slowest ratio during the transition.
    if (glide && n.pitch > prior && n.start < end) length += glide * (1 - 2 ** (((prior - n.pitch) * slow) / 1200));
    prior = n.pitch;
    end = Math.max(end, n.start + length);
  }
  oneShotTimes.set(notes, { source: s, patch: p, curves, end });
  return end;
}
