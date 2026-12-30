// Recipes and the chooser share a single source of truth. Only commit a
// normal Project, with fresh strip IDs, after any sampler has finished loading.
import { MASTER, newProject, newTrack, type Insert, type Project, type Track } from './model';
import { newInstrument, presetName } from './instrument';
import { chordDefault, starterSequence, type MidiDevices } from './midiDevices';
import { progressionDefault } from './progression';
import { sampleNames, type FactorySample } from './sampleBank';
import { loadSound } from './sampleJobs';

type Mix = {
  output?: string;
  sends?: Record<string, number>;
  gain?: number;
  pan?: number;
  fx?: Partial<Insert>;
};
type Channel = Mix & { name: string; color: string } & (
    | { kind: 'audio'; channels: 1 | 2; input?: string }
    | ({ kind: 'instrument'; pattern?: () => MidiDevices; orbit?: boolean } & (
        | { preset: string }
        | { sample: FactorySample }
      ))
    | { kind: 'bus' }
    | { kind: 'aux'; delayBeats?: number }
  );
export type SessionTemplate = {
  id: 'vocals' | 'podcast' | 'band' | 'beats' | 'score' | 'design';
  name: string;
  description: string;
  bpm: number;
  snap: number;
  bars?: number;
  tracks: Channel[];
};

const blue = '#1545c0',
  rose = '#b42f66',
  amber = '#ab6700',
  green = '#00785f',
  violet = '#7843ae',
  teal = '#007d93';
const speech = { highpass: 80, threshold: -21, ratio: 2.5, knee: 8, attack: 9, release: 110, presence: 1.5 };
const glue = { threshold: -16, ratio: 1.6, knee: 6, attack: 35, release: 180 };
const room = (name: string, decay: number, predelay: number, damping: number): Channel => ({
  kind: 'aux',
  name,
  color: teal,
  fx: { highpass: 160, room: 100, decay, predelay, damping },
});
const echo = (name: string, delayBeats: number, feedback: number, echoTone: number): Channel => ({
  kind: 'aux',
  name,
  color: violet,
  delayBeats,
  fx: { highpass: 200, echo: 100, pingPong: 80, feedback, echoTone },
});
function stepPattern(preset: 'kit' | 'bass' | 'arp'): MidiDevices {
  const glass = preset === 'arp';
  return {
    recorded: true,
    sequence: {
      ...starterSequence(preset),
      repeats: glass ? 2 : 4,
      division: glass ? 2 : 4,
      gate: glass ? 66 : 81,
      swing: glass ? 0 : 12,
      mode: glass ? 'alternate' : 'forward',
    },
  };
}
function scorePattern(strings: boolean): MidiDevices {
  return {
    recorded: true,
    chords: {
      ...chordDefault,
      mode: 'progression',
      scale: 'minor',
      key: 2,
      progression: {
        ...progressionDefault,
        style: 'film',
        degrees: [0, 5, 2, 3],
        locks: [],
        beats: 8,
        repeats: 1,
        colour: 'add9',
        centre: strings ? 55 : 65,
        velocity: strings ? 62 : 84,
        rhythm: strings ? 'hold' : 'broken',
      },
    },
  };
}

