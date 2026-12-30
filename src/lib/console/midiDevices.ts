import { type Pulse, afterBeats, beatAt, beatsBetween, timeAt, pulse } from './tempo';
// The project owns the inputs, including a snapshot of a neural phrase.
// Render plans only see ordinary notes. No random draws, model evaluation
// or chord expansion on the audio thread or in an offline render block.
import { repeatGenerator } from './sparks';
import { varySequence } from './variation';
import { isKit } from './instrument';
import {
  midiBaseValue,
  midiMotion,
  sameMidi,
  sampleMidi,
  sameLanes,
  audible,
  type Lanes,
  type MidiMotion,
} from './midiLanes';
import { padPitch, type SamplerPatch } from './sampler';
import { drumPitches, type SparksOptions } from './sparksTypes';
import { changedSpan, spliceItems } from './arrayEdit';
import { type InstrumentState, type MidiNote, noteSummary, rememberReplacement, rememberVoicing } from './instrument';
import { clamp, maxTime, type Project, type Track } from './model';

import { randomSequence, scalePitch, nearestDegree, type Scale } from './tonality';
export { scales, randomSequence, scalePitch, nearestDegree, type Scale } from './tonality';
import {
  composeDegrees,
  progressionEnd,
  progressionNotes,
  progressionVoicings,
  type Progression,
  type ProgressionStep,
} from './progression';
export const chordIntervals = {
  diatonic: [0, 2, 4],
  diatonic7: [0, 2, 4, 6],
  major: [0, 4, 7],
  minor: [0, 3, 7],
  major7: [0, 4, 7, 11],
  minor7: [0, 3, 7, 10],
  dominant: [0, 4, 7, 10],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  diminished: [0, 3, 6],
  augmented: [0, 4, 8],
  add9: [0, 4, 7, 14],
  fifth: [0, 7],
  octaves: [0, 12],
} as const;
export type Chords = {
  mode?: 'manual' | 'progression';
  progression?: Progression;
  enabled: boolean;
  shape: keyof typeof chordIntervals;
  key: number;
  scale: Scale;
  inversion: number;
  spread: number;
  level: number;
};
export type Clock = {
  enabled: boolean;
  start: number; // seconds on the absolute project timeline
  division: number; // slots per quarter note
  repeats: number;
  gate: number;
  swing: number;
  transpose: number;
  velocity: number;
  seed: number;
};
export type Step = { pitch: number; velocity: number; chance: number; length: number };
export type Sequencer = Clock & {
  preset?: keyof typeof starterNames;
  variation?: number;
  origin?: { steps: Step[][]; seed: number };
  count: number;
  steps: Step[][];
  muted?: number[];
  mode: 'forward' | 'reverse' | 'alternate' | 'shuffle';
};
export type Melody = Clock &
  SparksOptions & {
    root: number;
    scale: Scale;
    temperature: number;
    density: number;
    prompt: 'fresh' | 'recorded' | 'sequence';
    tokens: number[];
  };
export type MidiDevices = {
  recorded: boolean;
  sequence?: Sequencer;
  melody?: Melody;
  chords?: Chords;
};
export const midiDefault: MidiDevices = { recorded: true };
export const chordDefault: Chords = {
  enabled: true,
  shape: 'major',
  key: 0,
  scale: 'major',
  inversion: 0,
  spread: 0,
  level: 80,
};
const clockDefault: Clock = {
  enabled: true,
  start: 0,
  division: 4,
  repeats: 2,
  gate: 85,
  swing: 0,
  transpose: 0,
  velocity: 100,
  seed: 7351,
};
export const melodyDefault: Melody = {
  ...clockDefault,
  division: 2,
  root: 60,
  scale: 'major',
  temperature: 95,
  density: 2,
  prompt: 'fresh',
  tokens: Array(16).fill(0),
};
export const sequenceDefault: Sequencer = {
  ...clockDefault,
  mode: 'forward',
  count: 16,
  steps: [],
};
export const grids: Record<number, string> = { 1: '1/4', 2: '1/8', 3: '1/8 T', 4: '1/16', 6: '1/16 T', 8: '1/32' };
export const starterNames = {
  pulse: 'Pulse',
  arp: 'Glass arpeggio',
  bass: 'Syncopated bass',
  progression: 'Four chords',
  kit: 'Backbeat',
  blank: 'Empty',
};
export function starterSequence(kind: keyof typeof starterNames): Sequencer {
  const steps: Step[][] = Array.from({ length: 16 }, () => []);
  function hit(i: number, pitch: number, velocity: number, length = 1, chance = 100) {
    steps[i].push({ pitch, velocity, length, chance });
  }
  switch (kind) {
    case 'pulse':
      for (let i = 0; i < 16; i += 2) hit(i, 60, i % 4 ? 74 : 106);
      break;
    case 'arp':
      [60, 64, 67, 71, 62, 65, 69, 72, 59, 62, 67, 74, 57, 60, 64, 71].forEach((p, i) =>
        hit(i, p, [108, 68, 89, 74][i % 4]),
      );
      break;
    case 'bass':
      for (const [i, p, len] of [
        [0, 36, 3],
        [3, 43, 1],
        [5, 48, 1],
        [6, 43, 2],
        [8, 41, 3],
        [11, 43, 2],
        [14, 34, 1],
        [15, 35, 1],
      ])
        hit(i, p, i % 4 ? 87 : 110, len);
      break;
    case 'progression':
      [60, 55, 57, 53].forEach((p, i) => hit(4 * i, p, 90, 4));
      break;
    case 'kit':
      for (let i = 0; i < 16; i += 2) hit(i, i === 14 ? 46 : 42, i % 4 ? 63 : 82);
      for (const i of [0, 7, 10]) hit(i, 36, 110);
      for (const i of [4, 12]) hit(i, 38, 102);
      hit(15, 38, 45, 1, 50);
      break;
  }
  return { ...sequenceDefault, steps, preset: kind };
}

