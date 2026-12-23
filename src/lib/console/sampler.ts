import type { InstrumentCurves, InstrumentState } from './instrument';
import { drumPitches } from './sparksTypes';

// Frames are source frames. All ends are exclusive. Audio is immutable
// and shared across edits, copied tracks and printed performances.
export type SampleSource = {
  id: string;
  name: string;
  rate: number;
  frames: number;
  channels: number;
  planes?: Float32Array[];
  levels?: Float32Array[][];
};
export const maxSampleSeconds = 120;
export const sliceLimit = 64;
export const modes = { keys: 'Chromatic', slices: 'Slices', zones: 'Zones' };
export const layering = { velocity: 'Velocity', cycle: 'Round robin' };
export const triggers = { gate: 'Gate', once: 'One-shot', through: 'Play through' };
export const loops = { off: 'Off', forward: 'Forward', bounce: 'Ping-pong' };
export const mappings = { keys: 'Consecutive', kit: 'Drum kit' };
export const filters = { off: 'Bypass', low: 'Low-pass', high: 'High-pass', band: 'Band-pass' };
export const samplerSpecs = {
  tune: ['Transpose', -36, 36, 1, 'st'],
  fine: ['Fine tune', -100, 100, 1, 'ct'],
  tracking: ['Key tracking', 0, 150, 1, '%'],
  glide: ['Glide', 0, 850, 1, 'ms'],
  startMod: ['Start offset', 0, 95, 0.1, '%'],
  gain: ['Output', -60, 18, 0.1, 'dB'],
  pan: ['Pan', -100, 100, 1, '%'],
  width: ['Stereo width', 0, 200, 1, '%'],
  sensitivity: ['Velocity', 0, 100, 1, '%'],
  attack: ['Attack', 0, 3000, 0.1, 'ms'],
  decay: ['Decay', 1, 5000, 1, 'ms'],
  sustain: ['Sustain', 0, 100, 1, '%'],
  release: ['Release', 1, 8000, 1, 'ms'],
  fade: ['End fade', 0, 1500, 0.1, 'ms'],
  crossfade: ['Loop fade', 0, 500, 0.1, 'ms'],
  cutoff: ['Cutoff', 25, 20000, 1, 'Hz'],
  resonance: ['Resonance', 0.5, 10, 0.01, 'Q'],
  envelope: ['Env → filter', -6, 6, 0.01, 'oct'],
  drive: ['Drive', 0, 24, 0.1, 'dB'],
  rate: ['LFO rate', 0.05, 24, 0.01, 'Hz'],
  vibrato: ['Vibrato', 0, 200, 1, 'ct'],
  tremolo: ['Tremolo', 0, 100, 1, '%'],
  sweep: ['LFO → filter', 0, 5, 0.01, 'oct'],
  wheel: ['Wheel depth', 0, 200, 1, 'ct'],
  scatter: ['Start jitter', 0, 80, 0.1, '%'],
} as const;
export type SamplerKey = keyof typeof samplerSpecs;
export const samplerParameters = (Object.keys(samplerSpecs) as SamplerKey[]).map((key) => {
  const [label, min, max, step, unit] = samplerSpecs[key];
  return {
    key,
    id: 'sampler.' + key,
    label,
    min,
    max,
    step,
    unit,
    log: key === 'cutoff' || key === 'rate' || key === 'decay' || key === 'release',
  };
});
export type Slice = {
  frame: number;
  label?: string;
  root?: number;
  correction?: number; // cents relative to a detected or assigned root key
  tune: number; // semitones
  gain: number;
  pan: number;
  reverse: boolean;
  group: number; // 0 is polyphonic
  length: number; // percent of distance to next marker
};
export const sliceAt = (frame: number): Slice => ({
  frame,
  tune: 0,
  gain: 0,
  pan: 0,
  reverse: false,
  group: 0,
  length: 100,
});
export type SamplerPatch = Record<SamplerKey, number> & {
  preset: keyof typeof samplerPresets;
  mode: keyof typeof modes;
  trigger: keyof typeof triggers;
  loop: keyof typeof loops;
  mapping: keyof typeof mappings;
  layers?: keyof typeof layering;
  filter: keyof typeof filters;
  reverse: boolean;
  voices: number;
  root: number;
  base: number;
  start: number;
  end: number;
  loopIn: number;
  loopOut: number;
  slices: Slice[];
};
export const samplerPresets = {
  clean: 'Natural keys',
  mapped: 'Key zones',
  snap: 'Short pluck',
  tape: 'Tape keys',
  bloom: 'Bloom pad',
  pulse: 'Pulse gate',
  pads: 'One-shot pads',
  chops: 'Mono chops',
  reverse: 'Backspin',
  kit: 'Drum rack',
};
export function samplerPreset(
  preset: SamplerPatch['preset'] = 'clean',
  source?: SampleSource,
  previous?: SamplerPatch,
): SamplerPatch {
  const start = previous?.start ?? 0,
    end = previous?.end ?? source?.frames ?? 1;
  const len = end - start;
  const p: SamplerPatch = {
    preset,
    mode: 'keys',
    trigger: 'gate',
    loop: 'off',
    mapping: 'keys',
    filter: 'off',
    reverse: false,
    voices: 16,
    root: previous?.root ?? 60,
    base: previous?.base ?? 36,
    layers: previous?.layers ?? 'velocity',
    start,
    end,
    loopIn: previous?.loopIn ?? start + Math.floor(len * 0.25),
    loopOut: previous?.loopOut ?? start + Math.ceil(len * 0.86),
    slices: previous?.slices ?? [sliceAt(start)],
    tune: 0,
    fine: 0,
    tracking: 100,
    glide: 0,
    startMod: 0,
    gain: -6,
    pan: 0,
    width: 100,
    sensitivity: 82,
    attack: 0.4,
    decay: 480,
    sustain: 100,
    release: 115,
    fade: 2,
    crossfade: 12,
    cutoff: 10500,
    resonance: 0.707,
    envelope: 0,
    drive: 0,
    rate: 5,
    vibrato: 0,
    tremolo: 0,
    sweep: 0,
    wheel: 55,
    scatter: 0,
  };
  switch (preset) {
    case 'snap':
      return {
        ...p,
        attack: 1,
        decay: 310,
        sustain: 2,
        release: 38,
        filter: 'low',
        cutoff: 1300,
        envelope: 3,
        drive: 2,
      };
    case 'tape':
      return {
        ...p,
        loop: 'forward',
        filter: 'low',
        cutoff: 4900,
        vibrato: 10,
        rate: 0.82,
        tremolo: 10,
        drive: 5,
        release: 320,
      };
    case 'bloom':
      return {
        ...p,
        attack: 440,
        loop: 'bounce',
        release: 1470,
        filter: 'low',
        cutoff: 800,
        envelope: 1.5,
        sweep: 1.25,
        rate: 0.3,
        scatter: 3,
        width: 135,
      };
    case 'pulse':
      return {
        ...p,
        loop: 'forward',
        attack: 7,
        release: 320,
        filter: 'low',
        cutoff: 1600,
        resonance: 1.75,
        rate: 4,
        tremolo: 76,
        sweep: 1.5,
      };
    case 'mapped':
      return { ...p, mode: 'zones', release: 240 };
    case 'pads':
      return { ...p, mode: 'slices', trigger: 'once', voices: 10, sensitivity: 62 };
    case 'kit':
      return { ...p, mode: 'slices', mapping: 'kit', trigger: 'once', voices: 12, sensitivity: 84 };
    case 'chops':
      return { ...p, mode: 'slices', trigger: 'once', voices: 1, sensitivity: 42, fade: 6 };
    case 'reverse':
      return { ...p, mode: 'slices', trigger: 'once', reverse: true, attack: 5, fade: 10 };
    default:
      return p;
  }
}
export function sampleRange(p: SamplerPatch, start: number, end: number): SamplerPatch {
  const slices = p.slices.filter((s, i) => i > 0 && s.frame > start && s.frame < end);
  let head = p.slices[0];
  for (const s of p.slices) if (s.frame <= start) head = s;
  slices.unshift({ ...head, frame: start });
  return {
    ...p,
    start,
    end,
    slices: slices.slice(0, sliceLimit),
    loopIn: Math.max(start, Math.min(end - 1, p.loopIn)),
    loopOut: Math.max(start + 1, Math.min(end, p.loopOut)),
  };
}
export const sliceEnd = (p: SamplerPatch, i: number) => p.slices[i + 1]?.frame ?? p.end;
// Adjacent roots meet halfway. The lower root wins ties. Equal roots
// group in recording order, soft to hard or first take to last take.
export type KeyGroup = { root: number; low: number; high: number; cuts: number[] };
export function rootKey(p: SamplerPatch, index: number) {
  return p.slices[index]?.root ?? Math.min(p.root, 128 - p.slices.length) + index;
}
export function keyGroups(p: SamplerPatch) {
  const groups = new Map<number, KeyGroup>();
  for (let i = 0; i < p.slices.length; i++) {
    const root = rootKey(p, i);
    let g = groups.get(root);
    if (!g) groups.set(root, (g = { root, low: 0, high: 127, cuts: [] }));
    g.cuts.push(i);
  }
  const all = Array.from(groups.values()).sort((a, b) => a.root - b.root);
  for (let i = 1; i < all.length; i++) {
    const prior = all[i - 1];
    prior.high = Math.floor((prior.root + all[i].root) / 2);
    all[i].low = prior.high + 1;
  }
  return all;
}
export function keyTable(p: SamplerPatch) {
  const table = new Array<KeyGroup>(128);
  for (const group of keyGroups(p)) table.fill(group, group.low, group.high + 1);
  return table;
}
export function keyLayer(g: KeyGroup, velocity: number, turns?: Uint32Array) {
  if (g.cuts.length === 1) return g.cuts[0];
  if (turns) return g.cuts[turns[g.root]++ % g.cuts.length];
  return g.cuts[Math.floor(((velocity - 1) * g.cuts.length) / 127)];
}
export function padPitch(p: SamplerPatch, index: number) {
  if (p.mode === 'zones') return rootKey(p, index);
  if (p.mapping === 'keys') return p.base + index;
  if (index < drumPitches.length) return drumPitches[index];
  let n = index - drumPitches.length;
  for (let pitch = 36; pitch < 128; pitch++) if (!drumPitches.includes(pitch) && !n--) return pitch;
  return 127;
}
export function padIndex(p: SamplerPatch, pitch: number) {
  if (p.mapping === 'keys') return pitch - p.base;
  if (pitch < 36) return -1;
  const known = drumPitches.indexOf(pitch);
  return known < 0 ? drumPitches.length + pitch - 36 - drumPitches.filter((n) => n < pitch).length : known;
}
export function noteRange(p: SamplerPatch, pitch: number, layer?: number) {
  const index =
    p.mode === 'keys' ? -1 : p.mode === 'zones' ? (layer ?? keyTable(p)[pitch].cuts[0]) : padIndex(p, pitch);
  const region = p.slices[index];
  if (p.mode !== 'keys' && !region) return;
  const start = region?.frame ?? p.start;
  const stop = region && p.trigger !== 'through' ? sliceEnd(p, index) : p.end;
  const end = region ? start + Math.max(1, Math.round(((stop - start) * region.length) / 100)) : stop;
  const reverse = p.reverse !== !!region?.reverse;
  const root = p.mode === 'zones' ? rootKey(p, index) : p.root;
  const adjustment = region ? region.tune + (p.mode === 'zones' ? (region.correction ?? 0) * 0.01 : 0) : 0;
  const semitones = adjustment + (p.mode === 'slices' ? 0 : (pitch - root) * p.tracking * 0.01);
  return { index, region, start, end, reverse, semitones, root, adjustment };
}
export function playbackStep(semitones: number) {
  return Math.max(0.0625, Math.min(16, 2 ** (semitones / 12)));
}
const oneShotTimes = new WeakMap<
  SamplerPatch,
  WeakMap<InstrumentState['notes'], { source: SampleSource; curves: InstrumentCurves; end: number }>