export const templates: SessionTemplate[] = [
  {
    id: 'vocals',
    name: 'Vocal production',
    bpm: 96,
    snap: 8,
    description:
      'Record a lead and two panned doubles. Blend the vocal bus with a backing track, a short plate and a dotted echo.',
    tracks: [
      {
        kind: 'audio',
        name: 'Lead',
        color: blue,
        channels: 1,
        output: 'Vocals',
        gain: -3,
        sends: { Plate: -16, 'Vocal echo': -21 },
        fx: { ...speech, treble: 1 },
      },
      {
        kind: 'audio',
        name: 'Double L',
        color: rose,
        channels: 1,
        output: 'Vocals',
        gain: -10,
        pan: -55,
        sends: { Plate: -13 },
        fx: { highpass: 115 },
      },
      {
        kind: 'audio',
        name: 'Double R',
        color: rose,
        channels: 1,
        output: 'Vocals',
        gain: -10,
        pan: 55,
        sends: { Plate: -13 },
        fx: { highpass: 115 },
      },
      {
        kind: 'audio',
        name: 'Harmonies',
        color: violet,
        channels: 2,
        output: 'Vocals',
        gain: -8,
        sends: { Plate: -12 },
        fx: { highpass: 110 },
      },
      { kind: 'audio', name: 'Backing track', color: amber, channels: 2, gain: -9 },
      { kind: 'bus', name: 'Vocals', color: blue, fx: glue },
      room('Plate', 1.6, 28, 7200),
      echo('Vocal echo', 0.75, 24, 5100),
    ],
  },
  {
    id: 'podcast',
    name: 'Podcast',
    bpm: 120,
    snap: 0,
    description:
      'Keep two mics and a remote guest clear with gentle speech compression. Ride the music and stings on a separate bus.',
    tracks: [
      { kind: 'audio', name: 'Host', color: blue, channels: 1, output: 'Dialogue', gain: -3, fx: speech },
      { kind: 'audio', name: 'Guest', color: rose, channels: 1, input: '1', output: 'Dialogue', gain: -3, fx: speech },
      {
        kind: 'audio',
        name: 'Remote',
        color: violet,
        channels: 2,
        output: 'Dialogue',
        gain: -4,
        fx: { highpass: 90, ratio: 1.5, threshold: -14 },
      },
      {
        kind: 'audio',
        name: 'Music bed',
        color: green,
        channels: 2,
        output: 'Music',
        gain: -18,
        fx: { mid: -2, midHz: 1800 },
      },
      { kind: 'audio', name: 'Stings', color: amber, channels: 2, output: 'Music', gain: -9 },
      { kind: 'bus', name: 'Dialogue', color: blue, fx: glue },
      { kind: 'bus', name: 'Music', color: green },
    ],
  },
  {
    id: 'band',
    name: 'Band tracking',
    bpm: 112,
    snap: 4,
    description:
      'Track a band through eight interface inputs. Balance rhythm and guitars separately and send the group to a shared live room.',
    tracks: [
      {
        kind: 'audio',
        name: 'Drums',
        color: amber,
        channels: 2,
        input: '0,1',
        output: 'Rhythm',
        gain: -6,
        sends: { Room: -17 },
      },
      {
        kind: 'audio',
        name: 'Bass DI',
        color: amber,
        channels: 1,
        input: '2',
        output: 'Rhythm',
        gain: -6,
        fx: { highpass: 32, ratio: 2, attack: 28 },
      },
      { kind: 'audio', name: 'Guitar L', color: green, channels: 1, input: '3', pan: -68, output: 'Guitars', gain: -6 },
      { kind: 'audio', name: 'Guitar R', color: green, channels: 1, input: '4', pan: 68, output: 'Guitars', gain: -6 },
      {
        kind: 'audio',
        name: 'Vocal',
        color: blue,
        channels: 1,
        input: '5',
        gain: -4,
        fx: speech,
        sends: { Room: -15 },
      },
      { kind: 'audio', name: 'Keys', color: violet, channels: 2, input: '6,7', gain: -8, sends: { Room: -19 } },
      { kind: 'bus', name: 'Rhythm', color: amber, fx: glue },
      { kind: 'bus', name: 'Guitars', color: green, fx: { highpass: 85 }, sends: { Room: -16 } },
      room('Room', 0.8, 12, 5900),
    ],
  },
  {
    id: 'beats',
    name: 'Beat lab',
    bpm: 104,
    snap: 16,
    bars: 4,
    description:
      'Shape a swung drum and bass groove in the step sequencers. Add keys, a lead or your own chopped audio.',
    tracks: [
      {
        kind: 'instrument',
        name: 'Drums',
        color: rose,
        preset: 'circuit',
        output: 'Groove',
        gain: -3,
        pattern: () => stepPattern('kit'),
      },
      {
        kind: 'instrument',
        name: 'Bass',
        color: amber,
        preset: 'sub',
        output: 'Groove',
        gain: -6,
        pattern: () => stepPattern('bass'),
      },
      { kind: 'instrument', name: 'Chords', color: blue, preset: 'tines', gain: -6, sends: { Space: -15 } },
      { kind: 'instrument', name: 'Lead', color: violet, preset: 'phase', gain: -7, sends: { Space: -18 } },
      { kind: 'audio', name: 'Chops', color: green, channels: 2, gain: -6, sends: { Space: -17 } },
      { kind: 'bus', name: 'Groove', color: rose, fx: { ...glue, blend: 65 } },
      echo('Space', 0.5, 32, 6800),
    ],
  },
  {
    id: 'score',
    name: 'Film score',
    bpm: 76,
    snap: 8,
    bars: 8,
    description:
      'Build a cue with matching harmonies for piano and strings. Keep the picture guide and dialogue outside the score mix.',
    tracks: [
      {
        kind: 'instrument',
        name: 'Piano',
        color: blue,
        preset: 'felt',
        output: 'Score',
        gain: -3,
        pan: -12,
        sends: { Hall: -13 },
        pattern: () => scorePattern(false),
      },
      {
        kind: 'instrument',
        name: 'Strings',
        color: violet,
        preset: 'ensemble',
        output: 'Score',
        gain: -8,
        sends: { Hall: -12 },
        pattern: () => scorePattern(true),
      },
      {
        kind: 'instrument',
        name: 'Cello',
        color: rose,
        preset: 'cello',
        output: 'Score',
        gain: -6,
        pan: 23,
        sends: { Hall: -14 },
      },
      {
        kind: 'instrument',
        name: 'Brass',
        color: amber,
        preset: 'horn',
        output: 'Score',
        gain: -8,
        pan: -27,
        sends: { Hall: -11 },
      },
      { kind: 'audio', name: 'Picture guide', color: teal, channels: 2, gain: -12 },
      { kind: 'audio', name: 'Dialogue', color: green, channels: 2, gain: -6 },
      { kind: 'bus', name: 'Score', color: blue, fx: glue },
      { ...room('Hall', 3.2, 35, 4700), output: 'Score' },
    ],
  },
  {
    id: 'design',
    name: 'Sound design',
    bpm: 84,
    snap: 16,
    bars: 4,
    description:
      'Move a glass sampler across the stereo field. Layer a synth with images or text turned into sound, then stretch the space with two returns.',
    tracks: [
      {
        kind: 'instrument',
        name: 'Glass',
        color: teal,
        sample: 'glass',
        gain: -5,
        sends: { Drift: -11, Bloom: -13 },
        pattern: () => stepPattern('arp'),
        orbit: true,
      },
      { kind: 'instrument', name: 'Air', color: violet, preset: 'phosphor', gain: -6, sends: { Bloom: -11 } },
      { kind: 'audio', name: 'Image', color: amber, channels: 2, output: 'Textures', gain: -10, sends: { Drift: -14 } },
      { kind: 'audio', name: 'Text', color: rose, channels: 2, output: 'Textures', gain: -10, sends: { Bloom: -13 } },
      {
        kind: 'audio',
        name: 'Field audio',
        color: green,
        channels: 2,
        output: 'Textures',
        gain: -8,
        sends: { Bloom: -18 },
      },
      { kind: 'bus', name: 'Textures', color: blue, fx: { highpass: 40, ratio: 2, knee: 8 } },
      echo('Drift', 1.5, 48, 3500),
      room('Bloom', 5.6, 45, 4200),
    ],
  },
];

