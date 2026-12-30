import { type Pulse, afterBeats, beatsBetween } from './tempo';
import type { AutomationParameter } from './automation';
import { LaneCursor } from './lanePlayback';
import type { Point, Strip, Track } from './model';
import type { MidiDevices, Melody } from './midiDevices';
import { colours, patterns, traditions, endings } from './progression';
import { drumStyles, bassStyles, cymbalChoices, ghostLevels, contours } from './sparksTypes';
import { noteName } from './instrument';

export const scaleTitles = {
  major: 'Major',
  minor: 'Natural minor',
  harmonic: 'Harmonic minor',
  dorian: 'Dorian',
  mixolydian: 'Mixolydian',
  lydian: 'Lydian',
  phrygian: 'Phrygian',
};
export const chordTitles = {
  diatonic: 'In key · Triads',
  diatonic7: 'In key · Sevenths',
  major: 'Major',
  minor: 'Minor',
  major7: 'Major 7',
  minor7: 'Minor 7',
  dominant: 'Dominant 7',
  sus2: 'Suspended 2',
  sus4: 'Suspended 4',
  diminished: 'Diminished',
  augmented: 'Augmented',
  add9: 'Add 9',
  fifth: 'Fifth',
  octaves: 'Octaves',
};

export const orderTitles = { forward: 'Forward', reverse: 'Reverse', alternate: 'Alternate', shuffle: 'Shuffle' };
export type MidiUnit = 'input' | 'sequence' | 'melody' | 'chords' | 'progression';
type Timing = AutomationParameter['timing'];
type Spec = Omit<AutomationParameter, 'key' | 'group' | 'value'> & {
  codes?: string[];
  initial?: number;
  offset?: number;
  parts?: NonNullable<Melody['part']>[];
};
const control = (label: string, min: number, max: number, unit = '', timing: Timing = 'step'): Spec => ({
  label,
  min,
  max,
  step: 1,
  unit,
  timing,
});
const choose = (label: string, values: Record<string, string>, timing: Timing = 'step'): Spec => ({
  ...control(label, 0, Object.keys(values).length - 1, '', timing),
  discrete: true,
  choices: Object.values(values),
  codes: Object.keys(values),
});
const power: Spec = { ...control('Enabled', 0, 1), toggle: true };
const seed: Spec = { ...control('Seed', 0, 0xffffffff, '', 'repeat'), discrete: true };
const common = {
  seed,
  enabled: power,
  gate: control('Gate', 5, 150, '%'),
  swing: control('Swing', 0, 75, '%'),
  transpose: control('Transpose', -36, 36, 'st'),
  velocity: control('Velocity', 1, 150, '%'),
};
const variation = (label: string, initial: number): Spec => ({ ...control(label, 0, 100, '%', 'repeat'), initial });
const melodySpecs: Record<string, Spec> = {
  ...common,
  root: { ...control('Tonic', 24, 96), discrete: true },
  scale: choose('Scale', scaleTitles),
  temperature: control('Temperature', 25, 170, '%', 'repeat'),
  density: { ...control('Density', 1, 5, '', 'repeat'), offset: 1 },
  contour: choose('Contour', contours, 'repeat'),
  span: { ...control('Range', 2, 13, 'degrees', 'repeat'), initial: 13 },
  motif: variation('Motif', 0),
  pull: variation('Chord pull', 0),
  bassStyle: choose('Bass style', bassStyles, 'repeat'),
  syncopation: variation('Offbeats', 50),
  passing: variation('Approach', 33),
  leaps: variation('Octaves', 18),
  drumStyle: choose('Groove', drumStyles, 'repeat'),
  cymbal: choose('Timekeeper', cymbalChoices, 'repeat'),
  ghosts: { ...choose('Ghost notes', ghostLevels, 'repeat'), initial: 2 },
  anchor: variation('Backbeat', 65),
  fill: variation('Fill', 30),
  feel: { ...control('Timing feel', 0, 100, '%'), initial: 70 },
};
// Some clock controls are shared with the step sequencer. Role filters
// belong to Sparks alone, even when both generators are on one track.
function forRoles(names: string[], ...parts: Spec['parts']) {
  for (const name of names) melodySpecs[name] = { ...melodySpecs[name], parts };
}
forRoles(['contour', 'span', 'motif', 'pull'], 'melody');
forRoles(['root', 'scale', 'transpose'], 'melody', 'bass');
forRoles(['bassStyle', 'passing', 'leaps'], 'bass');
forRoles(['anchor', 'cymbal', 'ghosts', 'fill', 'feel', 'drumStyle'], 'percussion');
forRoles(['syncopation'], 'bass', 'percussion');
const params: Record<MidiUnit, Record<string, Spec>> = {
  input: { recorded: { ...power, label: 'Play recorded MIDI', timing: 'note' } },
  sequence: { ...common, mode: choose('Order', orderTitles), variation: variation('Variation', 60) },
  melody: melodySpecs,
  chords: {
    enabled: { ...power, timing: 'note' },
    shape: choose('Shape', chordTitles, 'note'),
    key: {
      ...control('Key', 0, 11, '', 'note'),
      choices: Array.from({ length: 12 }, (_, i) => noteName(i + 60).slice(0, -1)),
      discrete: true,
    },
    scale: choose('Scale', scaleTitles, 'note'),
    inversion: { ...control('Inversion', -3, 3, '', 'note'), discrete: true },
    spread: { ...control('Spread', 0, 2, '', 'note'), choices: ['Close', 'Open', 'Wide'], discrete: true },
    level: control('Voice velocity', 1, 125, '%', 'note'),
  },
  progression: {
    seed,
    style: choose('Style', traditions, 'repeat'),
    ending: choose('Ending', endings, 'repeat'),
    tension: variation('Tension', 45),
    colour: choose('Voicing', colours, 'chord'),
    rhythm: choose('Rhythm', patterns, 'chord'),
    centre: control('Register', 43, 81, '', 'chord'),
    leading: control('Voice leading', 0, 100, '%', 'chord'),
    spread: { ...control('Spread', 0, 2, '', 'chord'), discrete: true },
    strum: control('Strum', -100, 100, 'ms', 'chord'),
    velocity: control('Velocity', 1, 127, '', 'chord'),
    gate: control('Gate', 5, 150, '%', 'chord'),
  },
};
const groups: Record<MidiUnit, string> = {
  input: 'MIDI input',
  sequence: 'Step sequencer',
  melody: 'Sparks',
  chords: 'Chord generator',
  progression: 'Progression',
};
type Info = { key: string; unit: MidiUnit; name: string; spec: Spec };
const catalog = new Map<string, Info>();
for (const unit of Object.keys(params) as MidiUnit[])
  for (const [name, spec] of Object.entries(params[unit])) {
    const key = unit === 'input' ? 'midi.recorded' : 'midi.' + unit + '.' + name;
    catalog.set(key, { key, unit, name, spec });
  }

