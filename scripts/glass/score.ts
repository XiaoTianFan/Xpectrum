import { PcmAudio } from '../../src/lib/dsp/pcm.ts';
import {
  newProject,
  newTrack,
  newClip,
  type Track,
  type Library,
  type Project,
  type Clip,
  type Strip,
} from '../../src/lib/console/model.ts';
import { newInstrument, type SynthPatch } from '../../src/lib/console/instrument.ts';
import { samplerPreset, sliceAt, type SamplerPatch } from '../../src/lib/console/sampler.ts';
import { randomSequence } from '../../src/lib/console/midiDevices.ts';
import { beatAt, timeAt } from '../../src/lib/console/tempo.ts';
import { scoreId } from '../../src/lib/console/demoScore.ts';
import { recording, type Sound } from './library.ts';

export const title = 'The Weather Inside Glass';
export const p: Project = newProject();
p.bpm = 60;
p.beats = 4;
p.tail = 5;
// Time is in seconds for the film, cuts and gestures. Phrases are written
// in beats. The integrals of each movement are whole numbers of bars.
p.tempo = (
  [
    [0, 60, 'step'],
    [40, 72],
    [88, 88],
    [104, 76, 'step'],
    [112, 120, 'step'],
    [128, 120],
    [160, 160, 'step'],
    [168, 60],
    [208, 36],
    [224, 54],
    [248, 43],
    [272, 60, 'step'],
    [288, 100],
    [336, 140],
    [360, 160],
    [376, 184],
    [392, 72],
    [432, 60],
    [456, 40, 'step'],
  ] as const
).map(([time, bpm, shape]) => ({ time, bpm, shape: shape ?? 'ramp' }));
const sections: [number, string, number][] = [
  [0, 'I · Mouth of glass', 40],
  [40, 'II · A room for two', 96],
  [112, 'III · Paper engine', 128],
  [168, 'IV · Afterimage', 44],
  [224, 'V · One lung', 56],
  [288, 'VI · Relay', 96],
  [336, 'VII · Cloudburst', 140],
  [392, 'VIII · Open window', 64],
];
p.markers = sections.map(([time, name, beats], i) => {
  const end = sections[i + 1]?.[0] ?? 456;
  if (Math.abs(beatAt(p.tempo, end) - beatAt(p.tempo, time) - beats) > 1e-6) throw Error(name + ' length');
  return { time, name, id: scoreId(i + 1) };
});
export const lib: Library = new Map();
export const master = p.tracks[0];
const rand = randomSequence(850231);
export const w = (x = 1) => (rand() - 0.5) * 2 * x;
let serial = 0x1000;
export const id = () => scoreId(++serial);
export const rd = (n: number) => Math.round(n * 1e6) / 1e6;
export function lane(t: Track, k: string, pairs: number[][]) {
  const data = (t.mix.curves[k] ??= []);
  for (const [time, value] of pairs) data.push({ time: rd(time), value: rd(value) });
  data.sort((a, b) => a.time - b.time);
  for (let i = 1; i < data.length; i++)
    if (data[i].time === data[i - 1].time) throw Error(t.name + ' ' + k + ' at ' + data[i].time);
}
export const level = (t: Track, pairs: number[][]) => lane(t, 'gain', pairs);
export const pan = (t: Track, pairs: number[][]) => lane(t, 'pan', pairs);
export const fx = (t: Track, values: Partial<Strip['fx']>) => Object.assign(t.mix.fx, values);
export function track(name: string, color: string, level: number, kind: Track['kind'] = 'audio', source?: number) {
  const t = newTrack(kind, p.tracks.length, name, color, source);
  t.id = scoreId(0x100 + p.tracks.length);
  t.mix.gain = level;
  p.tracks.splice(-1, 0, t);
  return t;
}
export function audio(key: Sound, name: string, color: string, gain: number) {
  const a = recording(key, id()),
    i = lib.size + 1;
  lib.set(i, { id: i, name: a.name + '.wav', version: id(), color, buffer: PcmAudio.fromChannels(a.planes, a.rate) });
  return track(name, color, gain, 'audio', i);
}
export function inst(name: string, color: string, vol: number, model: string, spec: Partial<SynthPatch> = {}) {
  const t = track(name, color, vol, 'instrument');
  const i = (t.instrument = newInstrument(model));
  if (i.patch.preset !== model) throw Error(model);
  Object.assign(i.patch, spec);
  return t;
}
export function sampler(t: Track, key: Sound, preset: SamplerPatch['preset'], spec: Partial<SamplerPatch>) {
  const a = recording(key, id());
  t.instrument.sample = a;
  const s = (t.instrument.sampler = samplerPreset(preset, a));
  Object.assign(s, spec);
  if (key === 'pads')
    s.slices = [
      { label: 'Deep drop', frame: 0, tune: -8, pan: -10, reverse: false },
      { label: 'Paper knot', frame: 16768, tune: -4, pan: 6, reverse: false },
      { label: 'Inside rim', frame: 27328, tune: -9, pan: -25, reverse: false },
      { label: 'Fizz', frame: 40672, tune: 6, pan: 26, reverse: false },
      { label: 'Rattle', frame: 55712, tune: -4, pan: 19, reverse: false },
      { label: 'Grain', frame: 75840, tune: 2, pan: -12, reverse: false },
      { label: 'Outward', frame: 82240, tune: -11, pan: 40, reverse: true },
      { label: 'Hollow', frame: 104000, tune: -5, pan: 0, reverse: false },
      { label: 'Drip', frame: 118304, tune: 3, pan: -40, reverse: false },
      { label: 'Recoil', frame: 125504, tune: -6, pan: 26, reverse: true },
      { label: 'Fibre', frame: 139264, tune: -9, pan: -40, reverse: false },
      { label: 'Knuckle', frame: 151840, tune: -17, pan: 2, reverse: false },
    ].map((p) => ({ ...sliceAt(p.frame), ...p }));
}
export function send(t: Track, to: Track, gain: number, data?: number[][]) {
  t.sends.push({ to: to.id, gain, pre: false });
  if (data) lane(t, 'send.' + to.id + '.gain', data);
}
export function n(t: Track, start: number, pitch: number, duration: number, vel: number, ex?: number[][]) {
  if (
    !Number.isFinite(start + pitch + duration + vel) ||
    pitch % 1 ||
    start < 0 ||
    pitch < 0 ||
    pitch > 127 ||
    duration < 0.004
  )
    throw Error(t.name + ' ' + [start, pitch, duration, vel]);
  const note = {
    id: id(),
    start: rd(start),
    pitch,
    duration: rd(duration),
    velocity: Math.round(Math.max(1, Math.min(127, vel))),
    ...(ex?.length
      ? {
          expression: ex.map(([at, bend, modulation = 0]) => ({
            at: rd(at),
            bend: rd(bend),
            modulation: Math.round(modulation),
          })),
        }
      : {}),
  };
  t.instrument.notes.push(note);
  return note;
}
// Time fractions in a bend refer to the sounding duration, not the grid.
// Smooth the transitions between wheel nodes, especially in the low strings.
export function gesture(nodes: number[][]) {
  const values: number[][] = [];
  for (let j = 1; j < nodes.length; j++) {
    const [u, x, z = 0] = nodes[j - 1],
      [b, y, q = 0] = nodes[j];
    const count = Math.max(1, Math.min(48, Math.ceil(Math.abs(x - y) * 28 + Math.abs(q - z) / 6)));
    for (let k = 0; k < count; k++) {
      const r = k / count,
        s = r * r * (3 - 2 * r);
      values.push([u + (b - u) * r, x + (y - x) * s, z + (q - z) * s]);
    }
  }
  return [...values, nodes.at(-1)];
}
export function movement(number: number) {
  return phrase(sections[number - 1][0]);
}
export function phrase(start: number) {
  const beat = beatAt(p.tempo, start);
  const at = (b: number) => timeAt(p.tempo, b + beat);
  const tone = (t: Track, b: number, h: number, len: number, v: number, late = 0, curve?: number[][]) =>
    n(t, at(b) + late, h, at(b + len) - at(b), v, curve ? gesture(curve) : undefined);
  const play = (t: Track, line: number[][], offset = 0, transpose = 0, weight = 1, human = 0.008) =>
    line.map(([b, h, d, v, late = 0]) => tone(t, b + offset, h + transpose, d, v * weight, late + w(human)));
  const chord = (t: Track, b: number, pitches: number[], len: number, vel: number, lag = 0.024) =>
    pitches.map((h, i) => tone(t, b, h, len * (1 + w(0.06)), vel * (1 + w(0.09)), i * lag + Math.max(0, w(0.009))));
  return { at, tone, play, chord };
}
export function clip(
  t: Track,
  start: number,
  from = 0,
  len: number | null = null,
  gain = 0,
  inS = 0.009,
  outS = 0.024,
  source = t.source,
): Clip {
  const c = {
    ...newClip(t.id, source, start),
    start: rd(start),
    offset: rd(from),
    length: len === null ? null : rd(len),
    gain: rd(gain),
    fadeIn: inS,
    fadeOut: outS,
    id: id(),
  };
  if (
    start < 0 ||
    from < 0 ||
    gain > 12 ||
    gain < -90 ||
    (len !== null && (from + len > lib.get(source).buffer.duration + 0.0001 || len < 0.005))
  )
    throw Error(t.name + ' ' + [start, from, len, gain]);
  p.clips.push(c);
  return c;
}
export function bend(
  t: Track,
  start: number,
  from: number,
  len: number,
  result: number,
  gain: number,
  knots: number[][] = [],
  preserve = false,
  attack = 0.08,
  release = 0.26,
) {
  const c = clip(t, start, 0, null, gain, attack, release);
  const pins = [{ x: 0, y: 0 }, ...knots.map(([x, y]) => ({ x, y })), { x: 1, y: 1 }];
  c.warp = {
    kind: 'stretch',
    algorithm: 'music',
    preserve,
    mode: 'interval',
    percent: (100 * result) / len,
    curve: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ],
    pins,
    sourceStart: from,
    sourceLength: len,
  };
  return c;
}