export function channelLabel(c: Channel, bpm: number) {
  switch (c.kind) {
    case 'audio':
      return c.input
        ? 'In ' +
            c.input
              .split(',')
              .map((n) => Number(n) + 1)
              .join('–')
        : c.channels === 1
          ? 'In 1'
          : 'Stereo';
    case 'instrument':
      return 'sample' in c ? sampleNames[c.sample] : presetName(c.preset);
    case 'bus':
      return 'Bus';
    case 'aux':
      return c.delayBeats ? 'Delay · ' + delayMs(c.delayBeats, bpm) + ' ms' : 'Reverb · ' + c.fx.decay + ' s';
  }
}

function delayMs(beats: number, bpm: number) {
  return Math.min(1500, Math.round((60000 * beats) / bpm));
}

export async function buildTemplate(
  recipe: SessionTemplate,
  bpm: number,
  pattern: boolean,
  signal: AbortSignal,
): Promise<Project> {
  signal.throwIfAborted();
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 400) throw Error('Choose a tempo between 20 and 400 BPM.');
  const p = newProject();
  p.bpm = bpm;
  p.snap = recipe.snap;
  if (pattern && recipe.bars) {
    p.loop = true;
    p.range = { start: 0, end: (recipe.bars * p.beats * 60) / bpm };
  }
  const tracks = recipe.tracks.map((c, i) => newTrack(c.kind, i + 1, c.name, c.color));
  const byName = new Map(tracks.map((t) => [t.name, t]));
  function destination(name: string, kind: 'aux' | 'bus') {
    const target = byName.get(name);
    if (target?.kind !== kind) throw Error('Missing template routing for ' + name);
    return target.id;
  }
  for (const [i, c] of recipe.tracks.entries()) {
    const t: Track = tracks[i];
    t.channels = c.kind === 'audio' ? c.channels : 2;
    t.output = c.output ? destination(c.output, 'bus') : MASTER;
    t.sends = Object.entries(c.sends ?? {}).map(([name, gain]) => ({ to: destination(name, 'aux'), gain, pre: false }));
    t.mix.gain = c.gain ?? 0;
    t.mix.pan = c.pan ?? 0;
    Object.assign(t.mix.fx, c.fx);
    if (c.kind === 'aux' && c.delayBeats) t.mix.fx.delayMs = delayMs(c.delayBeats, bpm);
    if (c.kind === 'audio') t.input = c.input ?? (c.channels === 1 ? '0' : 'auto');
    if (c.kind === 'instrument') {
      t.instrument =
        'sample' in c ? { ...newInstrument(), ...(await loadSound(c.sample, signal)) } : newInstrument(c.preset);
      if (p.loop && c.pattern) t.midiDevices = c.pattern();
      if (p.range && c.orbit) {
        t.mix.curves.pan = [0, -54, 32, 64, 0].map((value, index) => ({ time: (p.range.end * index) / 4, value }));
      }
    }
  }
  signal.throwIfAborted();
  p.tracks.unshift(...tracks);
  return p;
}