// Diatonic chords use the nearest scale degree and preserve accidentals
// on the incoming voice. Fixed shapes transpose every interval chromatically.
function chordShape(pitch: number, c: Chords) {
  const inKey = c.shape === 'diatonic' || c.shape === 'diatonic7';
  const degree = inKey ? nearestDegree(pitch, c.key, c.scale) : 0;
  const notes = chordIntervals[c.shape].map((step, i) => ({
    pitch: !i || !inKey ? pitch + step : scalePitch(c.key, c.scale, degree + step),
    root: i === 0,
  }));
  // Invert both ways, preserving the voice accent when it changes octaves.
  for (let i = 0; i < Math.abs(c.inversion); i++) {
    if (c.inversion > 0) {
      const voice = notes.shift();
      do voice.pitch += 12;
      while (voice.pitch <= notes.at(-1).pitch);
      notes.push(voice);
    } else {
      const voice = notes.pop();
      do voice.pitch -= 12;
      while (voice.pitch >= notes[0].pitch);
      notes.unshift(voice);
    }
  }
  const used = new Set<number>();
  return notes
    .map((n, i) => {
      const shift = c.spread === 1 && i % 2 ? 12 : c.spread === 2 ? i * 12 : 0;
      let p = n.pitch + shift;
      while (p > 127) p -= 12;
      while (p < 0) p += 12;
      if (used.has(p)) {
        let distance = 12;
        while (true) {
          if (p - distance >= 0 && !used.has(p - distance)) {
            p -= distance;
            break;
          }
          if (p + distance <= 127 && !used.has(p + distance)) {
            p += distance;
            break;
          }
          distance += 12;
        }
      }
      used.add(p);
      return { ...n, pitch: p };
    })
    .sort((a, b) => a.pitch - b.pitch);
}

function accent(velocity: number, c: Chords) {
  return clamp(Math.round((velocity * c.level) / 100), 1, 127);
}

export function chordVoices(pitch: number, velocity: number, c: Chords) {
  if (!c?.enabled || c.mode === 'progression') return [{ pitch, velocity }];
  const extra = accent(velocity, c);
  return chordShape(pitch, c).map((n) => ({ pitch: n.pitch, velocity: n.root ? velocity : extra }));
}

