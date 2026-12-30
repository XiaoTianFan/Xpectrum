import { type Pulse, afterBeats } from './tempo';
import type { Chords } from './midiDevices';
import type { MidiNote } from './instrument';
import { clamp, maxTime } from './model';
import { randomSequence, scalePitch, type Scale } from './tonality';

export const traditions = { song: 'Pop', circle: 'Jazz · fifths', modal: 'Modal', film: 'Cinematic' };
export const endings = { loop: 'Loop', home: 'Resolve to tonic', half: 'Open on V', free: 'Free' };
export const colours = { triad: 'Triads', seventh: 'Sevenths', ninth: 'Ninths', add9: 'Add nine' };
export const patterns = {
  hold: 'Sustain',
  pulse: 'Pulses',
  offbeat: 'Offbeats',
  broken: 'Broken chords',
  rise: 'Up',
  fall: 'Down',
};
export type Progression = {
  style: keyof typeof traditions;
  ending: keyof typeof endings;
  colour: keyof typeof colours;
  rhythm: keyof typeof patterns;
  beats: number; // beats per chord (fixed on the beat grid, independent of meter changes)
  degrees: number[];
  locks: number[];
  start: number;
  repeats: number;
  seed: number;
  tension: number;
  centre: number;
  leading: number;
  spread: number;
  strum: number;
  velocity: number;
  gate: number;
};
export const progressionDefault: Progression = {
  style: 'song',
  ending: 'loop',
  colour: 'triad',
  rhythm: 'hold',
  beats: 4,
  degrees: [0, 4, 5, 3],
  locks: [],
  start: 0,
  repeats: 2,
  seed: 113,
  tension: 45,
  centre: 60,
  leading: 87,
  spread: 0,
  strum: 12,
  velocity: 88,
  gate: 94,
};

// Relative weights on the seven scale degrees. Style changes the
// transition law as well as the distribution of chords at phrase starts.
const pop = [
  [1, 6, 4, 21, 22, 18, 1],
  [9, 1, 4, 10, 34, 8, 2],
  [6, 4, 1, 18, 9, 25, 1],
  [23, 5, 3, 1, 21, 14, 1],
  [34, 4, 6, 15, 1, 18, 1],
  [12, 12, 9, 25, 16, 1, 1],
  [30, 4, 10, 4, 9, 1, 1],
];
const roots = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
const stacks = { triad: [0, 2, 4], seventh: [0, 2, 4, 6], ninth: [0, 2, 4, 6, 8], add9: [0, 2, 4, 8] };
export function chordInfo(key: number, scale: Scale, degree: number, colour: Progression['colour']) {
  const notes = stacks[colour].map((i) => scalePitch(key, scale, degree + i));
  const [r, t, f, s] = notes;
  const third = t - r,
    fifth = f - r;
  const minor = third === 3,
    dim = fifth === 6;
  let suffix = dim ? 'dim' : fifth === 8 ? '+' : minor ? 'm' : '';
  if (colour === 'seventh' || colour === 'ninth') {
    suffix = dim ? (s - r === 9 ? 'dim7' : 'ø7') : suffix + (s - r === 11 ? 'maj7' : '7');
  }
  if (colour === 'ninth' || colour === 'add9') {
    const ninth = notes.at(-1) - r;
    const ext = ninth === 13 ? '♭9' : ninth === 15 ? '♯9' : '9';
    suffix += colour === 'add9' ? 'add' + ext : '(' + ext + ')';
    if (colour === 'ninth' && ninth === 14 && !dim) suffix = suffix.replace('7(9)', '9');
  }
  return {
    name: roots[r % 12] + suffix,
    roman: (minor ? romans[degree].toLowerCase() : romans[degree]) + (dim ? '°' : fifth === 8 ? '+' : ''),
    notes,
  };
}

