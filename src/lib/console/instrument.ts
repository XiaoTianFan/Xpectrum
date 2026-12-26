import type { SamplerPatch, SampleSource } from './sampler';
import { extreme } from './lanePlayback';
import { samplerEnd } from './samplerDuration';
import { factoryPresets } from './synthPresets';

// Instruments are self-contained. A project stores sound settings,
// embedded samples and notes without file references or MIDI port IDs.
// Expressive events use a fraction of the note's duration. Moving a note
// preserves the gesture and stretching its duration retimes the gesture.
export type Expression = { at: number; bend: number; modulation: number };
export type MidiNote = {
  id: string;
  start: number;
  duration: number;
  pitch: number;
  velocity: number;
  expression?: Expression[];
};
export type MidiGesture = {
  type: 'on' | 'off' | 'panic' | 'control';
  id: string;
  pitch: number;
  velocity: number;
  channel?: number;
  auditionCut?: number;
  bend?: number;
  modulation?: number;
};
export const noteLimit = 50000;
export const expressionLimit = 65536;
export const wheelBend = (raw: number) => Math.round(((raw - 8192) * 2e6) / (raw > 8192 ? 8191 : 8192)) / 1e6;

// Incoming timestamps are absolute seconds until the note-off arrives.
// Coalesce simultaneous wheel + CC1 events and discard unchanged state.
export function withExpression(note: MidiNote, points?: Expression[]): MidiNote {
  if (!points?.length) return note;
  const result: Expression[] = [];
  for (const p of points) {
    if (p.at >= note.start + note.duration) break;
    const at = Math.max(0, (p.at - note.start) / note.duration);
    if (result.length && at <= result[result.length - 1].at + 1e-10) result.pop();
    const last = result[result.length - 1];
    if (p.bend === (last?.bend ?? 0) && p.modulation === (last?.modulation ?? 0)) continue;
    result.push({ at, bend: p.bend, modulation: p.modulation });
  }
  return result.length ? { ...note, expression: result } : note;
}
export function sliceMidiNote(note: MidiNote, start: number, end: number): MidiNote {
  const first = Math.max(note.start, start);
  const stop = Math.min(end, note.start + note.duration);
  if (stop <= first) throw new RangeError('MIDI slice does not overlap the note.');
  const { expression, ...plain } = note;
  return withExpression(
    { ...plain, start: first, duration: stop - first },
    expression?.map((p) => ({ ...p, at: note.start + p.at * note.duration })),
  );
}
export const waveforms = [
  'sine',
  'triangle',
  'saw',
  'square',
  'pulse',
  'piano',
  'string',
  'bow',
  'flute',
  'reed',
  'brass',
  'organ',
  'hollow',
  'vowel',
  'choir',
  'wire',
  'bloom',
] as const;
// New options are appended so stored automation indices remain valid.
export const filterModes = ['lowpass', 'bandpass', 'highpass', 'off', 'notch'] as const;
export const kits = ['off', 'acoustic', 'electronic'] as const;
export const bodyModels = ['hammer', 'pluck', 'bar', 'bell', 'skin', 'bow', 'pipe', 'plate'] as const;
export const lfoShapes = ['sine', 'triangle', 'rise', 'fall', 'square', 'random', 'smooth'] as const;
export const modSources = ['lfo1', 'lfo2', 'aux', 'amp', 'velocity', 'key', 'wheel', 'random'] as const;
export const modTargets = [
  'cutoff',
  'morph',
  'pitch',
  'pan',
  'level',
  'resonance',
  'balance',
  'fm',
  'body',
  'noise',
  'unison',
  'drive',
] as const;
export const modSlots = [1, 2, 3, 4] as const;
export type Waveform = (typeof waveforms)[number];
export type Kit = (typeof kits)[number];
export type FilterMode = (typeof filterModes)[number];
export type BodyModel = (typeof bodyModels)[number];
export type LfoShape = (typeof lfoShapes)[number];
export type ModSlot = (typeof modSlots)[number];
export type ModSource = (typeof modSources)[number];
export type ModTarget = (typeof modTargets)[number];
export const maxVoices = 32;

