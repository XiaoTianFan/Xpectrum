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

// The longer score keeps the original entrances and adds one place
// inside each movement to hear a change of perspective. The anchors
// belong to the clips/notes themselves so moving an entrance moves the
// guide with it. Shorter editions have none of these IDs.
export const studies = [
  {
    source: 0x119,
    track: 0x11f,
    title: 'Filling the glass',
    action: 'Resonator',
    view: 'resonator',
    line: 'As water rises in the neck, each knock falls in pitch. Listen for the instant the glass turns into a reed.',
  },
  {
    source: 0x11e,
    track: 0x11e,
    title: 'A third voice',
    action: 'Clarinet',
    view: 'instrument',
    line: 'The cello and piano leave a phrase unfinished. A bass clarinet answers from across the room.',
  },
  {
    source: 0x11c,
    track: 0x11c,
    title: 'Table for two',
    action: '12 objects',
    view: 'instrument',
    line: 'One hand taps thirteen steps. A second hand interrupts with glass, a swallow and a sharp intake of breath.',
  },
  {
    source: 0x111,
    track: 0x11f,
    title: 'Twenty-one lights',
    action: 'Tuning',
    view: 'automation',
    lane: 'fx.tuneHz',
    line: 'White specks in the image fall as drops. Their glass echoes cross the room in the opposite direction.',
  },
  {
    source: 0x117,
    track: 0x115,
    title: 'Behind the pane',
    action: 'Room width',
    view: 'automation',
    lane: 'fx.roomWidth',
    line: 'Two breaths drift apart. The room closes in until only one person is left, inches from the microphone.',
  },
  {
    source: 0x11e,
    track: 0x107,
    title: 'A line in pieces',
    action: 'Wire pan',
    view: 'automation',
    lane: 'pan',
    line: 'The clock slows. The musicians double and triple their speed, passing a single line from hand to hand.',
  },
  {
    source: 0x11b,
    track: 0x11b,
    title: 'Inside the break',
    action: 'Slow motion',
    view: 'stretch',
    clip: 0x307,
    line: 'Four chords, then glass breaks. One second stretches into a minute. Listen for the falling shards turning back into a beat.',
  },
  {
    source: 0x117,
    track: 0x11e,
    title: 'Meeting on D',
    action: 'Reed pan',
    view: 'automation',
    lane: 'pan',
    line: 'The piano remembers the rhythm of the break. Cello and clarinet trade places, meeting on one note at the centre.',
  },
] as const;

export const studyLead = 0.23;
export const studyId = (index: number) => scoreId(0x401 + index);
export function studyTime(p: Project, index: number) {
  const cue = studies[index];
  if (!cue) return;
  const id = studyId(index);
  const source = p.tracks.find((t) => t.id === scoreId(cue.source));
  if (!source) return;
  return (
    source.instrument?.notes.find((n) => n.id === id)?.start ??
    p.clips.find((c) => c.track === source.id && c.id === id)?.start
  );
}

// Listening-score links identify the same marker or entrance as the guide.
// A revision can change the tempo and duration without breaking the link.
export type DemoEntrance = { index: number; variation: boolean };
export function demoEntrance(hash: string): DemoEntrance | undefined {
  const match = /^#demo(?:\/([1-9]\d*)(\/variation)?)?$/.exec(hash);
  if (!match) return;
  const index = Number(match[1] ?? 1) - 1;
  if (index < score.length) return { index, variation: !!match[2] };
}

export function entranceTime(project: Project, { index, variation }: DemoEntrance) {
  const start = project.markers.find((m) => m.id === scoreId(index + 1))?.time ?? 0;
  const time = variation ? studyTime(project, index) : undefined;
  // Let the attack speak, including the small lead-in used by the guide.
  return time == null ? start : Math.max(0, time - studyLead);
}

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
