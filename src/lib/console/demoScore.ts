import type { Settings } from '../sonify/model';
import type { Project } from './model';

// Persistent session IDs keep the guide attached across renames, moves,
// saves and undo. Never match a person's recording by filename or title.
export const scoreId = (n: number) => 'bd762961-2d4a-41e0-ac37-' + n.toString(16).padStart(12, '0');

export const score = [
  {
    track: 0x102,
    line: 'A fingernail strikes glass. Hear it slow down, bounce across the room and turn into five pitches.',
    action: 'Glass sampler',
    view: 'instrument',
  },
  {
    track: 0x106,
    line: 'Piano and cello trade the five notes over a returning bass. The entire cello grows from one bowed D.',
    action: 'Cello sampler',
    view: 'instrument',
  },
  {
    track: 0x10b,
    line: 'A sheet tears. Thirteen steps cut across the pulse as the paper track accelerates from 120 to 160 BPM.',
    action: 'Sequencer',
    view: 'sequence',
  },
  {
    track: 0x10f,
    line: 'Hear one image scanned, then played as a waveform. Three lights cross in slow motion. A poem gates the water.',
    action: 'Stretch pins',
    view: 'stretch',
    clip: 0x301,
  },
  {
    track: 0x109,
    line: 'A breath across a bottle splits into beating pitches. Follow the filter as the sound grows into an organ.',
    action: 'Automation',
    view: 'automation',
    lane: 'synth.cutoff',
  },
  {
    track: 0x107,
    line: 'The players pass the tune in three-beat groups. Sparks answers on prepared wire before the entries tighten.',
    action: 'Sparks',
    view: 'melody',
  },
  {
    track: 0x10a,
    line: 'A low riff and a cloud of droplets converge. Follow the rush up to 184 BPM and the long braking curve.',
    action: 'Tempo track',
    view: 'tempo',
  },
  {
    track: 0x102,
    line: 'Two notes change. The duet opens into major, then the room empties until only the glass is left.',
    action: 'Piano roll',
    view: 'piano',
    notes: [0x302, 0x303],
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
