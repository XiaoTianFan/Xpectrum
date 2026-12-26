import { z } from 'zod';
import { midiDevicesSchema } from '../../lib/console/midiDevicesSchema';
import { meterOptions } from '../meterOptions';
import { alignmentSettings, num, int, obj, label, track as source, depth } from '../parameters';

// Schemas for every local transport. A channel ID and an Editor
// recording ID are different things, even when they have the same name.
const id = z.uuid();
const ref = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe('Console ID, master, #1 for the first displayed track, or @alias from this batch');
const alias = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/)
  .optional();
const sec = num(0, 86400),
  positive = z.number().positive().max(86400);
const range = obj({ start: sec, end: positive });
const gain = num(-90, 12),
  value = z.union([z.number(), z.boolean(), label]);
const flag = z.boolean(),
  channels = z.literal([1, 2]),
  tail = z.union([z.literal('auto'), num(0, 60)]);
const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^/\\\x00-\x1f]+$/);
const choice = z.enum(['audio', 'instrument', 'bus', 'aux']);
const key = label.describe(
  'Control from console_parameters. Send destinations also accept send.@alias.gain or send.#2.pre.',
);
const insert = z.enum(['eq', 'compressor', 'echo', 'reverb']);
const sequence = midiDevicesSchema.shape.sequence.unwrap();
const melody = midiDevicesSchema.shape.melody.unwrap();
const chords = midiDevicesSchema.shape.chords.unwrap();
const progression = chords.shape.progression.unwrap();
const synthOrSampler = z.enum(['synth', 'sampler']);
const pts = z
  .array(obj({ time: sec, value }))
  .min(1)
  .max(50000);
