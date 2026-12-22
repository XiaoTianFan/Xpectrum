// Instruments are self-contained. A project stores the actual synthesizer
// settings and note events, never external sound files or MIDI port IDs.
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
] as const;
export const filterModes = ['lowpass', 'bandpass', 'highpass', 'off'] as const;
export const kits = ['off', 'acoustic', 'electronic'] as const;
export type Waveform = (typeof waveforms)[number];
export type Kit = (typeof kits)[number];
export type FilterMode = (typeof filterModes)[number];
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
} as const;
export type SynthParameter = keyof typeof numeric;
export type SynthPatch = Record<SynthParameter, number> & {
  preset: string;
  a: Waveform;
  b: Waveform;
  filter: FilterMode;
  kit: Kit;
  polyphony: number;
};
export type InstrumentState = { patch: SynthPatch; notes: MidiNote[] };
export type InstrumentCurves = Readonly<Record<string, { time: number; value: number }[]>>;
export const instrumentAutomation = (Object.keys(numeric) as SynthParameter[]).map((key) => {
  const [label, min, max, step, unit] = numeric[key];
  return { key, id: `synth.${key}` as const, label, min, max, step, unit };
});

export type SynthSwitch = 'a' | 'b' | 'filter' | 'kit' | 'polyphony';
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