function present(unit: MidiUnit, d: MidiDevices) {
  return unit === 'input' || (unit === 'progression' ? !!d?.chords : !!d?.[unit]);
}
export function midiRange(key: string, d: MidiDevices) {
  const info = catalog.get(key);
  if (info && present(info.unit, d)) return info.spec;
}
export function midiBaseValue(m: Melody, name: string, spec: Spec, raw: unknown) {
  if (raw != null) return spec.codes ? spec.codes.indexOf(String(raw)) : Number(raw) + (spec.offset ?? 0);
  if (name === 'recorded') return 1;
  if (m?.part === 'bass') {
    if (name === 'syncopation') return m.bassStyle === 'funk' ? 78 : 40;
    if (name === 'passing' && m.bassStyle === 'walk') return 80;
    if (name === 'leaps' && m.bassStyle === 'octave') return 80;
  }
  if (name === 'pull' && m?.guide) return 65;
  return spec.initial ?? 0;
}
export function midiParameters(d: MidiDevices, strip: Strip) {
  const result: AutomationParameter[] = [];
  const auto = d?.chords?.mode === 'progression';
  for (const { unit, key, name, spec } of catalog.values()) {
    if (!present(unit, d)) continue;
    const playing =
      unit === 'progression'
        ? auto
        : unit === 'chords' && auto
          ? ['key', 'scale', 'enabled'].includes(name)
          : !spec.parts || spec.parts.includes(d?.melody?.part ?? 'melody');
    if (!playing && !strip.curves[key]?.length && !strip.bypassed?.[key]?.length) continue;
    const source = unit === 'input' ? d : unit === 'progression' ? d?.chords?.progression : d?.[unit];
    const value = midiBaseValue(d?.melody, name, spec, source?.[name]);
    const { codes, parts, offset, initial, ...shape } = spec;
    result.push({
      ...shape,
      key,
      group: groups[unit] + (playing ? '' : ' (inactive)'),
      value,
      timing: unit === 'chords' && auto ? 'chord' : spec.timing,
    });
  }
  return result;
}
export function midiSetting(key: string, value: number) {
  const spec = catalog.get(key)?.spec;
  if (!spec) return;
  return spec.codes?.[value] ?? (spec.toggle ? !!value : Math.round(value) - (spec.offset ?? 0));
}
export function omitLanes(strip: Strip, prefix: string) {
  const keep = (keys: Record<string, Point[]>) =>
    Object.fromEntries(Object.entries(keys).filter(([k]) => !k.startsWith(prefix)));
  const curves = keep(strip.curves);
  const bypassed = strip.bypassed && keep(strip.bypassed);
  return { ...strip, curves, bypassed: bypassed && Object.keys(bypassed).length ? bypassed : undefined };
}