// The panel, automation picker, MIDI import and archive validator all use
// the same ranges. All envelope times in the patch are milliseconds.
const numeric = {
  balance: ['Oscillator mix', 0, 100, 1, '%'],
  interval: ['B interval', -36, 36, 1, 'st'],
  detune: ['B fine tune', -100, 100, 0.1, 'ct'],
  pitch: ['Pitch', -24, 24, 0.01, 'st'],
  spread: ['Stereo width', 0, 100, 1, '%'],
  fm: ['FM depth', 0, 8, 0.01, ''],
  ratio: ['FM ratio', 0.125, 12, 0.001, '×'],
  fmDecay: ['FM decay', 0, 5000, 1, 'ms'],
  noise: ['Noise', 0, 100, 0.1, '%'],
  noiseDecay: ['Noise decay', 0, 5000, 1, 'ms'],
  sweep: ['Pitch envelope', -36, 36, 0.1, 'st'],
  sweepTime: ['Pitch decay', 1, 3000, 1, 'ms'],
  cutoff: ['Cutoff', 20, 20000, 1, 'Hz'],
  resonance: ['Resonance', 0.5, 8, 0.01, 'Q'],
  filterAmount: ['Filter envelope', -72, 72, 0.1, 'st'],
  tracking: ['Key tracking', 0, 100, 1, '%'],
  attack: ['Attack', 0.5, 5000, 0.5, 'ms'],
  decay: ['Decay', 5, 10000, 1, 'ms'],
  sustain: ['Sustain', 0, 100, 1, '%'],
  release: ['Release', 2, 8000, 1, 'ms'],
  rate: ['LFO rate', 0.05, 18, 0.01, 'Hz'],
  vibrato: ['Vibrato', 0, 200, 0.1, 'ct'],
  tremolo: ['Tremolo', 0, 100, 1, '%'],
  sensitivity: ['Velocity depth', 0, 100, 1, '%'],
  volume: ['Output', -60, 12, 0.1, 'dB'],
  morph: ['A morph', 0, 100, 0.1, '%'],
  sub: ['Sub oscillator', 0, 100, 0.1, '%'],
  ring: ['Ring modulation', 0, 100, 0.1, '%'],
  unison: ['Unison mix', 0, 100, 0.1, '%'],
  unisonTune: ['Unison detune', 0, 50, 0.1, 'ct'],
  body: ['Body mix', 0, 100, 0.1, '%'],
  stiffness: ['Body stiffness', 0, 100, 0.1, '%'],
  damping: ['Body damping', 0, 100, 0.1, '%'],
  strike: ['Strike position', 2, 98, 0.1, '%'],
  bodyTime: ['Body decay', 40, 12000, 1, 'ms'],
  velocityTone: ['Velocity to cutoff', -72, 72, 0.1, 'st'],
  drive: ['Filter drive', 0, 30, 0.1, 'dB'],
  noiseColor: ['Noise color', -100, 100, 0.1, '%'],
  lfo2Rate: ['LFO 2 rate', 0.01, 30, 0.01, 'Hz'],
  lfoFade: ['LFO fade in', 0, 5000, 1, 'ms'],
  drift: ['Pitch drift', 0, 45, 0.1, 'ct'],
  bendOffset: ['Pitch wheel offset', -2, 2, 0.01, 'st'],
  modOffset: ['Modulation wheel offset', -127, 127, 1, ''],
  wheelVibrato: ['Wheel to vibrato', 0, 200, 0.1, 'ct'],
  auxAttack: ['Mod attack', 0.5, 5000, 0.5, 'ms'],
  auxDecay: ['Mod decay', 5, 10000, 1, 'ms'],
  auxSustain: ['Mod sustain', 0, 100, 0.1, '%'],
  auxRelease: ['Mod release', 2, 8000, 1, 'ms'],
  depth1: ['Route 1 depth', -100, 100, 0.1, '%'],
  depth2: ['Route 2 depth', -100, 100, 0.1, '%'],
  depth3: ['Route 3 depth', -100, 100, 0.1, '%'],
  depth4: ['Route 4 depth', -100, 100, 0.1, '%'],
} as const;
export type SynthParameter = keyof typeof numeric;
export type SynthPatch = Record<SynthParameter, number> &
  Record<`source${ModSlot}`, ModSource> &
  Record<`dest${ModSlot}`, ModTarget> & {
    preset: string;
    a: Waveform;
    b: Waveform;
    frameWave: Waveform;
    bodyModel: BodyModel;
    motionA: LfoShape;
    motionB: LfoShape;
    filter: FilterMode;
    kit: Kit;
    polyphony: number;
  };