>();
export function samplerEnd(state: InstrumentState, curves: InstrumentCurves | undefined, last: number) {
  const { sample: s, sampler: p, notes } = state;
  if (!s || !p) return last;
  if (p.trigger === 'gate') {
    let release = p.release;
    for (const v of curves?.['sampler.release'] ?? []) release = Math.max(v.value, release);
    return last + release / 1000;
  }
  let memo = oneShotTimes.get(p);
  const known = memo?.get(notes);
  if (known?.source === s && known.curves === curves) return known.end;
  if (!memo) oneShotTimes.set(p, (memo = new WeakMap()));
  // A one-shot ignores note-off. Include its complete pitched tail in
  // mixdowns, even if the key was pressed for only a few milliseconds.
  let end = last;
  function bound(key: SamplerKey, maximum = false) {
    let value = p[key];
    for (const v of curves?.['sampler.' + key] ?? [])
      value = maximum ? Math.max(value, v.value) : Math.min(value, v.value);
    return value;
  }
  const offset = bound('tune') + bound('fine') * 0.01 - bound('vibrato', true) * 0.01;
  const slow = bound('tracking', true),
    fast = bound('tracking');
  const wheel = bound('wheel', true) * 0.01;
  const glide = p.mode !== 'slices' && p.voices === 1 ? bound('glide', true) / 1000 : 0;
  const keys = p.mode === 'zones' && keyTable(p);
  const takes = keys && p.layers === 'cycle' ? new Uint32Array(128) : undefined;
  const zones = keys && p.slices.map((_, i) => noteRange(p, 0, i));
  let prior = 128;
  const lengths = new Float64Array(128);
  const chronological =
    (takes || glide) && notes.some((n, i) => i > 0 && n.start < notes[i - 1].start)
      ? [...notes].sort((a, b) => a.start - b.start)
      : notes;
  for (const n of chronological) {
    let length = keys ? 0 : lengths[n.pitch];
    if (!length) {
      const pad = keys ? zones[keyLayer(keys[n.pitch], n.velocity, takes)] : noteRange(p, n.pitch);
      if (!pad) continue;
      const root = keys ? pad.root : p.root;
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
  memo.set(notes, { source: s, curves, end });
  return end;
}