// Backward probabilities of the allowable continuations followed by
// forward conditional sampling. This honors a future pinned chord, rather
// than overwriting a random walk's ending to obtain a cadence.
export function composeDegrees(p: Progression, scale: Scale, count = p.degrees.length): number[] {
  const locks = new Set(p.locks),
    rng = randomSequence(p.seed);
  const tension = p.tension / 100;
  const minor = scalePitch(0, scale, 2) === 3;
  const mass = Array.from({ length: 7 }, (_, j) => {
    const fifth = scalePitch(0, scale, j + 4) - scalePitch(0, scale, j);
    const unstable = fifth !== 7;
    const functional = minor ? [1, 0.6, 1.1, 1, 1, 1.25, 1.35][j] : [1, 0.85, 0.72, 1, 1, 1, 0.65][j];
    const color = j === 0 ? 1.3 - 0.6 * tension : [3, 4].includes(j) ? 1 : 0.33 + tension * 1.65;
    return functional * color * (unstable ? 0.006 + 0.43 * tension * tension : 1);
  });
  const weights = Array.from({ length: 7 }, (_, i) => {
    const row = mass.map((m, j) => {
      const d = (j + 7 - i) % 7;
      let w = pop[i][j];
      if (minor && (j === 6 || j === 2)) w += 11;
      if (p.style === 'circle') w = w * 0.24 + [0.2, 4, 2, 36, 2, 7, 4][d];
      if (p.style === 'film') w = [0.4, 5, 24, 6, 7, 28, 9][d] * (j === 5 || j === 2 ? 1.5 : 1);
      if (p.style === 'modal') w = [0.3, 24, 5, 12, 8, 5, 24][d] * (j === 0 || j === 3 || j === 6 ? 1.8 : 0.8);
      return m * (i === j ? 0.12 : w);
    });
    const sum = row.reduce((a, b) => a + b);
    return row.map((w) => w / sum);
  });
  function forced(i: number) {
    if (locks.has(i) && p.degrees[i] != null) return p.degrees[i];
    if (p.ending === 'home' && i === count - 1) return 0;
    if (p.ending === 'home' && i === count - 2) return 4;
    if (p.ending === 'half' && i === count - 1) return 4;
    if (p.ending !== 'free' && !i) return 0;
    return -1;
  }
  const tails = Array.from({ length: count }, () => new Float64Array(7));
  for (let i = count - 1; i >= 0; i--) {
    const pin = forced(i);
    for (let j = 0; j < 7; j++) {
      if (pin !== -1 && pin !== j) continue;
      if (i === count - 1) tails[i][j] = p.ending === 'loop' ? weights[j][forced(0)] : 1;
      else for (let n = 0; n < 7; n++) tails[i][j] += weights[j][n] * tails[i + 1][n];
    }
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const options = tails[i].map((v, j) => {
      let w = v * (i ? weights[out[i - 1]][j] : mass[j]);
      if (i >= 2 && out[i - 2] === j) w *= p.style === 'modal' ? 0.85 : 0.36;
      if (i >= 4 && i % 4 < 2 && out[i - 4] === j) w *= 4;
      return w;
    });
    let choice = rng() * options.reduce((a, b) => a + b);
    const n = options.findIndex((v) => (choice -= v) < 0);
    out.push(n < 0 ? options.findIndex((v) => v > 0) : n);
  }
  return out;
}