export type InstrumentState = { patch: SynthPatch; notes: MidiNote[]; sampler?: SamplerPatch; sample?: SampleSource };
export type InstrumentCurves = Readonly<Record<string, { time: number; value: number }[]>>;
export const instrumentAutomation = (Object.keys(numeric) as SynthParameter[]).map((key) => {
  const [label, min, max, step, unit] = numeric[key];
  const log = min > 0 && (unit === 'ms' || unit === 'Hz' || key === 'ratio');
  return { key, id: `synth.${key}` as const, label, min, max, step, unit, log };
});

export type SynthSwitch = Exclude<keyof SynthPatch, SynthParameter | 'preset'>;
type SwitchControl = {
  key: SynthSwitch;
  id: `synth.${SynthSwitch}`;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  value: (patch: SynthPatch) => number;
  choices?: readonly string[];
};
function discrete(key: Exclude<SynthSwitch, 'polyphony'>, label: string, choices: readonly string[]): SwitchControl {
  return {
    key,
    id: `synth.${key}`,
    label,
    min: 0,
    max: choices.length - 1,
    step: 1,
    unit: '',
    choices,
    value: (patch) => choices.indexOf(patch[key]),
  };
}
export const instrumentDiscreteAutomation: SwitchControl[] = [
  discrete('a', 'Oscillator A', waveforms),
  discrete('b', 'Oscillator B', waveforms),
  discrete('filter', 'Filter', filterModes),
  discrete('kit', 'Percussion map', kits),
  discrete('frameWave', 'Morph target', waveforms),
  discrete('bodyModel', 'Body material', bodyModels),
  discrete('motionA', 'LFO 1 shape', lfoShapes),
  discrete('motionB', 'LFO 2 shape', lfoShapes),
  ...modSlots.flatMap((i) => [
    discrete(`source${i}`, `Route ${i} source`, modSources),
    discrete(`dest${i}`, `Route ${i} destination`, modTargets),
  ]),
  {
    key: 'polyphony',
    id: 'synth.polyphony',
    label: 'Polyphony',
    min: 1,
    max: maxVoices,
    step: 1,
    unit: '',
    value: (patch) => patch.polyphony,
  },
];

// Migrate previously saved patches without reinterpreting their timbre
// through a new factory preset. Every additional layer starts silent.
export const synthDefaults = {
  frameWave: 'vowel',
  morph: 0,
  sub: 0,
  ring: 0,
  unison: 0,
  unisonTune: 11,
  bodyModel: 'hammer',
  body: 0,
  stiffness: 30,
  damping: 45,
  strike: 21,
  bodyTime: 3200,
  velocityTone: 0,
  drive: 0,
  noiseColor: 0,
  motionA: 'sine',
  motionB: 'triangle',
  lfo2Rate: 0.45,
  lfoFade: 0,
  drift: 0,
  bendOffset: 0,
  modOffset: 0,
  wheelVibrato: 100,
  auxAttack: 12,
  auxDecay: 720,
  auxSustain: 22,
  auxRelease: 260,
  source1: 'lfo2',
  dest1: 'morph',
  depth1: 0,
  source2: 'aux',
  dest2: 'cutoff',
  depth2: 0,
  source3: 'velocity',
  dest3: 'drive',
  depth3: 0,
  source4: 'wheel',
  dest4: 'pan',
  depth4: 0,
} satisfies Partial<SynthPatch>;

const initial: SynthPatch = {
  ...synthDefaults,
  preset: 'init',
  a: 'sine',
  b: 'sine',
  filter: 'lowpass',
  kit: 'off',
  polyphony: 16,
  balance: 0,
  interval: 0,
  detune: 0,
  pitch: 0,
  spread: 0,
  fm: 0,
  ratio: 1,
  fmDecay: 0,
  noise: 0,
  noiseDecay: 0,
  sweep: 0,
  sweepTime: 80,
  cutoff: 15000,
  resonance: 0.707,
  filterAmount: 0,
  tracking: 0,
  attack: 4,
  decay: 350,
  sustain: 78,
  release: 180,
  rate: 5,
  vibrato: 0,
  tremolo: 0,
  sensitivity: 85,
  volume: -12,
};

