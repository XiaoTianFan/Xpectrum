import { type Pulse, beatsBetween } from './tempo';
// Two passes keep the groove independent from the pitch choices. Choose
// attacks first so a passing tone knows exactly which chord it leads to.
import type { MidiNote } from './instrument';
import type { Melody } from './midiDevices';
import { clamp } from './model';
import { guideDegree } from './sparksTypes';
import { randomSequence } from './tonality';
import { promptTokens } from './melody';

export function generateBass(
  m: Melody,
  bpm: Pulse,
  beats: number,
  prompt: readonly MidiNote[] = [],
  prepared?: number[],
) {
  const rng = randomSequence(m.seed),
    d = m.division,
    bar = beats * d;
  const cue = (prepared ?? promptTokens(prompt, m, bpm, beats)).slice(-bar);
  const n = m.tokens.length,
    tokens = new Array<number>(n).fill(0),
    accents = new Array<number>(n).fill(90);
  const origin = beatsBetween(bpm, m.guide?.start ?? 0, m.start);
  const root = (i: number) => guideDegree(m.guide, origin + i / d);
  const style = m.bassStyle ?? 'anchor';
  const groove = (m.syncopation ?? (style === 'funk' ? 78 : 40)) / 100;
  const approach = (m.passing ?? (style === 'walk' ? 80 : 33)) / 100;
  const jumps = (m.leaps ?? (style === 'octave' ? 80 : 18)) / 100;
  const novelty = m.temperature / 100;
  const attacks: number[] = [];
  const changes = (i: number) => !i || root(i) !== root(i - 1);
  for (let i = 0; i < n; i++) {
    const beat = i % d === 0,
      weight = i % bar === 0,
      early = (i + 1) % d === 0;
    let p = beat
      ? (style === 'walk' ? 0.96 : style === 'funk' ? 0.51 : 0.77) - groove * 0.29
      : (early ? 0.21 : 0.05) + groove * (style === 'walk' ? 0.13 : 0.38);
    if (style === 'octave' && i % d === d / 2) p += 0.3;
    p += (m.density - 2) * 0.125;
    if (cue.length) p = p * 0.4 + (cue[i % cue.length] > 1 ? 0.53 : 0);
    if (i >= bar && rng() < 0.51 / novelty) p = p * 0.32 + (attacks.includes(i - bar) ? 0.65 : 0);
    if (changes(i) || weight || (beat && style === 'walk' && m.density >= 2) || rng() < p) attacks.push(i);
  }
  let previous = 0;
  for (let j = 0; j < attacks.length; j++) {
    const i = attacks[j],
      next = attacks[j + 1] ?? n;
    const length = next - i,
      beat = i % d === 0,
      step = i % bar;
    const anchor = root(i),
      arrival = root(next % n);
    // Keep roots in the playable octave nearest the tonic.
    let degree = anchor > 4 ? anchor - 7 : anchor;
    const lead = arrival !== anchor || !(next % bar) || next === n;
    if (!changes(i) && step !== 0) {
      if (lead && rng() < approach) {
        degree = arrival + (rng() < 0.6 ? -1 : 1);
        degree += Math.round((previous - degree) / 7) * 7;
      } else if (!beat && rng() < jumps) {
        degree += 7;
      } else {
        let total = 0;
        const weights: number[] = [];
        for (let t = -4; t <= 10; t++) {
          const interval = (t - anchor + 14) % 7,
            distance = Math.abs(previous - t);
          let strength = [1, 0.08, 0.42, 0.06, 0.73, 0.1, 0.25][interval];
          if (style === 'anchor') strength *= interval === 0 ? 2 : 0.65;
          if (style === 'walk') strength += distance === 1 ? 1.1 : distance === 2 ? 0.45 : 0.05;
          if (style === 'funk' && !beat) strength += interval === 6 ? 0.55 : 0.09;
          if (step < cue.length && cue[step] > 1 && (cue[step] - 2) % 7 === (t + 7) % 7) strength += 0.6;
          const score =
            Math.log(strength) - distance * 0.14 - Math.abs(t - 1) * 0.095 + (distance >= 6 ? 2 * jumps : 0);
          total += weights[t + 4] = Math.exp(score / novelty);
        }
        let draw = rng() * total;
        degree = -4;
        while (degree < 10 && (draw -= weights[degree + 4]) >= 0) degree++;
      }
    }
    while (degree > 12) degree -= 7;
    while (degree < -5) degree += 7;
    previous = degree;
    tokens[i] = degree + 9;
    const held = style === 'funk' && !beat ? 1 : style === 'octave' ? Math.min(d, length) : length;
    for (let k = 1; k < held; k++) tokens[i + k] = 1;
    accents[i] = clamp(Math.round((!step || changes(i) ? 109 : beat ? 94 : 80) + (rng() - 0.5) * 17), 1, 127);
  }
  return { tokens, accents };
}
