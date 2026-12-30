import { z } from 'zod';
import { rackOrder } from '../../lib/console/rackSchema';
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
const tempo = obj({
  op: z.literal('tempo'),
  points: z
    .array(obj({ time: sec, bpm: num(20, 400), shape: z.enum(['ramp', 'step']).default('ramp') }))
    .min(1)
    .max(4096)
    .optional()
    .describe(
      'Replace the tempo lane. Start at time 0, strictly increasing seconds. Shape applies to the following segment.',
    ),
  visible: flag.optional().describe('Hiding the lane keeps the tempo map active.'),
  flatten: flag.optional().describe('Remove changes and keep the initial BPM.'),
});
const audioTempo = obj({
  op: z.literal('audioTempo'),
  track: ref,
  mode: z
    .enum(['fixed', 'music', 'rhythm', 'tape'])
    .describe('Fixed time, pitch-preserving music or transients, or varispeed.'),
  sourceBpm: num(20, 400).optional(),
});
const folder = obj({
  op: z.literal('folder'),
  action: z.enum(['create', 'edit', 'ungroup']),
  folder: ref.optional().describe('Folder ID or @alias when editing or ungrouping.'),
  summing: flag.optional().describe('Create a real summing bus, routing each member through it.'),
  name: name.optional(),
  color: z
    .string()
    .regex(/^#[a-fA-F0-9]{6}$/)
    .optional(),
  members: z.array(ref).max(511).optional().describe('Full, ordered membership, excluding the folder bus and master.'),
  collapsed: flag.optional(),
  alias,
  busAlias: alias,
  removeBus: flag.optional().describe('Ungroup and restore prior outputs. Defaults to keeping the bus.'),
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
  insertOrder: rackOrder.optional(),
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
  mode: z.enum(['replace', 'merge', 'draw', 'erase', 'shift', 'clear', 'disable', 'resume']).default('replace'),
  points: pts
    .optional()
    .describe('Stored lane values. Gain and pan are offsets. Draw replaces only the span between supplied points.'),
  time: sec.optional().describe('Target one exact point for erase or shift instead of a range.'),
  range: range.optional(),
  seconds: num(-86400, 86400).optional(),
  amount: z.number().optional(),
});
// A ride is a deterministic pass on the project clock. Keep the
// ordinary point editor (including additive trim lanes) distinct.
const ride = obj({
  op: z.literal('ride'),
  track: ref,
  mode: z.enum(['touch', 'latch', 'write']),
  range: range.describe('Punch in and out in project seconds. A Touch release may return over the next 120 ms.'),
  lanes: z
    .array(
      obj({
        key,
        points: pts.describe('Absolute control values at strictly increasing project times inside range.'),
        shape: z.enum(['linear', 'hold']).default('linear'),
        releaseAt: sec.optional().describe('Touch only. Let go earlier than range.end.'),
      }),
    )
    .max(128),
  allowWrite: flag
    .optional()
    .describe('Required for Write. It overwrites every enabled lane, including untouched ones.'),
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
const phrase = obj({
  op: z.literal('phrase'),
  track: ref,
  target: z
    .enum(['sequence', 'original'])
    .describe('Replace the step pattern or append the original slice timing to recorded notes.'),
  start: sec.default(0),
  order: z.enum(['straight', 'reverse', 'bounce', 'shuffle', 'scatter', 'pulse']).optional(),
  count: int(1, 64).optional(),
  fill: int(1, 64).optional(),
  division: z.literal([1, 2, 3, 4, 6, 8]).optional(),
  repeats: int(1, 32).optional(),
  swing: int(0, 75).optional(),
  seed: int(0, 4294967295).optional(),
});
export const operation = z.discriminatedUnion('op', [
  project,
  tempo,
  audioTempo,
  folder,
  add,
  channel,
  parameters,
  automate,
  ride,
  phrase,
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
  obj({
    op: z.literal('move'),
    track: z.union([ref, source]),
    near: z.union([ref, source]),
    after: flag.default(false),
  }).describe('Move a track or picture lane. Use numeric source IDs only for picture lanes.'),
  obj({
    op: z.literal('marker'),
    id: id.optional().describe('Existing marker to rename or move in place.'),
    name: name.optional(),
    time: sec.optional(),
    remove: id.optional(),
  }),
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
    heightScale: num(0.1, 8).optional(),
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
const includePending = flag
  .optional()
  .describe(
    'Inspect a snapshot of the current automation pass including held controls up to the audio clock. Cannot combine with previewId.',
  );
const controlValues = z.array(obj({ key, value })).min(1).max(64);
const playbackGuard = id
  .optional()
  .describe('Current transport.playbackId. Reject late commands after playback restarts.');
const automationMode = z.enum(['read', 'touch', 'latch', 'write']);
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
    'Read the Console revision, audio clock, channel modes, writing and pending lanes, routing, devices, editor source IDs, markers and clips. Specify track for full settings. Pagination applies to clips.',
    obj({ ...query, ...paged, track: ref.optional() }),
  ),
  console_monitor: cmd(
    'read',
    'Read effective controls on the same live audio clock, recent channel peaks, writing lanes and this client’s held gestures. Defaults to the focused channel, tracks being written and master. Use channels to poll only specific controls. Works during rendering.',
    obj({
      ...guard,
      ifPlaybackId: playbackGuard,
      channels: z
        .array(
          obj({
            track: ref,
            keys: z
              .array(key)
              .max(128)
              .optional()
              .describe(
                'Defaults to gain, pan and controls being written. An empty list returns just status and levels.',
              ),
          }),
        )
        .min(1)
        .max(128)
        .optional(),
    }),
  ),
  console_presets: cmd(
    'read',
    'Discover automation timing, sampler phrases, synth patches, sampler sounds, step presets, Sparks, chord options and insert names.',
    obj({}),
  ),
  console_parameters: cmd(
    'read',
    'Inspect controls, base, current, live values and automation. Specify key for paged points, optionally range-filtered, or keys for multiple readings. includePending reads the actual pass in progress.',
    obj({
      ...query,
      ...paged,
      track: ref,
      key: key.optional(),
      keys: z.array(key).min(1).max(128).optional(),
      range: range.optional(),
      includePending,
      at: sec.optional(),
      group: label.optional(),
      automatedOnly: flag.default(false),
    }),
  ),
  console_notes: cmd(
    'read',
    'Read recorded piano roll notes or the performed output after MIDI devices and automation, in seconds. No microphone or MIDI hardware access.',
    obj({ ...query, ...paged, track: ref, includePending, performed: flag.default(false), range: range.optional() }),
  ),
  console_edit: cmd(
    'edit',
    'Prepare one atomic batch of Console operations. Defaults to a reviewable preview. Set mode apply for a single undo step. Chain edits on previewId. Reference new tracks and clips by @alias. Use ride for timed Touch, Latch or Write with absolute values. Use automation for lane points and phrase for sampler patterns. Values follow console_parameters. Use match to align clips by reference clip ID or compensate loudness. Times are seconds except normalized stretch x/y and search spacing in ms.',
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
          'clip',
          'marker',
          'range',
          'instrument',
          'sequence',
          'sparks',
          'chords',
          'eq',
          'compressor',
          'echo',
          'reverb',
          'resonator',
          'close',
        ])
        .optional()
        .describe(
          'Open a detail panel for the user. clip needs a clip ID. range needs a playback range. instrument opens the selected synth or sampler. sparks opens the installed Sparks device. echo is Delay. close dismisses the current detail panel.',
        ),
      marker: id.optional().describe('Pass with panel marker to open a timeline marker.'),
      multiple: flag.optional().describe('Keep multi-clip selection enabled for the next local gesture.'),
      keys: flag.optional(),
      keyboard: obj({
        velocity: int(1, 127).optional(),
        typing: flag.optional(),
        bend: num(-2, 2).optional().describe('On-screen pitch wheel, in semitones. Zero centers the wheel.'),
        modulation: int(0, 127).optional(),
        sustain: flag.optional(),
        keyPosition: num(0, 60).optional().describe('Horizontal scroll in white keys. Middle C is 35.'),
        drumBase: int(24, 72).optional(),
        padPage: int(0, 3).optional(),
      }).optional(),
      rowHeight: int(54, 400).nullable().optional().describe('Track height in px. Null restores automatic sizing.'),
      railWidth: int(148, 480).nullable().optional(),
      keysHeight: int(48, 1000).nullable().optional(),
      timelineRatio: num(0.12, 0.78).optional(),
      showOutputs: flag.optional(),
      regionTool: flag.optional(),
      monitorTrack: ref.optional().describe('Choose the Console channel to inspect in Meters.'),
      clips: z.array(id).min(1).max(512).optional(),
      clearSelection: flag.optional(),
      stretchTool: z.enum(['point', 'pencil', 'line', 'erase']).optional(),
      layout: z.enum(['timeline', 'both', 'mixer']).optional(),
      follow: flag.optional(),
      grid: z.enum(['time', 'bars']).optional(),
      zoom: num(1, 65536).optional(),
      lane: key.optional(),
      laneTool: z.enum(['point', 'select', 'pencil', 'line', 'erase']).optional(),
      points: obj({ start: sec, end: sec })
        .optional()
        .describe('Highlight this interval in the chosen automation lane. Equal start and end select an exact point.'),
      trackMode: z.enum(['arrange', 'automation', 'stretch']).optional(),
      clip: id.optional(),
      region: obj({ ...range.shape, tracks: z.array(ref).min(1).max(512) }).optional(),
    }),
  ),
  console_transport: cmd(
    'edit',
    'Play, pause, seek, stop, set volume or pauseMode, audition keys, control their expression and record automation. Use mode to arm tracks. Send adjust for an instant move or begin, move, release with gestureId to hold controls. Pause or stop commits the pass. Write requires allowWrite on play or activation during playback. No recording device access.',
    obj({
      ...guard,
      action: z.enum([
        'play',
        'pause',
        'stop',
        'seek',
        'volume',
        'pauseMode',
        'mode',
        'adjust',
        'begin',
        'move',
        'release',
        'keys',
        'expression',
      ]),
      ifPlaybackId: playbackGuard,
      track: ref.optional().describe('Target for mode, keys or a single-track move.'),
      automationMode: automationMode.optional().describe('Write overwrites enabled lanes and returns to Read on stop.'),
      modes: z
        .array(obj({ track: ref, automationMode }))
        .min(1)
        .max(512)
        .optional()
        .describe('Arm multiple tracks together instead of track + automationMode.'),
      allowWrite: flag
        .optional()
        .describe('Allow overwriting existing automation on play or entering Write during playback.'),
      values: controlValues
        .optional()
        .describe('Absolute values, including fader dB and pan. Touch releases immediately with adjust.'),
      moves: z
        .array(obj({ track: ref, values: controlValues }))
        .min(1)
        .max(128)
        .optional()
        .describe('Move multiple tracks at the same audio instant instead of track + values.'),
      gestureId: id
        .optional()
        .describe('Returned by begin. Use with move or release. Release may include final values.'),
      pauseMode: z.enum(['stay', 'return']).optional().describe('Shared Editor and Console pause preference.'),
      auditionId: id.optional().describe('Returned by keys. Required for expression. Can also guard a release.'),
      bend: num(-2, 2).optional().describe('Bend the client’s own audition in semitones.'),
      modulation: int(0, 127).optional(),
      keys: z
        .array(obj({ pitch: int(0, 127).optional(), velocity: int(1, 127).optional(), pad: int(1, 64).optional() }))
        .max(16)
        .optional()
        .describe(
          'Play up to 16 MIDI pitches or one-based sampler pads. Pad overrides pitch. Velocity defaults to the on-screen setting. Send keys: [] to release this client’s keys.',
        ),
      duration: num(0.02, 15).optional().describe('Keys audition duration in seconds. Defaults to 0.5.'),
      at: sec.optional(),
      volumeDb: num(-90, 12).optional(),
    }),
  ),
  console_render: cmd(
    'media',
    'Listen to a Console output or inspect its waveform, spectrogram, levels or meter readings. Compare the current mix with a staged previewId without changing the project. Audio defaults to the first 10 seconds. Maximum 30 seconds for audio.',
    obj({
      ...bus,
      includePending,
      probe: z
        .array(note)
        .min(1)
        .max(128)
        .optional()
        .describe(
          'Audition these notes on an instrument track instead of its recorded and generated part, without editing the session.',
        ),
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