// A worklet consumes patch values directly. Keep all factory descriptions
// in the host bundle so each AudioContext need not construct the library.
export const instrumentPresets = /*#__PURE__*/ factoryPresets(initial);
export function presetName(id?: string) {
  return instrumentPresets.find((p) => p.id === id)?.name ?? instrumentPresets[0].name;
}
export const instrumentName = (i: InstrumentState) =>
  i.sampler ? 'Sampler · ' + (i.sample?.name ?? 'Load sound') : presetName(i.patch.preset);
export const isKit = (i: InstrumentState) =>
  i.sampler ? i.sampler.mode === 'slices' && i.sampler.mapping === 'kit' : i.patch.kit !== 'off';
export function newInstrument(id?: string): InstrumentState {
  return { patch: { ...(instrumentPresets.find((p) => p.id === id) ?? instrumentPresets[0]).patch }, notes: [] };
}

// Cache immutable take metadata. Editing a note in the middle of a long
// sequence usually changes neither its end time nor expression budget.
type NoteSummary = { end: number; ordered: boolean; expressions: number; length: number };
const summaries = new WeakMap<readonly MidiNote[], NoteSummary>();
export function noteSummary(notes: readonly MidiNote[]) {
  const cached = summaries.get(notes);
  if (cached && cached.length === notes.length) return cached;
  let end = 0,
    expressions = 0,
    ordered = true,
    last = -1;
  for (const n of notes) {
    if (last > n.start) ordered = false;
    last = n.start;
    end = Math.max(end, n.start + n.duration);
    expressions += n.expression?.length ?? 0;
  }
  const summary = { end, expressions, ordered, length: notes.length };
  summaries.set(notes, summary);
  return summary;
}
// A manual chord adds parallel voices with the same start, duration
// and expression as the input. Carry a known summary across the fanout.
export function rememberVoicing(notes: MidiNote[], input: MidiNote[], width: number) {
  const known = summaries.get(input);
  if (known?.length === input.length)
    summaries.set(notes, { ...known, expressions: known.expressions * width, length: notes.length });
}
export function rememberReplacement(notes: MidiNote[], prev: readonly MidiNote[], old: MidiNote, note: MidiNote) {
  const { end, expressions, ordered } = noteSummary(prev);
  const nextEnd = note.start + note.duration;
  if (old.start + old.duration === end && nextEnd < end) return;
  summaries.set(notes, {
    ordered,
    length: notes.length,
    end: Math.max(end, nextEnd),
    expressions: expressions - (old.expression?.length ?? 0) + (note.expression?.length ?? 0),
  });
}
export function instrumentEnd(state?: InstrumentState, curves?: InstrumentCurves) {
  if (!state?.notes.length) return 0;
  const last = noteSummary(state.notes).end;
  if (state.sampler) return samplerEnd(state, curves, last);
  return last + extreme(curves?.['synth.release'], state.patch.release) / 1000;
}

export const midiFrequency = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const noteName = (pitch: number) => names[pitch % 12] + (Math.floor(pitch / 12) - 1);
export const blackKey = (pitch: number) => [1, 3, 6, 8, 10].includes(pitch % 12);
const drums35 = [
  'Bass drum',
  'Kick',
  'Rim',
  'Snare',
  'Clap',
  'Electric snare',
  'Low floor tom',
  'Closed hat',
  'High floor tom',
  'Pedal hat',
  'Low tom',
  'Open hat',
  'Low mid tom',
  'High mid tom',
  'Crash',
  'High tom',
  'Ride',
  'Chinese cymbal',
  'Ride bell',
  'Tambourine',
  'Splash',
  'Cowbell',
  'Crash 2',
  'Vibraslap',
  'Ride 2',
  'High bongo',
  'Low bongo',
  'Mute conga',
  'Open conga',
  'Low conga',
  'High timbale',
  'Low timbale',
  'High agogô',
  'Low agogô',
  'Cabasa',
  'Maracas',
  'Short whistle',
  'Long whistle',
  'Short güiro',
  'Long güiro',
  'Claves',
  'High block',
  'Low block',
  'Mute cuíca',
  'Open cuíca',
  'Mute triangle',
  'Open triangle',
];
export const percussionName = (pitch: number) => drums35[pitch - 35] ?? noteName(pitch);
