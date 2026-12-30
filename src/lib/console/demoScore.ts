import type { Settings } from '../sonify/model';
import type { Project } from './model';

// Persistent session IDs keep the guide attached across renames, moves,
// saves and undo. Never match a person's recording by filename or title.
export const scoreId = (n: number) => 'ad468152-3372-4db2-a086-' + n.toString(16).padStart(12, '0');

export const score = [
  {
    track: 0x0b,
    line: 'A struck rim becomes a keyboard. Open Image · Meniscus in Editor to see the whistle trace a droplet.',
    action: 'Glass sampler',
    view: 'instrument',
  },
  {
    track: 0x11,
    line: 'A thirteen-step pattern slips across the beat. Paper, water and glass take turns keeping time.',
    action: 'Sequencer',
    view: 'sequence',
  },
  {
    track: 0x11,
    line: 'The pulse fractures. Short cuts of the rain kit answer a rhythm carved into water by the words “rain in, rain out”.',
    action: 'Rain slices',
    view: 'instrument',
  },
  {
    track: 0x17,
    line: 'The drums recede. Moving lights in a silent film steer three voices, then stretch out of time.',
    action: 'Stretch pins',
    view: 'stretch',
    clip: 0x315,
  },
  {
    track: 0x18,
    line: 'Sparks answers the opening notes. A second voice shadows the reply through the chord device.',
    action: 'Sparks',
    view: 'melody',
  },
  {
    track: 0x0d,
    line: 'Glass and torn paper gather into a storm. Listen for the piano hardening into brass as its timbre changes.',
    action: 'Automation',
    view: 'automation',
    lane: 'synth.morph',
  },
  {
    track: 0x0b,
    line: 'The opening figure returns with a changed interval. The keyboard thins to a single strike and its reflection.',
    action: 'Piano roll',
    view: 'piano',
    notes: [0x704, 0x705],
  },
] as const;

const markers = new Set(score.map((_, i) => scoreId(i + 1)));
const tracks = new Set(score.map((entry) => scoreId(entry.track)));
export function hasScore(p: Project) {
  return p.markers.some((m) => markers.has(m.id)) && p.tracks.some((t) => tracks.has(t.id));
}

// Reopen the original material in Media to sound, before the subsequent
// EQ, resampling, edits and Console processing heard in the arrangement.
export const originals = [
  {
    label: 'Image',
    name: 'Meniscus.png',
    type: 'image/png',
    settings: { mapping: 'scan', seconds: 15, low: 110, high: 3520, contrast: 0.98, width: 0, scale: 'log' },
  },
  {
    label: 'Film',
    name: 'Crossings.mp4',
    type: 'video/mp4',
    settings: {
      mapping: 'motion',
      seconds: 12,
      low: 105,
      high: 936,
      width: 95,
      threshold: 0.26,
      contrast: 1.45,
      trace: true,
      bands: 3,
      scale: 'log',
    },
  },
  {
    label: 'Poem',
    name: 'Weather.txt',
    type: 'text/plain',
    settings: { mapping: 'tones', seconds: 8.75, low: 136, high: 1100, width: 0, decay: 54, scale: 'log' },
  },
] as const satisfies ReadonlyArray<{ label: string; name: string; type: string; settings: Partial<Settings> }>;