const warpPoint = obj({ x: num(0, 1), y: num(-1, 1) });
const sampleFrom = z.enum(['glass', 'string', 'reed', 'tines', 'kit', 'break']);
const note = obj({
  id: id.optional(),
  pitch: int(0, 127),
  start: sec,
  duration: positive,
  velocity: int(1, 127).default(96),
  expression: z
    .array(obj({ at: num(0, 1), bend: num(-2, 2), modulation: int(0, 127) }))
    .max(65536)
    .optional(),
});
const timing = {
  name: name.optional(),
  start: sec.optional(),
  offset: sec.optional(),
  length: positive.nullable().optional(),
  gain: gain.optional(),
  fadeIn: sec.optional(),
  fadeOut: sec.optional(),
  muted: flag.optional(),
};
const project = obj({
  op: z.literal('project'),
  bpm: num(20, 400).optional(),
  beats: int(1, 16).optional(),
  snap: z.literal([0, 1, 2, 4, 8, 16, 32]).optional(),
  click: flag.optional(),
  loop: flag.optional(),
  range: range.nullable().optional(),
  tail: tail.optional(),
});
const add = obj({
  op: z.literal('add'),
  kind: choice,
  alias,
  name: name.optional(),
  channels: channels.optional(),
  instrument: synthOrSampler.optional(),
  preset: label.optional(),
  sample: sampleFrom.optional(),
});
const channel = obj({
  op: z.literal('channel'),
  track: ref,
  name: name.optional(),
  channels: channels.optional(),
  heightScale: num(0.1, 8).optional(),
  color: z
    .string()
    .regex(/^#[a-fA-F0-9]{6}$/)
    .optional(),
  gain: gain.optional(),
  pan: num(-100, 100).optional(),
  mute: flag.optional(),
  solo: flag.optional(),
  invert: flag.optional(),
  armed: flag.optional(),
  output: ref.optional(),
  insertOrder: z.array(insert).length(4).optional(),
  live: flag.optional(),
  sends: z
    .array(obj({ to: ref, gain: gain.default(-12), pre: flag.default(false) }))
    .max(128)
    .optional(),
});
const parameters = obj({
  op: z.literal('parameters'),
  track: ref,
  values: z.array(obj({ key, value })).min(1).max(512),
  bypassAutomation: flag.default(false).describe('Disable conflicting lanes without erasing them'),
});
const automate = obj({
  op: z.literal('automation'),
  track: ref,
  key,
  mode: z.enum(['replace', 'merge', 'erase', 'shift', 'clear', 'disable', 'resume']).default('replace'),
  points: pts.optional(),
  range: range.optional(),
  seconds: num(-86400, 86400).optional(),
  amount: z.number().optional(),
});
const motion = obj({
  op: z.literal('stretch'),
  clip: ref.optional(),
  track: ref.optional(),
  reset: flag.optional(),
  mode: z.enum(['interval', 'curve']).optional(),
  preserve: flag.optional(),
  algorithm: z.enum(['music', 'rhythm']).optional(),
  percent: num(12.5, 800).optional(),
  pins: z.array(warpPoint).min(2).max(10000).optional(),
  curve: z.array(warpPoint).min(2).max(10000).optional(),
});
const midi = obj({
  op: z.literal('notes'),
  track: ref,
  mode: z.enum(['append', 'replace', 'update', 'remove', 'quantize', 'transpose', 'print']),
  notes: z.array(note).min(1).max(50000).optional(),
  ids: z.array(id).min(1).max(50000).optional(),
  range: range.optional(),
  division: z.literal([1, 2, 3, 4, 6, 8, 12, 16]).optional(),
  strength: num(0, 100).optional(),
  semitones: int(-127, 127).optional(),
  alias,
});
const generator = obj({
  op: z.literal('device'),
  track: ref,
  device: z.enum(['sequence', 'sparks', 'chords', 'progression', 'recorded']),
  enabled: flag.optional(),
  remove: flag.optional(),
  newSeed: flag.optional(),
  preset: label.optional().describe('Step sequencer preset from console_presets'),
  sequence: z.strictObject(sequence.shape).omit({ origin: true, preset: true }).partial().optional(),
  sparks: z
    .strictObject(melody.shape)
    .omit({ tokens: true, groove: true, accents: true, guide: true })
    .partial()
    .optional(),
  steps: int(4, 64).optional(),
  guide: ref.nullable().optional(),
  chords: z.strictObject(chords.shape).omit({ progression: true, mode: true }).partial().optional(),
  progression: z.strictObject(progression.shape).partial().optional(),
  count: int(2, 16).optional(),
});
const instrument = obj({
  op: z.literal('instrument'),
  track: ref,
  kind: synthOrSampler,
  preset: label.optional(),
  sample: sampleFrom.optional(),
});
const sampler = obj({
  op: z.literal('sample'),
  track: ref,
  source: source.optional(),
  clip: ref.optional(),
  range: range.optional(),
  pieces: z
    .array(obj({ source: source.optional(), clip: ref.optional(), range: range.optional() }))
    .min(1)
    .max(64)
    .optional(),
  roots: z.enum(['listen', 'label', 'step']).optional(),
  preset: label.optional(),
  mode: z.enum(['keys', 'slices', 'zones']).optional(),
  mapping: z.enum(['keys', 'kit']).optional(),
  layers: z.enum(['velocity', 'cycle']).optional(),
  base: int(0, 64).optional(),
  root: int(0, 127).optional(),
  detectRoot: flag.optional(),
  window: range.optional(),
  loopWindow: range.optional(),
  slice: obj({
    method: z.enum(['transients', 'silence', 'beats', 'equal']),
    count: int(1, 64).optional(),
    sensitivity: num(0, 100).optional(),
    gap: num(1, 2000).optional(),
    threshold: num(-100, 0).optional(),
    beats: num(0.0625, 32).optional(),
    snap: flag.optional(),
  }).optional(),
  pads: z
    .array(
      obj({
        time: sec,
        label: label.optional(),
        root: int(0, 127).optional(),
        correction: num(-100, 100).optional(),
        pan: num(-100, 100).optional(),
        gain: num(-60, 18).optional(),
        tune: num(-24, 24).optional(),
        reverse: flag.optional(),
        group: int(0, 8).optional(),
        length: num(1, 100).optional(),
      }),
    )
    .min(1)
    .max(64)
    .optional(),
});
export const operation = z.discriminatedUnion('op', [
  project,
  add,
  channel,
  parameters,
  automate,
  motion,
  midi,
  generator,
  instrument,
  sampler,
  obj({
    op: z.literal('match'),
    mode: z.enum(['time', 'loudness']),
    reference: ref.describe('Reference clip ID or @alias'),
    clips: z.array(ref).min(1).max(31).describe('Candidate clip IDs or aliases, excluding the reference'),
    search: alignmentSettings,
    choices: z
      .array(int(0, 9))
      .min(1)
      .max(31)
      .optional()
      .describe('Zero-based alignment choice for each candidate. Defaults to the best match.'),
  }),
  obj({ op: z.literal('remove'), track: ref }),
  obj({ op: z.literal('move'), track: ref, near: ref, after: flag.default(false) }),
  obj({ op: z.literal('marker'), name: name.optional(), time: sec.optional(), remove: id.optional() }),
  obj({
    op: z.literal('clip'),
    id: ref.optional(),
    alias,
    track: ref.optional(),
    source: source.optional(),
    ...timing,
  }).omit({ name: true }),
  obj({ op: z.literal('cut'), clip: ref, splitAt: sec.optional(), remove: flag.optional(), alias }),
  obj({
    op: z.literal('region'),
    tracks: z.array(ref).min(1).max(512),
    range,
    action: z.enum(['split', 'delete', 'copy', 'move']),
    at: sec.optional(),
    destination: ref.optional(),
  }),
  obj({
    op: z.literal('video'),
    source,
    enabled: flag.optional(),
    edge: z.enum(['left', 'right', 'move']).optional(),
    time: sec.optional(),
  }),
]);
export type Operation = z.output<typeof operation>;
export type Op<T extends Operation['op']> = Extract<Operation, { op: T }>;
export const guard = { ifConsoleRevision: id.optional().describe('Optimistic concurrency token from console_state') };
const query = {
  ...guard,
  previewId: id.optional().describe('Staged Console proposal to inspect instead of the current project'),
};
const paged = { offset: int(0, 1000000).default(0), limit: int(1, 2048).default(256) };
const bus = {
  ...query,
  track: ref.default('master'),
  range: range.optional(),
  automation: flag.default(true),
  ignoreMuteSolo: flag.default(false),
  tail: tail.optional(),
};
const cmd = <T extends z.ZodObject>(access: 'read' | 'edit' | 'media', description: string, schema: T) => ({
  access,
  description,
  schema,
});
export const consoleCatalog = {
  console_state: cmd(
    'read',
    'Read the Console, revision, transport, channels, routing, devices, editor source IDs, markers and clips. Specify track for full settings. Pagination applies to clips.',
    obj({ ...query, ...paged, track: ref.optional() }),
  ),
  console_presets: cmd(
    'read',
    'Discover Console synth patches, sampler sounds, step presets, Sparks, chord options and insert names.',
    obj({}),
  ),
  console_parameters: cmd(
    'read',
    'Inspect parameter keys, units, base and current values, interpolation, choices and automation status. Specify a key for paged points.',
    obj({
      ...query,
      ...paged,
      track: ref,
      key: key.optional(),
      at: sec.optional(),
      group: label.optional(),
      automatedOnly: flag.default(false),
    }),
  ),
  console_notes: cmd(
    'read',
    'Read recorded piano roll notes or the performed output after MIDI devices and automation, in seconds. No microphone or MIDI hardware access.',
    obj({ ...query, ...paged, track: ref, performed: flag.default(false), range: range.optional() }),
  ),
  console_edit: cmd(
    'edit',
    'Prepare one atomic batch of Console operations. Defaults to a reviewable preview. Set mode apply for a single undo step. Chain edits on previewId. Reference new tracks and clips by @alias. Values follow console_parameters. Use match to align clips by reference clip ID or compensate loudness. Times are seconds except normalized stretch x/y and search spacing in ms.',
    obj({
      ...query,
      mode: z.enum(['preview', 'apply']).default('preview'),
      label: name.optional(),
      operations: z.array(operation).min(1).max(256),
    }),
  ),
  console_review: cmd(
    'edit',
    'Apply a Console proposal as one edit or discard it. Stale proposals are rejected.',
    obj({ ...guard, previewId: id, action: z.enum(['apply', 'discard']) }),
  ),
  console_history: cmd(
    'edit',
    'Undo or redo one Console history step. Does not change Editor history.',
    obj({ ...guard, action: z.enum(['undo', 'redo']) }),
  ),
  console_view: cmd(
    'edit',
    'Show the live Console, its meters or the Editor. Focus a track, its devices, piano roll or a parameter lane. Never requests device access.',
    obj({
      ...guard,
      view: z.enum(['console', 'meters', 'editor']).default('console'),
      track: ref.optional(),
      pane: z.enum(['mixer', 'inserts', 'piano']).optional(),
      panel: z
        .enum([
          'channel',
          'sends',
          'points',
          'instrument',
          'sequence',
          'sparks',
          'chords',
          'eq',
          'compressor',
          'echo',
          'reverb',
          'close',
        ])
        .optional()
        .describe(
          'Open a detail panel for the user. instrument opens the selected synth or sampler. sparks opens the installed Sparks device. echo is Delay. close dismisses the current detail panel.',
        ),
      keys: flag.optional(),
      layout: z.enum(['timeline', 'both', 'mixer']).optional(),
      follow: flag.optional(),
      grid: z.enum(['time', 'bars']).optional(),
      zoom: num(1, 65536).optional(),
      lane: key.optional(),
      laneTool: z.enum(['point', 'select', 'pencil', 'line', 'erase']).optional(),
      points: range.optional().describe('Highlight these seconds in the chosen automation lane'),
      trackMode: z.enum(['arrange', 'automation', 'stretch']).optional(),
      clip: id.optional(),
      region: obj({ ...range.shape, tracks: z.array(ref).min(1).max(512) }).optional(),
    }),
  ),
  console_transport: cmd(
    'edit',
    'Play, pause, seek, stop or set monitor volume. Set per-track automation with mode and automationMode. Use adjust with track and values to record live at the audio clock. Pause or stop commits one automation pass. Starting playback with Write armed requires allowWrite. Never requests device access.',
    obj({
      ...guard,
      action: z.enum(['play', 'pause', 'stop', 'seek', 'volume', 'mode', 'adjust']),
      track: ref.optional().describe('Target track for mode or adjust'),
      automationMode: z
        .enum(['read', 'touch', 'latch', 'write'])
        .optional()
        .describe('Write overwrites enabled lanes as playback passes them and returns to Read on stop.'),
      allowWrite: flag
        .optional()
        .describe('Explicitly allow play to overwrite existing automation when Write is armed.'),
      values: z
        .array(obj({ key, value }))
        .min(1)
        .max(64)
        .optional()
        .describe(
          'One simultaneous move during playback. Use absolute control values including fader dB and pan. Touch releases immediately. Latch and Write hold.',
        ),
      at: sec.optional(),
      volumeDb: num(-90, 12).optional(),
    }),
  ),
  console_render: cmd(
    'media',
    'Listen to a Console output or inspect its waveform, spectrogram, levels or meter readings. Compare the current mix with a staged previewId without changing the project. Audio defaults to the first 10 seconds. Maximum 30 seconds for audio.',
    obj({
      ...bus,
      kind: z.enum(['audio', 'waveform', 'spectrogram', 'levels', 'meters']).default('audio'),
      meters: meterOptions.meters.optional(),
      settings: meterOptions.settings,
      rate: z.literal([22050, 32000, 44100, 48000, 88200, 96000]).default(48000),
      inline: flag.default(true),
      width: int(320, 2048).default(960),
      height: int(220, 1536).default(420),
      low: num(0, 96000).default(0),
      high: num(0, 96000).optional(),
      scale: z.enum(['linear', 'mel']).default('mel'),
      floorDb: num(-144, -18).default(-90),
      peakDb: num(0, 48).default(0),
    }),
  ),
  console_export: cmd(
    'media',
    'Render a mix or stem to a local file, export MIDI or save a self-contained .xpectrum project. Resource stays local until read or saved by the client. No automatic downloads.',
    obj({
      ...bus,
      format: z.enum(['wav', 'aiff', 'mp3', 'mov', 'mp4', 'webm', 'mid', 'xpectrum']).default('wav'),
      name: name.optional(),
      rate: z
        .literal([8000, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000])
        .default(48000),
      depth: depth.optional(),
      dither: z.enum(['off', 'triangular', 'highpass']).default('off'),
      bitrate: z.literal([128, 160, 192, 256, 320]).optional(),
      channel: z.enum(['source', 'left', 'right', 'mid', 'side']).default('source'),
      performed: flag.default(true),
      level: z.enum(['off', 'gain', 'sample', 'true']).default('off'),
      levelDb: num(-60, 24).optional(),
      reduceOnly: flag.default(false),
      template: flag.default(false),
    }),
  ),
  console_print: cmd(
    'edit',
    'Render the chosen Console channel or master into a linked Editor recording. Never overwrites an existing edited print.',
    obj({ ...guard, track: ref.default('master') }),
  ),
};