type Voicing = { pitches: number[]; cost: number };
function voicings(p: Progression, notes: number[]): Voicing[] {
  const vs: Voicing[] = [];
  const size = notes.length;
  // Try all inversions, with a root-position preference. Open spacing
  // is a drop-2 voicing. The top voice retains the chosen register.
  for (let i = 0; i < size; i++) {
    const ns = Array.from({ length: size }, (_, j) => notes[(i + j) % size] % 12);
    for (let j = 1; j < size; j++) while (ns[j] <= ns[j - 1]) ns[j] += 12;
    if (p.spread === 1) ns[size - 2] -= 12;
    if (p.spread === 2) ns[0] -= 12;
    ns.sort((a, b) => a - b);
    const mid = ns.reduce((a, b) => a + b) / size;
    const base = Math.round((p.centre - mid) / 12);
    for (let octave = base - 1; octave <= base + 1; octave++) {
      const pitches = ns.map((n) => n + 12 * octave);
      if (pitches[0] < 21 || pitches.at(-1) > 108) continue;
      const inversions = pitches[0] % 12 === notes[0] % 12 ? 0 : 2 + 16 * (1 - p.leading / 100);
      const penalty = Math.max(0, 43 - pitches[0]) * Math.max(0, 5 - pitches[1] + pitches[0]);
      vs.push({ pitches, cost: inversions + Math.abs(mid + 12 * octave - p.centre) ** 2 * 0.3 + penalty });
    }
  }
  return vs;
}
function travel(a: number[], b: number[]) {
  if (a.length !== b.length) {
    // A colour change can add/remove a voice. Pair the outer voices
    // and distribute inner voices by register without crossing them.
    const n = Math.max(a.length, b.length);
    let cost = 0;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(a[Math.round((i * (a.length - 1)) / (n - 1))] - b[Math.round((i * (b.length - 1)) / (n - 1))]);
      cost += d + Math.max(0, d - 4) ** 2 * 0.7 - (d ? 0 : 1.2);
    }
    return cost;
  }
  let cost = 0;
  for (let j = 0; j < a.length; j++) {
    const delta = Math.abs(a[j] - b[j]);
    cost += delta + Math.max(0, delta - 4) ** 2 * 0.7;
    if (!delta) cost -= 1.2;
  }
  return cost;
}
export type ProgressionStep = ReturnType<typeof chordInfo> & { pitches: number[] };
const cached = new WeakMap<Chords, ProgressionStep[]>();
// A shortest path through the voicing candidates. Include the join back
// to bar one when a phrase repeats so the bass never resets arbitrarily.
export function voiceProgression(c: Chords): ProgressionStep[] {
  const prev = cached.get(c);
  if (prev) return prev;
  const p = c.progression;
  if (!p) return [];
  const info = p.degrees.map((d) => chordInfo(c.key, c.scale, d, p.colour));
  const result = voicePath(info, () => p, p.ending === 'loop' || p.repeats > 1);
  cached.set(c, result);
  return result;
}
// Candidate voicings depend on these values alone. Curves are read on
// the main thread and repeated chords often share all their candidates.
// Keep one incoming transition per set, never a chain of prior sessions.
type Candidates = { id: number; voices: Voicing[]; weight: number; from?: number; costs?: Float64Array };
const candidates = new Map<string, Candidates>();
let serial = 0;
function choices(p: Progression, notes: number[]) {
  const key = notes.join(',') + '/' + p.centre + '/' + p.spread + '/' + p.leading;
  let row = candidates.get(key);
  if (!row) {
    row = { id: ++serial, voices: voicings(p, notes), weight: p.leading / 100 };
    if (candidates.size >= 512) candidates.delete(candidates.keys().next().value);
    candidates.set(key, row);
  }
  return row;
}
function transition(from: Candidates, to: Candidates) {
  if (to.from === from.id) return to.costs;
  const a = from.voices,
    b = to.voices;
  const costs = new Float64Array(a.length * b.length);
  for (let j = 0; j < b.length; j++)
    for (let i = 0; i < a.length; i++) costs[j * a.length + i] = travel(a[i].pitches, b[j].pitches) * to.weight;
  to.from = from.id;
  to.costs = costs;
  return costs;
}
function voicePath(info: ReturnType<typeof chordInfo>[], settings: (i: number) => Progression, wrap: boolean) {
  const vs = info.map((chord, i) => choices(settings(i), chord.notes));
  const last = vs.length - 1;
  const links = vs.map((to, i) => transition(vs[i ? i - 1 : last], to));
  // Keep a pair of cost rows and one compact path table through the
  // cyclic search. Three octave candidates per inversion, at most 15.
  const width = Math.max(...vs.map((x) => x.voices.length));
  let a = new Float64Array(width),
    b = new Float64Array(width),
    best = Infinity;
  const back = new Uint8Array(width * vs.length),
    selected = new Uint8Array(vs.length);
  const initial = vs[0].voices;
  for (let first = 0; first < (wrap ? initial.length : 1); first++) {
    for (let i = 0; i < initial.length; i++) a[i] = !wrap || first === i ? initial[i].cost : Infinity;
    let count = initial.length;
    for (let i = 1; i < vs.length; i++) {
      const voices = vs[i].voices,
        link = links[i];
      for (let j = 0; j < voices.length; j++) {
        let k = 0,
          price = Infinity;
        const row = j * count;
        for (let n = 0; n < count; n++) {
          const x = a[n] + link[row + n];
          if (x < price) {
            k = n;
            price = x;
          }
        }
        back[i * width + j] = k;
        b[j] = price + voices[j].cost;
      }
      const previous = a;
      a = b;
      b = previous;
      count = voices.length;
    }
    for (let n = 0; n < count; n++) {
      const cost = a[n] + (wrap ? links[0][first * count + n] : 0);
      if (cost >= best) continue;
      best = cost;
      selected[last] = n;
      for (let i = last; i > 0; i--) selected[i - 1] = back[i * width + selected[i]];
    }
  }
  return info.map((chord, i) => ({ ...chord, pitches: vs[i].voices[selected[i]].pitches }));
}
export const progressionEnd = (c: Chords | undefined, bpm: Pulse, automated = false) => {
  const p = c?.progression;
  return (c?.enabled || automated) && c?.mode === 'progression' && p
    ? afterBeats(bpm,p.start,p.degrees.length * p.beats * p.repeats)
    : 0;
};
// Recompute the voicing path only for controls which change pitches.
// Gate, level, rhythm and strum reuse the existing progression.
export function progressionVoicings(c: Chords, steps?: Chords[]) {
  if (!steps) return voiceProgression(c);
  const base = c.progression;
  return voicePath(
    steps.map(({ key, scale, progression: p }, i) => chordInfo(key, scale, p.degrees[i % p.degrees.length], p.colour)),
    (i) => steps[i].progression,
    base.ending === 'loop' || base.repeats > 1,
  );
}
export function progressionNotes(c: Chords, bpm: Pulse, steps?: Chords[], chords = progressionVoicings(c, steps)) {
  const base = c.progression,
    result: MidiNote[] = [];
  if ((!c.enabled && !steps) || c.mode !== 'progression' || !base) return result;
  let sort = false;
  for (let i = 0; i < base.degrees.length * base.repeats; i++) {
    if (steps && !steps[i].enabled) continue;
    const p = steps?.[i]?.progression ?? base;
    sort ||= p.strum < 0;
    const arp = p.rhythm === 'rise' || p.rhythm === 'fall' || p.rhythm === 'broken';
    const divisions = p.rhythm === 'hold' ? 1 : Math.max(1, Math.round(p.beats * (arp ? 2 : 1)));
    const subdivision = base.beats / divisions;
    const chord = chords[i % chords.length],
      ns = chord.pitches;
    const m = ns.length;
    const delay = Math.abs(p.strum) * 0.001 * (m - 1);
    for (let d = 0; d < divisions; d++) {
      const pos = afterBeats(bpm, p.start, base.beats*i + subdivision * (d + (p.rhythm === 'offbeat' ? 0.5 : 0)));
      const width = afterBeats(bpm, p.start, base.beats*i + subdivision * (d+1)) - pos;
      const ramp = arp ? 0 : Math.min(width * 0.65, delay);
      const at = d % (2 * m - 2);
      const which = p.rhythm === 'rise' ? d % m : p.rhythm === 'fall' ? m - 1 - (d % m) : Math.min(at, 2 * m - 2 - at);
      for (let j = 0; j < m; j++) {
        if (arp && which !== j) continue;
        const lag = (ramp * (p.strum < 0 ? m - 1 - j : j)) / (m - 1);
        const start = pos + lag;
        if (start >= maxTime) continue;
        const duration = Math.min(maxTime - start, ((width - ramp) * p.gate) / 100);
        const level = (ns[j] % 12 === chord.notes[0] % 12 ? 1 : 0.87) * (d % 2 ? 0.87 : 1);
        result.push({
          id: 'progression-' + i + '-' + d + '-' + j,
          start,
          pitch: ns[j],
          velocity: clamp(Math.round(p.velocity * level), 1, 127),
          duration,
        });
      }
    }
  }
  if (sort) result.sort((a, b) => a.start - b.start);
  return result;
}