type Tempo = Pick<Project, 'bpm' | 'beats' | 'tempo'>;
export function stepTime(clock: Clock, i: number, bpm: Pulse) {
  const offbeat = clock.division % 2 === 0 && i % 2 === 1;
  return afterBeats(bpm, clock.start, (i + (offbeat ? clock.swing / 100 : 0)) / clock.division);
}
const nominal = (clock: Clock, i: number, bpm: Pulse) => afterBeats(bpm, clock.start, i / clock.division);
export function currentStep(clock: Clock, time: number, bpm: Pulse, count: number, lanes?: Lanes) {
  let index = Math.floor(beatsBetween(bpm, clock.start, time) * clock.division + 1e-8);
  const settings = lanes ? sampleMidi({ ...clock }, lanes, nominal(clock, index, bpm)) : clock;
  if (index % 2 === 1 && time < stepTime(settings, index, bpm) - 1e-8) {
    index--;
    if (lanes) sampleMidi(settings, lanes, nominal(clock, index, bpm));
  }
  if (index < 0 || index >= clock.repeats * count || (lanes && !settings.enabled)) return -1;
  if (!('mode' in clock)) return index % count;
  if (lanes) sampleMidi(settings, lanes, nominal(clock, index - (index % count), bpm), true);
  return stepOrder(clock as Sequencer, (settings as Sequencer).mode, settings.seed)[index];
}
function hit(
  notes: MidiNote[],
  id: string,
  clock: Clock,
  bpm: Pulse,
  i: number,
  steps: number,
  pitch: number,
  velocity: number,
  delay = 0,
) {
  const grid = stepTime(clock, i, bpm);
  const start =
    delay && (i || delay > 0) ? grid + delay * Math.abs(stepTime(clock, i + Math.sign(delay), bpm) - grid) : grid;
  if (start >= maxTime) return;
  const span = stepTime(clock, i + steps, bpm) - start;
  notes.push({
    id,
    start,
    duration: Math.min(maxTime - start, (span * clock.gate) / 100),
    pitch: clamp(pitch + clock.transpose, 0, 127),
    velocity: clamp(Math.round((velocity * clock.velocity) / 100), 1, 127),
  });
}
// The same order drives note scheduling and the moving play indicator.
// Random skips never shift the order or change the timing of other hits.
const orders = new WeakMap<Sequencer, Map<string | number, Uint8Array>>();
function stepOrder(s: Sequencer, mode = s.mode, seed = s.seed) {
  const key = mode === 'shuffle' ? seed : mode;
  let byMode = orders.get(s);
  if (!byMode) orders.set(s, (byMode = new Map()));
  const cached = byMode.get(key);
  if (cached) return cached;
  const result = new Uint8Array(s.count * s.repeats);
  const order = Array.from({ length: s.count }, (_, i) => i);
  const rng = randomSequence(seed);
  if (mode === 'reverse') order.reverse();
  for (let repeat = 0; repeat < s.repeats; repeat++) {
    if (mode === 'shuffle')
      for (let i = s.count - 1; i >= 1; i--) {
        const j = Math.floor(rng() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    if (mode === 'alternate' && repeat) order.reverse();
    result.set(order, repeat * s.count);
  }
  if (byMode.size >= 64) byMode.delete(byMode.keys().next().value);
  byMode.set(key, result);
  return result;
}
export function sequenceNotes(s: Sequencer, bpm: Pulse, lanes?: Lanes, drums = false, pads?: SamplerPatch) {
  const notes: MidiNote[] = [];
  let order = stepOrder(s);
  const muted = new Set(s.muted);
  const clock = lanes ? { ...s } : s;
  let steps = s.steps;
  const variants = lanes?.some((l) => l.spec.timing === 'repeat') ? new Map<number, Step[][]>() : undefined;
  for (let slot = 0; slot < order.length; slot++) {
    if (lanes) {
      const time = nominal(s, slot, bpm);
      if (variants && slot % s.count === 0) {
        sampleMidi(clock, lanes, time, true);
        const amount = clock.variation ?? 60;
        const key = clock.seed * 101 + amount;
        // Soloing an unchanged seed preserves the user's edited grid.
        // Variation by itself can also introduce a new pattern from the
        // original grid. A changed seed drives shuffle and chance too.
        steps = variants.get(key);
        if (!steps) {
          const changed = clock.seed !== s.seed;
          const seed = changed || (s.origin && s.origin.seed !== s.seed) ? clock.seed : (s.seed ^ 0x9e3779b1) >>> 0;
          steps =
            !changed && amount === (s.variation ?? 60) ? s.steps : varySequence(s, seed, amount, drums, pads).steps;
          variants.set(key, steps);
        }
      }
      sampleMidi(clock, lanes, time);
      if (!clock.enabled) continue;
      order = stepOrder(s, clock.mode, clock.seed);
    }
    const index = order[slot];
    if (muted.has(index)) continue;
    for (const step of steps[index] ?? []) {
      if (
        step.chance < 100 &&
        randomSequence(clock.seed ^ Math.imul(slot + 1, 0x9e3779b1) ^ step.pitch)() * 100 >= step.chance
      )
        continue;
      hit(notes, 'step-' + slot + '-' + step.pitch, clock, bpm, slot, step.length, step.pitch, step.velocity);
    }
  }
  return notes;
}
// Reuse generated phrases when the same settings recur. The model is
// evaluated once per distinct repeat, never per note or render quantum.
const variants = new WeakMap<
  Melody,
  {
    source: unknown;
    bpm: Pulse;
    beats: number;
    make: ReturnType<typeof repeatGenerator>;
    results: Map<string, Melody>;
  }
>();
function phraseAt(base: Melody, bpm: Pulse, beats: number, time: number, lanes: Lanes, track?: Track) {
  // A first point at the existing setting must preserve the actual
  // stored phrase, including legacy tokens and a subsequently edited
  // prompt. Only regenerate when a structural control differs.
  let changed = false;
  for (const l of lanes) {
    if (l.spec.timing !== 'repeat' || (l.spec.parts && !l.spec.parts.includes(base.part ?? 'melody'))) continue;
    if (Math.round(l.cursor.read(time, !!l.spec.discrete)) !== midiBaseValue(base, l.name, l.spec, base[l.name])) {
      changed = true;
      break;
    }
  }
  if (!changed) return base;
  const source =
    base.prompt === 'sequence'
      ? track?.midiDevices?.sequence
      : base.prompt === 'recorded'
        ? track?.instrument.notes
        : undefined;
  let cache = variants.get(base);
  if (!cache || cache.source !== source || cache.bpm !== bpm || cache.beats !== beats) {
    const prompt = !source ? [] : Array.isArray(source) ? source : sequenceNotes({ ...source, repeats: 1 }, bpm);
    cache = { source, bpm, beats, make: repeatGenerator(base, bpm, beats, prompt), results: new Map() };
    variants.set(base, cache);
  }
  const updates = sampleMidi({} as Partial<Melody>, lanes, time, true, base.part);
  const settings = { ...base, ...updates };
  const key = JSON.stringify(updates);
  let result = cache.results.get(key);
  if (!result) {
    result = cache.make(settings);
    // A temperature sweep can visit 146 distinct settings. Retain
    // those small token sequences across adjacent passes. Groove entries
    // contain many more events and have a separate inference cache.
    if (cache.results.size >= (base.part === 'percussion' ? 48 : 160))
      cache.results.delete(cache.results.keys().next().value);
    cache.results.set(key, result);
  }
  return result;
}
// The miniature graph uses the same repeat and step decisions as
// playback. Preserve slots even through disabled sections and rests.
export function sparksDisplay(track: Track, tempo: Tempo, repeat: number) {
  const bpm = pulse(tempo),
    beats = tempo.beats;
  const base = track.midiDevices.melody;
  const lanes = midiMotion(track.mix.curves).melody;
  const offset = repeat * base.tokens.length;
  const phrase = lanes ? phraseAt(base, bpm, beats, nominal(base, offset, bpm), lanes, track) : base;
  const m = lanes ? { ...phrase } : phrase;
  const pitches = phrase.tokens.map((token, i) => {
    if (token < 2) return;
    if (lanes) sampleMidi(m, lanes, nominal(base, offset + i, bpm), false, base.part);
    return clamp(scalePitch(m.root, m.scale, token - 9) + m.transpose, 0, 127);
  });
  return { phrase, pitches };
}

export function melodyNotes(m: Melody, tempo: Tempo, pads?: SamplerPatch, lanes?: Lanes, track?: Track) {
  const bpm = pulse(tempo),
    beats = tempo.beats;
  // Preserve the pitched transpose setting across role changes without
  // rerouting fixed kit notes or playing past the last available slice.
  const base = m;
  const generate = lanes?.some(
    (l) => l.spec.timing === 'repeat' && (!l.spec.parts || l.spec.parts.includes(m.part ?? 'melody')),
  );
  const unpitched = m.part === 'percussion' && m.transpose;
  if (lanes || unpitched) m = { ...base, ...(unpitched && { transpose: 0 }) };
  const notes: MidiNote[] = [];
  for (let i = 0; i < m.tokens.length * m.repeats; i++) {
    const idx = i % m.tokens.length;
    if (lanes) {
      const at = nominal(base, i, bpm);
      if (generate && !idx) m = { ...phraseAt(base, bpm, beats, at, lanes, track), ...(unpitched && { transpose: 0 }) };
      sampleMidi(m, lanes, at, false, base.part);
      if (!m.enabled) continue;
    }
    if (m.part === 'percussion') {
      const hits = m.groove?.[idx] ?? [];
      for (const h of hits) {
        // If several kit parts share a pad, don't double-trigger or
        // unexpectedly choke the same sample on the same step.
        if (
          pads &&
          pads.slices.length < drumPitches.length &&
          hits.some(
            (other) =>
              (other.velocity > h.velocity || (other.velocity === h.velocity && other.voice < h.voice)) &&
              (other.voice - h.voice) % pads.slices.length === 0,
          )
        )
          continue;
        hit(
          notes,
          'drum-' + i + '-' + h.voice,
          m,
          bpm,
          i,
          1,
          pads ? padPitch(pads, h.voice % pads.slices.length) : drumPitches[h.voice],
          h.velocity,
          (h.delay * (m.feel ?? 70)) / 100,
        );
      }
      continue;
    }
    const token = m.tokens[idx];
    if (token < 2) continue;
    let steps = 1;
    while (m.tokens[idx + steps] === 1) steps++;
    const velocity = m.accents?.[idx] ?? (i % (m.division * beats) === 0 ? 107 : i % m.division === 0 ? 94 : 80);
    hit(notes, 'melody-' + i, m, bpm, i, steps, scalePitch(m.root, m.scale, token - 9), velocity);
  }
  return m.part === 'percussion' ? notes.sort((a, b) => a.start - b.start) : notes;
}
export function patternEnd(devices: MidiDevices, bpm: Pulse, motion?: MidiMotion) {
  if (!devices) return 0;
  const { sequence, melody } = devices;
  return Math.min(
    maxTime,
    Math.max(
      audible(sequence, motion?.sequence) ? stepTime(sequence, sequence.count * sequence.repeats, bpm) : 0,
      progressionEnd(devices.chords, bpm, !!motion?.chords?.some((l) => l.name === 'enabled')),
      audible(melody, motion?.melody) ? stepTime(melody, melody.tokens.length * melody.repeats, bpm) : 0,
    ),
  );
}

const empty: MidiNote[] = [];
// Undo retains inputs for many gestures. Retaining every derived voicing
// too would keep hundreds of thousands of notes alive per channel. A
// visible timeline, session plan or export owns its current output. Older
// harmonies can be reclaimed and deterministically rebuilt on demand.
type Collection = {
  seqMapping: number;
  motion: MidiMotion;
  prompt: unknown;
  mapping: number;
  inputs: MidiNote[];
  output: WeakRef<MidiNote[]>;
  bpm: Pulse;
  beats: number;
};
const rendered = new WeakMap<MidiDevices, Collection>();
const harmonies = new WeakMap<Chords, WeakRef<MidiNote[]>>();
const sources = new WeakMap<MidiNote[], MidiNote[]>();

type ProgressionPlayback = {
  bpm: Pulse;
  chords?: Lanes;
  progression?: Lanes;
  voices: ProgressionStep[];
  steps?: Chords[];
};
const progressions = new WeakMap<Chords, ProgressionPlayback>();
export function progressionPlayback(c: Chords, bpm: Pulse, motion: MidiMotion): ProgressionPlayback {
  const { chords, progression } = motion;
  if (!chords && !progression) return { bpm, voices: progressionVoicings(c) };
  const previous = progressions.get(c);
  if (
    previous &&
    previous.bpm === bpm &&
    sameLanes(chords, previous.chords) &&
    sameLanes(progression, previous.progression)
  )
    return previous;
  const p = c.progression;
  const play: Chords[] = [];
  let basis = p;
  const structural = progression?.some((l) => l.spec.timing === 'repeat');
  let pitch = false;
  for (let i = 0; i < p.degrees.length * p.repeats; i++) {
    const time = afterBeats(bpm, p.start, i * p.beats);
    const ch = sampleMidi({ ...c }, chords, time);
    if (structural && i % p.degrees.length === 0) {
      basis = sampleMidi({ ...p }, progression, time, true);
      if (basis.seed !== p.seed || basis.style !== p.style || basis.ending !== p.ending || basis.tension !== p.tension)
        basis.degrees = composeDegrees(basis, ch.scale);
    }
    ch.progression = sampleMidi({ ...basis }, progression, time);
    const v = ch.progression;
    pitch ||=
      ch.key !== c.key ||
      ch.scale !== c.scale ||
      v.degrees !== p.degrees ||
      v.colour !== p.colour ||
      v.centre !== p.centre ||
      v.leading !== p.leading ||
      v.spread !== p.spread;
    play.push(ch);
  }
  const result = { bpm, chords, progression, steps: play, voices: progressionVoicings(c, pitch ? play : undefined) };
  progressions.set(c, result);
  return result;
}
function playProgression(c: Chords, bpm: Pulse, motion: MidiMotion) {
  const { steps, voices } = progressionPlayback(c, bpm, motion);
  return progressionNotes(c, bpm, steps, voices);
}

function movingHarmony(notes: MidiNote[], c: Chords, lanes: Lanes) {
  const settings = { ...c },
    out: MidiNote[] = [];
  const shapes = new Map<string, ReturnType<typeof chordShape>[]>();
  let lookup: ReturnType<typeof chordShape>[];
  let last = -1;
  for (const n of notes) {
    if (n.start !== last) {
      last = n.start;
      const { shape, scale, key, inversion, spread } = settings;
      sampleMidi(settings, lanes, last);
      if (
        !lookup ||
        settings.shape !== shape ||
        settings.scale !== scale ||
        settings.key !== key ||
        settings.inversion !== inversion ||
        settings.spread !== spread
      ) {
        const id = [settings.shape, settings.scale, settings.key, settings.inversion, settings.spread].join('/');
        lookup = shapes.get(id);
        if (!lookup) {
          if (shapes.size >= 64) shapes.clear();
          shapes.set(id, (lookup = []));
        }
      }
    }
    if (!settings.enabled) {
      out.push(n);
      continue;
    }
    const shape = (lookup[n.pitch] ??= chordShape(n.pitch, settings));
    for (let i = 0; i < shape.length; i++) {
      const { pitch, root } = shape[i];
      const velocity = root ? n.velocity : accent(n.velocity, settings);
      if (!i && pitch === n.pitch && velocity === n.velocity) out.push(n);
      else out.push({ ...n, id: i ? n.id + '-v' + i : n.id, pitch, velocity });
    }
  }
  sources.set(out, notes);
  return out;
}
function harmony(notes: MidiNote[], chords: Chords, lanes?: Lanes) {
  if (lanes && chords && chords.mode !== 'progression' && notes.length) return movingHarmony(notes, chords, lanes);
  if (!chords?.enabled || chords.mode === 'progression' || !notes.length) return notes;
  const prev = harmonies.get(chords)?.deref();
  const source = prev && sources.get(prev);
  if (source === notes) return prev;
  // One note edit changes exactly one fixed-size group. Reuse the rest
  // by reference so the worklet receives only that group, even on undo.
  const { start, tail } = source ? changedSpan(source, notes) : { start: 0, tail: 0 };
  const width = chordIntervals[chords.shape].length;
  const patch = new Array<MidiNote>((notes.length - start - tail) * width);
  const shapes: ReturnType<typeof chordShape>[] = [];
  let dst = 0;
  for (let i = start; i < notes.length - tail; i++) {
    const n = notes[i];
    const shape = (shapes[n.pitch] ??= chordShape(n.pitch, chords));
    const extra = accent(n.velocity, chords);
    for (let v = 0; v < width; v++) {
      const tone = shape[v];
      const velocity = tone.root ? n.velocity : extra;
      if (!v && n.pitch === tone.pitch && n.velocity === velocity) {
        patch[dst++] = n;
        continue;
      }
      const out: MidiNote = {
        id: v ? n.id + '-v' + v : n.id,
        start: n.start,
        duration: n.duration,
        pitch: tone.pitch,
        velocity,
      };
      if (n.expression) out.expression = n.expression;
      patch[dst++] = out;
    }
  }
  const output = start || tail ? spliceItems(prev, start * width, prev.length - tail * width, patch) : patch;
  harmonies.set(chords, new WeakRef(output));
  rememberVoicing(output, notes, width);
  sources.set(output, notes);
  return output;
}

// Device edits and live recording can invalidate different parts of the
// same performance. Keep the three generated parts independent, and give
// them the lifetime of the audible notes, never the undo history.
type Generator = Sequencer | Melody | Chords;
type Phrase = {
  bpm: Pulse;
  beats: number;
  mapping: number;
  output: WeakRef<MidiNote[]>;
  lanes?: Lanes;
  additional?: Lanes;
  prompt?: unknown;
};
const phrases = new WeakMap<Generator, Phrase>();
const layersOf = new WeakMap<MidiNote[], MidiNote[][]>();
function phrase(
  device: Generator,
  bpm: Pulse,
  beats: number,
  mapping: number,
  make: () => MidiNote[],
  lanes?: Lanes,
  additional?: Lanes,
  prompt?: unknown,
) {
  if (!audible(device, lanes)) return empty;
  const saved = phrases.get(device);
  if (
    saved &&
    saved.bpm === bpm &&
    saved.beats === beats &&
    saved.mapping === mapping &&
    saved.prompt === prompt &&
    sameLanes(saved.lanes, lanes) &&
    sameLanes(saved.additional, additional)
  ) {
    const notes = saved.output.deref();
    if (notes) return notes;
  }
  const notes = make();
  phrases.set(device, { bpm, beats, mapping, lanes, additional, prompt, output: new WeakRef(notes) });
  return notes;
}
function firstAt(notes: MidiNote[], time: number) {
  let lo = 0,
    hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (notes[mid].start < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
// Raw notes precede generated events at a tie. Preserve their original
// order, even for imports with simultaneous onsets or reversed strums.
function combine(inputs: MidiNote[], parts: MidiNote[][], previous?: Collection) {
  const voices = parts.filter((a) => a.length);
  if (!voices.length) return inputs;
  if (!inputs.length && voices.length === 1) return voices[0];
  const raw = previous?.inputs;
  if (raw && raw !== inputs && raw.length === inputs.length) {
    const sounding = previous.output.deref();
    const prior = sounding && (sources.get(sounding) ?? sounding);
    const layers = prior && layersOf.get(prior);
    if (layers?.length === voices.length && voices.every((a, i) => layers[i] === a)) {
      const { start, tail } = changedSpan(raw, inputs);
      const old = raw[start],
        note = inputs[start];
      if (start + tail + 1 === raw.length && old.start === note.start && noteSummary(raw).ordered) {
        let at = start;
        for (const notes of voices) at += firstAt(notes, note.start);
        const merged = spliceItems(prior, at, at + 1, [note]);
        rememberReplacement(merged, prior, old, note);
        layersOf.set(merged, voices);
        return merged;
      }
    }
  }
  const merged = inputs.concat(...voices).sort((a, b) => a.start - b.start);
  layersOf.set(merged, voices);
  return merged;
}

// A track may automate recorded MIDI with no generator device installed.
// Memoize by immutable gate and take, never by a shared default device.
// Returning the same array also keeps external store selectors stable.
const takes = new WeakMap<object, WeakMap<MidiNote[], WeakRef<MidiNote[]>>>();
function gatedTake(raw: MidiNote[], input: Lanes) {
  const { points, cursor } = input[0];
  if (!raw.length || points.length === 1) return points[0].value ? raw : empty;
  let cache = takes.get(points);
  if (!cache) takes.set(points, (cache = new WeakMap()));
  const saved = cache.get(raw)?.deref();
  if (saved) return saved;
  const notes = raw.filter((n) => cursor.read(n.start, true) > 0);
  const filtered = !notes.length ? empty : notes.length === raw.length ? raw : notes;
  cache.set(raw, new WeakRef(filtered));
  return filtered;
}
export function performedNotes(track: Track, tempo: Tempo) {
  const raw = track.instrument?.notes ?? empty;
  const d = track.midiDevices ?? midiDefault;
  const motion = midiMotion(track.mix?.curves);
  if (
    !motion.input &&
    d.recorded &&
    !audible(d.sequence, motion.sequence) &&
    !audible(d.melody, motion.melody) &&
    !audible(d.chords, motion.chords)
  )
    return raw;
  const previous = rendered.get(d);
  const inputs = motion.input ? gatedTake(raw, motion.input) : d.recorded ? raw : empty;
  if (d === midiDefault) return inputs;
  // Mapping affects generated drum hits and step variation, not pitched
  // notes or stored grids. A new prompt only matters during generation.
  const sampler = track.instrument?.sampler;
  const pads = sampler?.mode === 'slices' ? sampler : undefined;
  const drums = d.melody?.part === 'percussion';
  const vary = motion.sequence?.some((l) => l.spec.timing === 'repeat');
  const kit = vary && isKit(track.instrument);
  const map = pads ? (pads.mapping === 'kit' ? 129 : pads.base + 1) * 128 + pads.slices.length : 0;
  const seqMapping = vary ? map + (kit ? 65536 : 0) : 0;
  const mapping = drums ? map : 0;
  const m = d.melody;
  const prompt = motion.melody?.some((l) => l.spec.timing === 'repeat')
    ? m?.prompt === 'sequence'
      ? d.sequence
      : m?.prompt === 'recorded'
        ? raw
        : undefined
    : undefined;
  if (
    previous &&
    previous.mapping === mapping &&
    previous.seqMapping === seqMapping &&
    previous.inputs === inputs &&
    previous.bpm === pulse(tempo) &&
    previous.beats === tempo.beats &&
    previous.prompt === prompt &&
    sameMidi(previous.motion, motion)
  ) {
    const output = previous.output.deref();
    if (output) return output;
  }
  const bpm = pulse(tempo),
    beats = tempo.beats;
  const notes = combine(
    inputs,
    [
      phrase(
        d.sequence,
        bpm,
        0,
        seqMapping,
        () => sequenceNotes(d.sequence, bpm, motion.sequence, kit, pads),
        motion.sequence,
      ),
      phrase(
        m,
        bpm,
        beats,
        mapping,
        () => melodyNotes(m, tempo, drums ? pads : undefined, motion.melody, track),
        motion.melody,
        undefined,
        prompt,
      ),
      phrase(
        d.chords?.mode === 'progression' ? d.chords : undefined,
        bpm,
        0,
        0,
        () => playProgression(d.chords, bpm, motion),
        motion.chords,
        motion.progression,
      ),
    ],
    previous,
  );
  const output = harmony(notes, d.chords, motion.chords);
  rendered.set(d, {
    motion,
    prompt,
    mapping,
    seqMapping,
    inputs,
    output: new WeakRef(output),
    bpm,
    beats,
  });
  return output;
}
// Display the most recent input chord at the cursor, including through
// inversions. The compiler keeps the root notes with the voiced output,
// so the display needs no independent playback clock or rescheduling.
export function chordReadout(output: MidiNote[]) {
  const source = sources.get(output) ?? empty;
  const notes = noteSummary(source).ordered ? source : [...source].sort((a, b) => a.start - b.start);
  return (seconds: number): number | undefined => {
    let lo = 0,
      hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (notes[mid].start <= seconds) lo = mid + 1;
      else hi = mid;
    }
    const note = notes[lo - 1];
    return note && seconds < note.start + note.duration ? note.pitch : undefined;
  };
}

export function replyStart(track: Track, tempo: Tempo) {
  const bpm = pulse(tempo),
    beats = tempo.beats;
  const { melody, sequence } = track.midiDevices ?? {};
  if (!melody || melody.prompt === 'fresh') return;
  if (melody.prompt === 'sequence') {
    if (!sequence) return;
    const notes = sequenceNotes(sequence, bpm);
    if (!notes.length) return;
    return Math.max(stepTime(sequence, sequence.count * sequence.repeats, bpm), noteSummary(notes).end);
  }
  const end = noteSummary(track.instrument.notes).end;
  if (!end) return;
  return timeAt(bpm, Math.ceil(beatAt(bpm, end) / beats - 1e-7) * beats);
}

const instruments = new WeakMap<InstrumentState, WeakRef<InstrumentState>>();
export function performedInstrument(track: Track, tempo: Tempo): InstrumentState | undefined {
  if (!track.instrument) return;
  const notes = performedNotes(track, tempo);
  const base = track.instrument;
  if (notes === base.notes) return base;
  const previous = instruments.get(base)?.deref();
  if (previous?.notes === notes) return previous;
  const state = { ...base, notes };
  instruments.set(base, new WeakRef(state));
  return state;
}
export function shiftPerformance(track: Track, offset: number, tempo: Tempo): Partial<Track> {
  const d = track.midiDevices;
  const notes = track.instrument.notes;
  const start = Math.min(
    ...[d?.sequence?.start, d?.melody?.start, d?.chords?.progression?.start].filter((n) => n != null),
    notes.reduce((a, n) => Math.min(a, n.start), Infinity),
  );
  const end = Math.max(
    noteSummary(notes).end,
    noteSummary(performedNotes(track, tempo)).end,
    patternEnd(d, pulse(tempo), midiMotion(track.mix.curves)),
    d?.sequence?.start ?? 0,
    d?.melody?.start ?? 0,
    d?.chords?.progression?.start ?? 0,
  );
  const delta = clamp(offset, -start, maxTime - end);
  const shift = <T extends { start: number }>(item: T) => (item ? { ...item, start: item.start + delta } : undefined);
  return {
    instrument: { ...track.instrument, notes: notes.map((n) => ({ ...n, start: n.start + delta })) },
    ...(d && {
      midiDevices: {
        ...d,
        sequence: shift(d.sequence),
        melody: shift(d.melody),
        ...(d.chords?.progression && { chords: { ...d.chords, progression: shift(d.chords.progression) } }),
      },
    }),
  };
}
