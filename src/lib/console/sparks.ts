import { type Pulse } from './tempo';
import { generateBass } from './bass';
import { generateGroove, groovePrimer } from './groove';
import { generateMelody, promptTokens, type Primer } from './melody';
import type { MidiNote } from './instrument';
import type { Melody } from './midiDevices';
import type { SparksOptions } from './sparksTypes';

// Preserve clock, pitch class and total beats when switching roles. Store
// rendered tokens, articulation and drum offsets with the session.
export function asPart(m: Melody, part: SparksOptions['part']): Melody {
  const division = part === 'melody' ? 2 : 4;
  const steps = Math.max(4, Math.min(64, Math.round((m.tokens.length * division) / m.division)));
  const root = (part === 'bass' ? 36 : part === 'melody' ? 60 : 36) + (m.root % 12);
  return { ...m, part, division, root, tokens: new Array(steps).fill(0), groove: undefined, accents: undefined };
}
export function generateSparks(m: Melody, bpm: Pulse, beats: number, prompt: readonly MidiNote[] = []): Melody {
  return generate(m, bpm, beats, prompt);
}
// Pitch key, division, source identity and tempo are fixed for all
// repeat settings in this pass. Encode the MIDI lead-in only once.
// Retain just the last bars, even for a 50,000-note performance.
export function repeatGenerator(base: Melody, bpm: Pulse, beats: number, prompt: readonly MidiNote[]) {
  const cue = !prompt.length
    ? undefined
    : base.part === 'percussion'
      ? { rhythm: groovePrimer(base, prompt, bpm, beats) }
      : { pitched: { tokens: promptTokens(prompt, base, bpm, beats), warm: [] } };
  return (m: Melody) => generate(m, bpm, beats, [], cue);
}
function generate(
  m: Melody,
  bpm: Pulse,
  beats: number,
  prompt: readonly MidiNote[],
  cue?: { pitched?: Primer; rhythm?: Uint8Array },
): Melody {
  const { groove, accents, ...settings } = m;
  if (m.part === 'percussion')
    return { ...settings, tokens: m.tokens.map(() => 0), groove: generateGroove(m, bpm, prompt, beats, cue?.rhythm) };
  if (m.part === 'bass') return { ...settings, ...generateBass(m, bpm, beats, prompt, cue?.pitched?.tokens) };
  return { ...settings, tokens: generateMelody(m, bpm, beats, prompt, cue?.pitched) };
}
