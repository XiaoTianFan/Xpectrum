import { noteNumber, type PitchReading } from './pitch';
import type { Settings } from './settings';

type Options = Settings['pitch'];
export interface Note {
  midi: number;
  hz: number;
  cents: number;
  name: string;
  step: number; // Diatonic staff position, with C0 = 0, C4 = 28.
  accidental: string;
}

export interface Voicing {
  notes: Note[];
  chord?: { symbol: string; quality: string; name: string };
}

const sharp = 'C C♯ D D♯ E F F♯ G G♯ A A♯ B'.split(' ');
const flat = 'C D♭ D E♭ E F G♭ G A♭ A B♭ B'.split(' ');
const letters = 'CDEFGAB';
const letterIndex = (name: string) => letters.indexOf(name[0]);

// Exact pitch-class sets. Only name a chord when the detected voices supply
// the whole shape. For ambiguous inversions prefer a root in the bass.
const chords: Record<string, [suffix: string, quality: string]> = {
  '0,4,7': ['', 'major'],
  '0,3,7': ['m', 'minor'],
  '0,3,6': ['dim', 'diminished'],
  '0,4,8': ['aug', 'augmented'],
  '0,2,7': ['sus2', 'suspended 2nd'],
  '0,5,7': ['sus4', 'suspended 4th'],
  '0,4,7,9': ['6', 'major 6th'],
  '0,3,7,9': ['m6', 'minor 6th'],
  '0,4,7,10': ['7', 'dominant 7th'],
  '0,4,7,11': ['maj7', 'major 7th'],
  '0,3,7,10': ['m7', 'minor 7th'],
  '0,3,7,11': ['mMaj7', 'minor major 7th'],
  '0,3,6,10': ['m7♭5', 'half-diminished'],
  '0,3,6,9': ['dim7', 'diminished 7th'],
  '0,5,7,10': ['7sus4', 'suspended 7th'],
  '0,2,4,7': ['add9', 'added 9th'],
  '0,2,3,7': ['madd9', 'minor added 9th'],
  '0,2,4,7,10': ['9', 'dominant 9th'],
  '0,2,4,7,11': ['maj9', 'major 9th'],
  '0,2,3,7,10': ['m9', 'minor 9th'],
  '0,2,4,7,9': ['6/9', 'major 6/9'],
  '0,2,3,7,9': ['m6/9', 'minor 6/9'],
  '0,2,5,7,10': ['9sus4', 'suspended 9th'],
  '0,2,4,5,7,10': ['11', 'dominant 11th'],
  '0,2,3,5,7,10': ['m11', 'minor 11th'],
  // Common six-note 13th voicings leave out the 11th.
  '0,2,4,7,9,10': ['13', 'dominant 13th'],
  '0,2,4,7,9,11': ['maj13', 'major 13th'],
  '0,2,3,7,9,10': ['m13', 'minor 13th'],
};

function identify(classes: number[]) {
  if (classes.length < 3) return;
  for (const root of classes) {
    const intervals = classes.map(n => (n - root + 12) % 12).sort((a, b) => a - b);
    const shape = chords[intervals.join(',')];
    if (shape) return { root, suffix: shape[0], quality: shape[1] };
  }
}

function spelling(preference: Options['spelling'], classes: number[], chord: ReturnType<typeof identify>) {
  if (preference === 'flat') return flat;
  if (preference === 'sharp' || !chord) return sharp;
  // Prefer a correctly spelled third, fifth and seventh (C E♭ G, D F♯ A).
  const cost = (names: string[]) => {
    const root = letterIndex(names[chord.root]);
    return classes.reduce((penalty, key) => {
      const interval = (key - chord.root + 12) % 12;
      const degree = [0, 1, 1, 2, 2, 3, 4, 4, 4, chord.suffix === 'dim7' ? 6 : 5, 6, 6][interval];
      return penalty + Number((letterIndex(names[key]) - root + 7) % 7 !== degree);
    }, 0);
  };
  return cost(flat) < cost(sharp) ? flat : sharp;
}

export function belowGate(data: PitchReading, options: Options) {
  return !data.frequencies.length && options.gate !== 'off' &&
    Number.isFinite(data.peakDb) && data.peakDb < options.gateDb;
}

// Worker snapshots are structured clones, even for a static staff. Compare
// the actual display precision before scheduling a full canvas redraw.
export function samePitchDisplay(a: PitchReading, b: PitchReading, options: Options) {
  const limit = options.mode === 'solo' ? 1 : options.voices;
  const count = Math.min(limit, a.frequencies.length);
  if (count !== Math.min(limit, b.frequencies.length)) return false;
  if (!count && belowGate(a, options) !== belowGate(b, options)) return false;
  for (let i = 0; i < count; i++) {
    const x = a.frequencies[i], y = b.frequencies[i];
    if (x === y) continue;
    if (x.toFixed(1) !== y.toFixed(1)) return false;
    const p = noteNumber(x, options.tuning), q = noteNumber(y, options.tuning);
    if (Math.round(p) !== Math.round(q) || Math.round(p * 100) !== Math.round(q * 100)) return false;
  }
  if (!options.trail || a.previous === b.previous) return true;
  if (a.previous.length !== b.previous.length) return false;
  for (let i = Math.max(0, a.previous.length - options.trail); i < a.previous.length; i++) {
    const x = a.previous[i], y = b.previous[i];
    if (x.length !== y.length || x.some((hz, k) => hz !== y[k])) return false;
  }
  return true;
}

export function voicing(frequencies: number[], options: Options): Voicing {
  const pitches = frequencies.slice(0, options.mode === 'solo' ? 1 : options.voices)
    .sort((a, b) => a - b).map(hz => {
      const number = noteNumber(hz, options.tuning);
      const midi = Math.round(number);
      return { hz, midi, cents: Math.round((number - midi) * 100) || 0 };
    });
  const classes = [...new Set(pitches.map(p => p.midi % 12))];
  const match = identify(classes);
  const names = spelling(options.spelling, classes, match);
  const notes = pitches.map(p => {
    const name = names[p.midi % 12];
    const octave = Math.floor(p.midi / 12) - 1;
    return { ...p, name: name + octave, step: 7 * octave + letterIndex(name), accidental: name.slice(1) };
  });
  if (!match) return { notes };
  const { root, suffix, quality } = match;
  const bass = classes[0];
  const symbol = names[root] + suffix + (root === bass ? '' : '/' + names[bass]);
  const name = names[root] + ' ' + quality + (root === bass ? '' : ' over ' + names[bass]);
  return { notes, chord: { symbol, quality, name } };
}

export function centsText(cents: number) {
  return (cents > 0 ? '+' : '') + cents + (Math.abs(cents) === 1 ? ' cent' : ' cents');
}

export function describePitch(frequencies: number[], options: Options) {
  const { notes, chord } = voicing(frequencies, options);
  if (!notes.length) return 'No stable pitch';
  const readings = notes.map(n => n.name + ' ' + n.hz.toFixed(1) + ' Hz, ' + centsText(n.cents));
  return (chord ? chord.name + ' · ' : '') + readings.join(' · ');
}