// Only MIDI curves participate in the note compiler cache. Faders,
// sampler, synth and FX edits never trigger pattern generation.
type Lane = Info & { points: Point[]; cursor: LaneCursor };
export type Lanes = Lane[] | undefined;
export type MidiMotion = Partial<Record<MidiUnit, Lane[]>>;
const subset = new WeakMap<Strip['curves'], MidiMotion>();
const none: MidiMotion = Object.freeze({});
export function midiMotion(curves?: Strip['curves']): MidiMotion {
  if (!curves) return none;
  const cached = subset.get(curves);
  if (cached) return cached;
  let next: MidiMotion;
  for (const k in curves) {
    if (!k.startsWith('midi.') || !curves[k].length) continue;
    const info = catalog.get(k);
    if (!info) continue;
    const groups = (next ??= {});
    (groups[info.unit] ??= []).push({ ...info, points: curves[k], cursor: new LaneCursor(curves[k]) });
  }
  subset.set(curves, next ?? none);
  return next ?? none;
}
export function sameLanes(a: Lanes, b: Lanes) {
  return (
    a === b || (!!a && a.length === b?.length && a.every((v, i) => v.key === b[i].key && v.points === b[i].points))
  );
}
// All readers, including the UI and agents, use the nominal grid to
// sample lanes. Wait for the shifted onset before advancing the readout.
// Otherwise an odd step at 75% swing displays the next value almost a
// whole step before that note is actually played.
export function midiClock(d: MidiDevices, unit: MidiUnit, bpm: Pulse, motion: Lanes) {
  const seq = unit === 'sequence' ? d?.sequence : undefined;
  const sparks = unit === 'melody' ? d?.melody : undefined;
  const clock = seq ?? sparks;
  const phrase =
    (unit === 'progression' || unit === 'chords') && d?.chords?.mode === 'progression'
      ? d.chords.progression
      : undefined;
  const start = clock?.start ?? phrase?.start ?? 0;
  const count = phrase?.degrees.length ?? seq?.count ?? sparks?.tokens.length ?? 1;
  const beats = phrase?.beats ?? 1;
  const division = clock?.division ?? 1;
  const limit = (clock?.repeats ?? phrase?.repeats ?? 1) * count;
  const swing = clock && motion?.find((l) => l.name === 'swing');
  function time(slot: number, repeat: boolean) {
    if (!clock && !phrase) return slot;
    const i = repeat ? Math.floor(slot / count) * count : slot;
    return afterBeats(bpm, start, (i * beats) / division);
  }
  function slotAt(seconds: number) {
    if (!clock && !phrase) return seconds;
    let i = Math.floor((beatsBetween(bpm, start, seconds) * division) / beats + 1e-8);
    if (i <= 0) return 0;
    if (i >= limit) return limit - 1;
    if (clock && division % 2 === 0 && i % 2) {
      const amount = swing ? Math.round(swing.cursor.read(time(i, false))) : clock.swing;
      if (seconds < afterBeats(bpm, start, (i + amount / 100) / division) - 1e-8) i--;
    }
    return i;
  }
  return { time, slotAt, count };
}

export function midiLatch(t: Track, key: string, bpm: Pulse, seconds: number) {
  const info = catalog.get(key);
  if (!info || !t.mix.curves[key]?.length) return;
  const motion = midiMotion(t.mix.curves)[info.unit];
  const clock = midiClock(t.midiDevices, info.unit, bpm, motion);
  const at = clock.time(clock.slotAt(seconds), info.spec.timing === 'repeat');
  const lane = motion.find((l) => l.key === key);
  return { at, value: Math.round(lane.cursor.read(at, !!(lane.spec.discrete || lane.spec.toggle))) };
}

export function sameMidi(a: MidiMotion, b: MidiMotion) {
  return (
    a === b ||
    (sameLanes(a?.input, b?.input) &&
      sameLanes(a?.sequence, b?.sequence) &&
      sameLanes(a?.melody, b?.melody) &&
      sameLanes(a?.chords, b?.chords) &&
      sameLanes(a?.progression, b?.progression))
  );
}
export function audible(device: { enabled: boolean }, lanes: Lanes) {
  return !!device && (device.enabled || lanes?.some((l) => l.name === 'enabled'));
}
export function sampleMidi<T>(dest: T, lanes: Lanes, time: number, repeat = false, part?: Melody['part']): T {
  if (!lanes) return dest;
  for (const l of lanes) {
    if (repeat !== (l.spec.timing === 'repeat') || (l.spec.parts && !l.spec.parts.includes(part ?? 'melody'))) continue;
    const value = l.cursor.read(time, !!(l.spec.discrete || l.spec.toggle));
    dest[l.name] = midiSetting(l.key, Math.round(value));
  }
  return dest;
}
export function activeChords(t: Track, time: number) {
  const c = t.midiDevices?.chords;
  if (!c || c.mode === 'progression') return c;
  const lanes = midiMotion(t.mix.curves).chords;
  return lanes ? sampleMidi({ ...c }, lanes, time) : c;
}
