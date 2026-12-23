import { generateBass } from './bass';
import { generateGroove } from './groove';
import { generateMelody } from './melody';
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
export function generateSparks(m: Melody, bpm: number, beats: number, prompt: readonly MidiNote[] = []): Melody {
  const { groove, accents, ...settings } = m;
  if (m.part === 'percussion')
    return { ...settings, tokens: m.tokens.map(() => 0), groove: generateGroove(m, bpm, prompt, beats) };
  if (m.part === 'bass') return { ...settings, ...generateBass(m, bpm, beats, prompt) };
  return { ...settings, tokens: generateMelody(m, bpm, beats, prompt) };
}