const initial: SynthPatch = {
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
type Preset = { id: string; name: string; group: string; patch: SynthPatch };
function sound(group: string) {
  return (id: string, name: string, patch: Partial<SynthPatch>): Preset => ({
    id,
    name,
    group,
    patch: { ...initial, ...patch, preset: id },
  });
}
const keys = sound('Keys'),
  strings = sound('Strings'),
  winds = sound('Winds & brass'),
  mallets = sound('Mallets & bells'),
  bass = sound('Bass'),
  leads = sound('Synth leads'),
  pads = sound('Pads & textures'),
  drums = sound('Percussion');
// Original recipes. Named for the timbre they approximate, not sampled
// from hardware or recordings. Each layer can be re-voiced in the panel.
export const instrumentPresets: Preset[] = [
  keys('grand', 'Concert piano', {
    a: 'piano',
    b: 'piano',
    balance: 36,
    detune: 3.8,
    spread: 56,
    fm: 0.16,
    ratio: 2.01,
    fmDecay: 450,
    noise: 6,
    noiseDecay: 28,
    attack: 1.5,
    decay: 5350,
    sustain: 2,
    release: 435,
    cutoff: 2050,
    filterAmount: 29,
    tracking: 68,
    sensitivity: 95,
    polyphony: 24,
    volume: -9,
  }),
  keys('felt', 'Felt piano', {
    a: 'piano',
    b: 'triangle',
    balance: 34,
    detune: -2.5,
    spread: 48,
    noise: 5,
    noiseDecay: 85,
    attack: 8,
    decay: 3800,
    sustain: 1,
    release: 570,
    cutoff: 1050,
    tracking: 65,
    filterAmount: 12,
    volume: -10,
  }),
  keys('tines', 'Electric tines', {
    b: 'triangle',
    balance: 16,
    interval: 12,
    detune: 6,
    fm: 2.1,
    ratio: 3.5,
    fmDecay: 1030,
    attack: 2,
    decay: 3750,
    sustain: 12,
    release: 580,
    tremolo: 28,
    rate: 4.2,
    spread: 58,
    cutoff: 8500,
  }),
  keys('wurl', 'Reed electric', {
    a: 'triangle',
    b: 'reed',
    balance: 33,
    detune: -4,
    fm: 1.3,
    ratio: 2,
    fmDecay: 850,
    attack: 3.5,
    decay: 3250,
    sustain: 3,
    release: 340,
    cutoff: 2200,
    filterAmount: 15,
    tremolo: 27,
    rate: 5.1,
    spread: 32,
  }),
  keys('drawbar', 'Drawbar organ', {
    a: 'organ',
    b: 'organ',
    interval: 12,
    balance: 26,
    detune: 2.5,
    spread: 64,
    attack: 5,
    release: 36,
    sustain: 92,
    tremolo: 18,
    vibrato: 3,
    rate: 6.3,
    noise: 5,
    noiseDecay: 14,
    sensitivity: 18,
  }),
  keys('pipe', 'Chapel pipes', {
    a: 'flute',
    b: 'organ',
    balance: 42,
    interval: -12,
    detune: -2,
    spread: 65,
    attack: 69,
    release: 425,
    sustain: 93,
    noise: 3,
    noiseDecay: 115,
    cutoff: 5100,
    sensitivity: 24,
  }),
  keys('clav', 'Clavichord', {
    a: 'string',
    b: 'pulse',
    balance: 13,
    detune: 7,
    attack: 1,
    decay: 1260,
    sustain: 1,
    release: 96,
    cutoff: 2800,
    filterAmount: 21,
    tracking: 65,
    noise: 9,
    noiseDecay: 25,
  }),
  strings('nylon', 'Nylon guitar', {
    a: 'string',
    b: 'triangle',
    balance: 27,
    detune: -2.1,
    fm: 0.11,
    ratio: 2.99,
    fmDecay: 170,
    attack: 2.5,
    decay: 2850,
    sustain: 1,
    release: 265,
    cutoff: 1450,
    tracking: 82,
    filterAmount: 29,
    noise: 14,
    noiseDecay: 28,
    volume: -9,
  }),
  strings('steel', 'Steel guitar', {
    a: 'string',
    b: 'string',
    balance: 40,
    detune: 5.5,
    fm: 0.19,
    ratio: 2.006,
    fmDecay: 350,
    noise: 22,
    noiseDecay: 35,
    attack: 1,
    decay: 3870,
    sustain: 0,
    release: 410,
    cutoff: 2250,
    tracking: 61,
    filterAmount: 31,
    spread: 56,
    volume: -9,
  }),
  strings('harp', 'Harp', {
    a: 'triangle',
    b: 'string',
    interval: 12,
    balance: 23,
    detune: -2.6,
    spread: 42,
    attack: 3,
    decay: 5400,
    sustain: 0,
    release: 1250,
    cutoff: 3100,
    tracking: 65,
    filterAmount: 19,
    fm: 0.26,
    ratio: 3.01,
    fmDecay: 850,
  }),
  strings('pizz', 'Pizzicato', {
    a: 'string',
    b: 'sine',
    balance: 22,
    interval: 12,
    detune: -8,
    attack: 1.5,
    decay: 620,
    sustain: 0,
    release: 125,
    noise: 15,
    noiseDecay: 43,
    cutoff: 1500,
    filterAmount: 21,
    tracking: 70,
  }),
  strings('solo', 'Solo violin', {
    a: 'bow',
    b: 'saw',
    balance: 21,
    detune: 2.3,
    attack: 67,
    decay: 530,
    sustain: 73,
    release: 198,
    noise: 7,
    noiseDecay: 0,
    cutoff: 4900,
    tracking: 42,
    filterAmount: 5,
    vibrato: 24,
    rate: 5.7,
  }),
  strings('ensemble', 'String section', {
    a: 'bow',
    b: 'bow',
    balance: 46,
    detune: -10.5,
    spread: 82,
    attack: 146,
    decay: 480,
    sustain: 82,
    release: 680,
    cutoff: 4150,
    tracking: 40,
    filterAmount: 5,
    vibrato: 10,
    rate: 4.7,
  }),
  winds('flute', 'Flute', {
    a: 'flute',
    b: 'sine',
    balance: 10,
    interval: 12,
    attack: 64,
    decay: 220,
    sustain: 78,
    release: 175,
    cutoff: 4800,
    noise: 14,
    noiseDecay: 0,
    vibrato: 14,
    rate: 5.2,
    sweep: -0.8,
    sweepTime: 68,
  }),
  winds('clarinet', 'Clarinet', {
    a: 'reed',
    b: 'square',
    balance: 18,
    attack: 40,
    decay: 310,
    sustain: 83,
    release: 140,
    cutoff: 2650,
    filterAmount: 8,
    tracking: 95,
    vibrato: 5,
    rate: 4.4,
  }),
  winds('sax', 'Tenor sax', {
    a: 'reed',
    b: 'bow',
    balance: 46,
    detune: 1.2,
    attack: 36,
    decay: 275,
    sustain: 68,
    release: 160,
    noise: 12,
    noiseDecay: 152,
    cutoff: 3200,
    tracking: 50,
    filterAmount: 17,
    sweep: -1.5,
    sweepTime: 72,
    vibrato: 16,
    rate: 5.4,
  }),
  winds('brass', 'Trumpet', {
    a: 'brass',
    b: 'saw',
    balance: 17,
    detune: 1.4,
    attack: 22,
    decay: 430,
    sustain: 80,
    release: 120,
    cutoff: 3600,
    filterAmount: 14,
    tracking: 80,
    noise: 8,
    noiseDecay: 88,
    sweep: -1.4,
    sweepTime: 51,
    vibrato: 8,
  }),
  winds('horn', 'Horn section', {
    a: 'brass',
    b: 'brass',
    balance: 44,
    detune: -6.8,
    spread: 62,
    attack: 74,
    decay: 410,
    sustain: 85,
    release: 360,
    cutoff: 2300,
    tracking: 54,
    filterAmount: 9,
    vibrato: 5,
    sweep: -0.6,
    sweepTime: 116,
  }),
  mallets('marimba', 'Marimba', {
    a: 'sine',
    b: 'triangle',
    balance: 12,
    interval: 24,
    fm: 1.1,
    ratio: 3,
    fmDecay: 80,
    attack: 1.5,
    decay: 1180,
    sustain: 0,
    release: 230,
    cutoff: 4100,
    noise: 8,
    noiseDecay: 33,
  }),
  mallets('vibes', 'Vibraphone', {
    a: 'sine',
    b: 'sine',
    balance: 9,
    interval: 24,
    detune: 5,
    fm: 1.23,
    ratio: 4.4,
    fmDecay: 265,
    attack: 2,
    decay: 5230,
    sustain: 1,
    release: 950,
    noise: 4,
    noiseDecay: 18,
    tremolo: 43,
    rate: 5.2,
    spread: 59,
  }),
  mallets('glass', 'Glass bells', {
    b: 'sine',
    balance: 16,
    interval: 19,
    detune: 16.1,
    spread: 78,
    fm: 3.6,
    ratio: 1.415,
    fmDecay: 3520,
    attack: 3,
    decay: 5270,
    sustain: 0,
    release: 1840,
    vibrato: 4,
    rate: 0.55,
  }),
  bass('upright', 'Upright bass', {
    a: 'string',
    b: 'sine',
    balance: 38,
    attack: 5,
    decay: 3280,
    sustain: 3,
    release: 254,
    cutoff: 760,
    filterAmount: 23,
    tracking: 81,
    noise: 21,
    noiseDecay: 58,
    sweep: 0.7,
    sweepTime: 132,
    volume: -7,
  }),
  bass('finger', 'Finger bass', {
    a: 'triangle',
    b: 'string',
    balance: 31,
    attack: 2,
    decay: 3200,
    sustain: 8,
    release: 146,
    cutoff: 620,
    filterAmount: 26,
    tracking: 68,
    noise: 8,
    noiseDecay: 15,
    resonance: 1.1,
    volume: -7,
  }),
  bass('sub', 'Sub bass', {
    a: 'sine',
    b: 'triangle',
    balance: 18,
    interval: 12,
    attack: 6,
    decay: 500,
    sustain: 70,
    release: 122,
    cutoff: 850,
    volume: -9,
  }),
  bass('acid', 'Resonant bass', {
    a: 'saw',
    b: 'square',
    balance: 28,
    interval: -12,
    attack: 2,
    decay: 430,
    sustain: 26,
    release: 118,
    cutoff: 240,
    resonance: 3.4,
    filterAmount: 43,
    tracking: 36,
    volume: -11,
  }),
  leads('stack', 'Stereo saw', {
    a: 'saw',
    b: 'saw',
    balance: 48,
    detune: 12,
    spread: 79,
    attack: 7,
    decay: 250,
    sustain: 80,
    release: 180,
    cutoff: 6200,
    filterAmount: 11,
    vibrato: 8,
  }),
  leads('chip', '8-bit pulse', {
    a: 'square',
    b: 'pulse',
    balance: 51,
    interval: 12,
    detune: -3,
    attack: 1,
    decay: 50,
    sustain: 94,
    release: 57,
    filter: 'off',
    sensitivity: 20,
    volume: -14,
  }),
  leads('phase', 'Phase lead', {
    a: 'sine',
    b: 'saw',
    balance: 26,
    fm: 3.1,
    ratio: 2.5,
    fmDecay: 780,
    detune: 6,
    spread: 36,
    attack: 20,
    decay: 420,
    sustain: 56,
    release: 227,
    cutoff: 5300,
    vibrato: 20,
  }),
  leads('pluck', 'Filter pluck', {
    a: 'saw',
    b: 'pulse',
    balance: 42,
    detune: 7,
    interval: 12,
    spread: 47,
    attack: 1,
    decay: 530,
    sustain: 5,
    release: 145,
    cutoff: 550,
    filterAmount: 51,
    resonance: 2.1,
  }),
  pads('dusk', 'Twilight pad', {
    a: 'triangle',
    b: 'saw',
    balance: 56,
    detune: 9.2,
    spread: 94,
    attack: 610,
    decay: 930,
    sustain: 76,
    release: 2030,
    cutoff: 1800,
    filterAmount: 14,
    rate: 0.27,
    tremolo: 20,
    vibrato: 11,
  }),
  pads('space', 'Orbit choir', {
    a: 'flute',
    b: 'bow',
    balance: 35,
    interval: 12,
    detune: 5.9,
    spread: 81,
    attack: 580,
    decay: 1530,
    sustain: 61,
    release: 3010,
    cutoff: 970,
    filter: 'bandpass',
    resonance: 0.61,
    tracking: 68,
    rate: 0.42,
    vibrato: 24,
    tremolo: 32,
    volume: -5,
  }),
  pads('film', 'Tape strings', {
    a: 'bow',
    b: 'saw',
    balance: 28,
    detune: -15,
    spread: 65,
    attack: 230,
    decay: 730,
    sustain: 70,
    release: 995,
    cutoff: 1670,
    filterAmount: 8,
    rate: 0.77,
    tremolo: 19,
    vibrato: 20,
    noise: 4,
  }),
  drums('studio', 'Studio kit', {
    kit: 'acoustic',
    attack: 0.5,
    sustain: 0,
    decay: 1000,
    release: 115,
    cutoff: 16500,
    noise: 50,
    fm: 1,
    spread: 31,
    volume: -9,
  }),
  drums('circuit', 'Circuit kit', {
    kit: 'electronic',
    attack: 0.5,
    sustain: 0,
    decay: 1000,
    release: 140,
    cutoff: 19500,
    noise: 50,
    fm: 1,
    spread: 20,
    volume: -8,
  }),
  keys('init', 'Initial sine', {}),
];
export function presetName(id?: string) {
  return instrumentPresets.find((p) => p.id === id)?.name ?? instrumentPresets[0].name;
}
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
  let release = state.patch.release;
  for (const p of curves?.['synth.release'] ?? []) release = Math.max(release, p.value);
  return last + release / 1000;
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
