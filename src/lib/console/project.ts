import { validGroups } from './folderOrder';
import { tempoLimit, validTempo } from './tempo';
// Local, versioned, lossless session format. A bounded JSON header precedes
// planar little-endian float32 audio. No device IDs, file paths, scripts,
// external resources or automatic device activation on restore.
import { z } from 'zod';
import { PAGE_SIZE, PcmAudio, residentBlock } from '../dsp/pcm';
import type { ImportedRecording } from '../recordings';
import { MASTER, maxTime, type ClipWarp, type Library, type Project } from './model';
import { ordered } from './graph';
import { analyze } from './documents';
import { rackShape } from './rackSchema';
import { midiDevicesSchema } from './midiDevicesSchema';
import { sampleBlock } from './sampleData';
import { finishSample } from './sampleJobs';
import { samplerPreset, type SampleSource } from './sampler';
import { instrumentSchema } from './instrumentSchema';
import { validLane } from './automation';
import { identifyVideos, videoLanesSchema } from './videoArchive';

const signature = 'XPECTR01';
const headerLimit = 8 * 1024 * 1024;
const real = (min: number, max: number) => z.number().min(min).max(max);
const key = z.string().refine((v) => v === MASTER || z.uuid().safeParse(v).success);
const seconds = real(0, maxTime);
const number = z.int().min(0).max(65535);
const label = z.string().min(1).max(512);
const gain = real(-90, 12);
const pan = real(-100, 100);
const mixPercent = real(0, 100);
const normalized = real(0, 1);
const knots = (interval: boolean) =>
  z
    .array(z.object({ x: normalized, y: real(interval ? 0 : -1, 1) }))
    .min(2)
    .max(10000)
    .refine(
      (ps) =>
        ps[0]?.x === 0 &&
        ps.at(-1)?.x === 1 &&
        (!interval || (ps[0]?.y === 0 && ps.at(-1)?.y === 1)) &&
        ps.every((p, i) => !i || (p.x > ps[i - 1].x && (!interval || p.y > ps[i - 1].y))),
    );
export const warp = z
  .object({
    kind: z.literal('stretch'),
    mode: z.enum(['interval', 'curve']),
    preserve: z.boolean(),
    algorithm: z.enum(['rhythm', 'music']),
    pins: knots(true),
    curve: knots(false),
    sourceStart: seconds,
    sourceLength: real(1 / 96000, maxTime),
    percent: real(12.5, 800),
  })
  .refine((w) =>
    w.mode === 'curve'
      ? w.percent >= 25 && w.percent <= 400
      : w.pins.every((p, i, ps) => {
          if (!i) return true;
          const ratio = ((p.y - ps[i - 1].y) * w.percent) / (100 * (p.x - ps[i - 1].x));
          return ratio >= 0.12499 && ratio <= 8.00001;
        }),
  );
const points = (value: typeof pan) =>
  z
    .array(z.object({ time: seconds, value }))
    .max(50000)
    .refine((ps) => ps.every((p, i) => !i || ps[i - 1].time < p.time));
const strip = z.object({
  gain,
  pan,
  invert: z.boolean(),
  // Unsigned 32-bit pattern seeds are the largest point values. Each
  // key has a tighter domain, checked in validateSessionHeader.
  bypassed: z.record(z.string(), points(real(-100000, 0xffffffff))).optional(),
  curves: z.object({ gain: points(gain), pan: points(pan) }).catchall(points(real(-100000, 0xffffffff))),
  fx: z
    .object({
      enabled: z.boolean(),
      highpass: real(0, 20000),
      bass: real(-18, 18),
      mid: real(-18, 18),
      midHz: real(20, 20000),
      treble: real(-18, 18),
      threshold: real(-60, 0),
      ratio: real(1, 20),
      attack: real(0.1, 250),
      release: real(5, 2000),
      makeup: real(-12, 18),
      delayMs: real(1, 1500),
      feedback: real(0, 90),
      echo: mixPercent,
      room: mixPercent,
      decay: real(0.1, 8),
    })
    .extend(rackShape),
});
const track = z.object({
  id: key,
  followTempo: z.object({ bpm: real(20, 400), mode: z.enum(['music', 'rhythm', 'tape']) }).optional(),
  kind: z.enum(['audio', 'instrument', 'aux', 'bus', 'master']),
  channels: z.union([z.literal(1), z.literal(2)]).optional(),
  instrument: instrumentSchema.optional(),
  midiDevices: midiDevicesSchema.optional(),
  warp: warp.optional(),
  source: number.optional(),
  name: label,
  color: z.string().regex(/^(#[0-9a-fA-F]{6}|hsl\([0-9.]+, 66%, 36%\))$/),
  mute: z.boolean(),
  solo: z.boolean(),
  armed: z.boolean(),
  input: z.string().regex(/^(default|auto|\d{1,2}(,\d{1,2})?)$/),
  output: z.string().refine((v) => !v || key.safeParse(v).success),
  sends: z.array(z.object({ to: key, gain, pre: z.boolean() })).max(128),
  mix: strip,
  edited: strip.optional(),
  live: z.boolean(),
});
const fadePhase = z.object({ elapsed: seconds, duration: seconds.positive() }).refine((p) => p.elapsed < p.duration);
const tempoMap = z
  .array(z.object({ time: seconds, bpm: real(20, 400), shape: z.enum(['step', 'ramp']) }))
  .min(1)
  .max(tempoLimit)
  .refine((points) => validTempo(points, maxTime));
const clip = z.object({
  takeTempo: z.object({ clock: z.union([real(20, 400), tempoMap]), origin: seconds, bpm: real(20, 400) }).optional(),
  tempoBase: z
    .object({ origin: seconds, warp: warp.optional(), offset: seconds, length: seconds.nullable() })
    .optional(),
  id: z.uuid(),
  track: key,
  source: number,
  warp: warp.optional(),
  start: seconds,
  offset: seconds,
  length: seconds.nullable(),
  gain,
  fadeIn: seconds,
  fadeOut: seconds,
  fadeInPhase: fadePhase.optional(),
  fadeOutPhase: fadePhase.optional(),
  muted: z.boolean(),
});
const schema = z.object({
  title: label,
  project: z.object({
    tracks: z.array(track).min(1).max(512),
    trackOrder: z
      .array(z.union([key, z.int().min(0).max(65535)]))
      .max(1536)
      .optional(),
    folders: z
      .array(
        z.object({
          id: z.uuid(),
          name: label,
          color: track.shape.color,
          collapsed: z.boolean(),
          members: z.array(z.uuid()).max(511),
          bus: z.uuid().optional(),
          priorOutputs: z.record(z.uuid(), key).optional(),
        }),
      )
      .max(512)
      .optional(),
    trackSizes: z.record(key, real(0.1, 8)).optional(),
    clips: z.array(clip).max(50000),
    videos: videoLanesSchema.optional(),
    bpm: real(20, 400),
    tempo: tempoMap.optional(),
    tempoHidden: z.boolean().optional(),
    beats: z.int().min(1).max(16),
    snap: z.int().refine((n) => [0, 1, 2, 4, 8, 16, 32].includes(n)),
    click: z.boolean(),
    loop: z.boolean(),
    tail: z.union([z.literal('auto'), real(0, 60)]),
    range: z.object({ start: seconds, end: seconds }).nullable(),
    markers: z.array(z.object({ name: label, id: z.uuid(), time: seconds })).max(10000),
  }),
  documents: z
    .array(
      z.object({
        name: label,
        id: number,
        version: label,
        frames: z
          .int()
          .min(1)
          .max(2 ** 31 - 1),
        channels: z.int().min(1).max(2),
        rate: z.int().min(8000).max(96000),
        print: z.object({ track: key, base: label, revision: label, edited: z.boolean().optional() }).optional(),
      }),
    )
    .max(512),
});
type Header = z.infer<typeof schema>;
export function validateSessionHeader(input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error('Invalid session data. Check the file or try a newer Xpectrum version.');
  const { project: p, documents } = result.data;
  const ids = new Set(p.tracks.map((t) => t.id));
  const lanes = new Set<string | number>(ids);
  for (const v of p.videos ?? []) lanes.add(v.source);
  for (const f of p.folders ?? []) lanes.add(f.id);
  const sources = new Set(documents.filter((d) => !d.print).map((d) => d.id));
  const returns = documents.filter((d) => d.print).map((d) => d.print.track);
  const audio = new Set(p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id));
  if (
    p.clips.some((c) => c.tempoBase && !c.warp) ||
    (p.tempo && p.tempo[0].bpm !== p.bpm) ||
    !ids.has(MASTER) ||
    !validGroups(p as Project) ||
    (p.trackOrder &&
      (p.trackOrder.length !== lanes.size ||
        new Set(p.trackOrder).size !== lanes.size ||
        p.trackOrder.some((id) => !lanes.has(id)))) ||
    (p.trackSizes && Object.keys(p.trackSizes).some((id) => !ids.has(id))) ||
    ids.size !== p.tracks.length ||
    new Set(documents.map((d) => d.id)).size !== documents.length ||
    p.tracks.at(-1)?.id !== MASTER ||
    returns.some((id) => audio.has(id)) ||
    new Set(p.markers.map((m) => m.id)).size !== p.markers.length ||
    p.tracks.some((t) => t.kind !== 'audio' && (t.armed || t.source !== undefined || !!t.followTempo)) ||
    p.tracks.some(
      (t) =>
        (t.kind === 'instrument') !== !!t.instrument ||
        (t.midiDevices && !t.instrument) ||
        (t.kind === 'audio' && t.warp) ||
        (t.kind === 'master' && t.channels === 1) ||
        [t.mix, t.edited].some(
          (strip) =>
            strip &&
            (Object.entries(strip.curves).some(([k, ps]) => !validLane(k, ps, t)) ||
              Object.entries(strip.bypassed ?? {}).some(
                ([k, ps]) => !ps.length || strip.curves[k]?.length || !validLane(k, ps, t),
              )),
        ),
    ) ||
    new Set(returns).size !== returns.length ||
    new Set(p.clips.map((c) => c.id)).size !== p.clips.length ||
    p.tracks.some((t) =>
      t.id === MASTER
        ? t.kind !== 'master' || t.output || t.sends.length
        : t.kind === 'master' ||
          !t.output ||
          (t.source !== undefined && !sources.has(t.source)) ||
          t.sends.some((s) => s.to === t.output || s.to === MASTER) ||
          new Set(t.sends.map((s) => s.to)).size !== t.sends.length,
    ) ||
    p.clips.some((c) => !sources.has(c.source) || !audio.has(c.track)) ||
    p.videos?.some((v) => !sources.has(v.source)) ||
    (p.range && p.range.end <= p.range.start)
  ) {
    throw new Error('Invalid channel or clip references in session.');
  }
  uniqueSamples(p.tracks);
  ordered(p.tracks);
  // JSON duplicates the same warp for each fragment of a split. Intern
  // equal recipes once on load so both playback and print use one render.
  const recipes = new Map<string, z.infer<typeof warp>>();
  for (const clip of p.clips)
    if (clip.warp) {
      const key = clip.source + '|' + JSON.stringify(clip.warp);
      const prior = recipes.get(key);
      if (prior) clip.warp = prior;
      else recipes.set(key, clip.warp);
    }
  return result.data;
}

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
// Stable first-use order also defines the binary layout on disk. A
// copied part shares the same immutable sample and writes its PCM once.
function uniqueSamples(tracks: { instrument?: { sample?: SampleSource } }[]) {
  const seen = new Map<string, SampleSource>();
  for (const t of tracks) {
    const s = t.instrument?.sample;
    if (!s) continue;
    const prev = seen.get(s.id);
    if (!prev) seen.set(s.id, s);
    else if (s.frames !== prev.frames || s.channels !== prev.channels || s.rate !== prev.rate || s.name !== prev.name)
      throw new Error('Conflicting sample metadata.');
  }
  return seen;
}
function sizeOf(header: Header) {
  let n = header.documents.reduce((n, d) => n + 4 * d.frames * d.channels, 0);
  for (const d of uniqueSamples(header.project.tracks).values()) n += 4 * d.frames * d.channels;
  return n;
}

// A reusable recording setup has no dependency on the original audio,
// including any rendered bus returns. Keep the live rack on every strip.
export function mixerTemplate(project: Project): Project {
  return {
    ...project,
    clips: [],
    videos: undefined,
    ...(project.trackOrder && { trackOrder: project.trackOrder.filter((id) => typeof id === 'string') }),
    markers: [],
    range: null,
    loop: false,
    tracks: project.tracks.map(({ source, edited, warp, ...t }) => ({
      ...t,
      ...(t.instrument && {
        instrument: {
          ...t.instrument,
          notes: [],
          ...(t.instrument.sampler && {
            sample: undefined,
            sampler: {
              ...t.instrument.sampler,
              start: 0,
              end: 1,
              loopIn: 0,
              loopOut: 1,
              slices: samplerPreset().slices,
            },
          }),
        },
      }),
      ...(t.midiDevices && {
        midiDevices: {
          recorded: true,
          chords: t.midiDevices.chords && {
            ...t.midiDevices.chords,
            ...(t.midiDevices.chords.mode === 'progression' && { enabled: false }),
            progression: undefined,
            mode: 'manual',
          },
          sequence: t.midiDevices.sequence && {
            ...t.midiDevices.sequence,
            start: 0,
            steps: [],
            origin: undefined,
            preset: undefined,
            muted: undefined,
            enabled: false,
          },
          melody: t.midiDevices.melody && {
            ...t.midiDevices.melody,
            start: 0,
            tokens: t.midiDevices.melody.tokens.map(() => 0),
            groove: undefined,
            accents: undefined,
            guide: undefined,
            enabled: false,
          },
        },
      }),
      live: false,
      solo: false,
      mix: { ...t.mix, curves: { gain: [], pan: [] }, bypassed: undefined },
    })),
  };
}

export async function archive(
  project: Project,
  library: Library,
  title: string,
  signal: AbortSignal,
  step: (p: number) => void,
  template = false,
) {
  if (!littleEndian) throw new Error('This device cannot write the session sample format.');
  if (template) {
    project = mixerTemplate(project);
    library = new Map();
  }
  const documents = Array.from(library.values(), ({ id, name, version, print, buffer: b }) => ({
    id,
    name,
    version,
    print: print ? { ...print, edited: !!print.edited || print.base !== version } : undefined,
    frames: b.length,
    channels: b.numberOfChannels,
    rate: b.sampleRate,
  }));
  const header = validateSessionHeader({ title, project, documents });
  if (header.project.videos) await identifyVideos(header.project.videos, library, signal);
  const bytes = new TextEncoder().encode(JSON.stringify(header));
  if (bytes.length > headerLimit) throw new Error('The arrangement is too large to save.');
  const count = new Uint8Array(4);
  new DataView(count.buffer).setUint32(0, bytes.length, true);
  const parts: BlobPart[] = [signature, count, bytes];
  const total = sizeOf(header);
  let done = 0,
    lastYield = 0;
  for (const { buffer } of library.values()) {
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      for (let i = 0; i < buffer.length; i += PAGE_SIZE * 128) {
        signal.throwIfAborted();
        const length = Math.min(PAGE_SIZE * 128, buffer.length - i);
        const block = buffer.read(c, i, length);
        parts.push(new Blob([block as BlobPart]));
        done += length * 4;
        step(done / total);
        if (done - lastYield >= PAGE_SIZE * 128 * 4 * 4) {
          lastYield = done;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    }
  }
  for (const s of uniqueSamples(project.tracks).values()) {
    if (s.planes?.length !== s.channels) throw new Error('Missing instrument sample.');
    for (const plane of s.planes) {
      if (plane.length !== s.frames) throw new Error('Invalid instrument sample size.');
      for (let i = 0; i < s.frames; i += PAGE_SIZE * 128) {
        signal.throwIfAborted();
        // Blob rejects shared views. Only copy the current chunk.
        const block = plane.subarray(i, i + PAGE_SIZE * 128);
        parts.push(new Blob([block.buffer instanceof ArrayBuffer ? (block as BlobPart) : block.slice()]));
        done += block.byteLength;
        step(done / total);
        if (done - lastYield >= PAGE_SIZE * 128 * 4 * 4) {
          lastYield = done;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    }
  }
  signal.throwIfAborted();
  return new Blob(parts, { type: 'application/octet-stream' });
}

// Network sessions can feed the same bounded parser as a local file. All
// reads are consecutive. Never install a partially read arrangement.
export type ArchiveStream = {
  size: number;
  take: (bytes: number) => Promise<ArrayBuffer>;
  prepare?: (audio: PcmAudio, edits: ClipWarp[]) => void;
};

export type OpenedSession = { title: string; project: Project; imports: ImportedRecording[] };
export type ArchiveProgress = {
  stage: 'sources' | 'samples' | 'arrangement';
  name: string;
  sources: number;
  samples: number;
  clips: number;
  sourcesReady: number;
  samplesReady: number;
};
export async function readArchive(
  file: Blob | ArchiveStream,
  signal: AbortSignal,
  step: (p: number) => void,
  describe?: (progress: ArchiveProgress) => void,
): Promise<OpenedSession> {
  signal.throwIfAborted();
  const bytes = (a: number, b: number) => ('take' in file ? file.take(b - a) : file.slice(a, b).arrayBuffer());
  const prefix = await bytes(0, 12);
  if (prefix.byteLength !== 12 || new TextDecoder().decode(prefix.slice(0, 8)) !== signature || !littleEndian)
    throw new Error('Choose an Xpectrum session file.');
  const length = new DataView(prefix).getUint32(8, true);
  if (length > headerLimit || length + 12 > file.size) throw new Error('Invalid session header.');
  let pos = length + 12;
  let metadata: unknown;
  const json = await bytes(12, pos);
  try {
    metadata = JSON.parse(new TextDecoder().decode(json));
  } catch {
    throw new Error('The session header is damaged.');
  }
  const header = validateSessionHeader(metadata);
  signal.throwIfAborted();
  if (pos + sizeOf(header) !== file.size) throw new Error('The session is incomplete or damaged.');
  const { project, documents, title } = header;
  const embedded = uniqueSamples(project.tracks);
  const jobs = documents.length + embedded.size;
  const totals = { sources: documents.length, samples: embedded.size, clips: project.clips.length };
  const ids = new Map(documents.map((doc, i) => [doc.id, i]));
  const imports: ImportedRecording[] = [];
  const read = async (d: (typeof documents)[number]) => {
    const planes: Float32Array[][] = [];
    for (let c = 0; c < d.channels; c++) {
      const pages: Float32Array[] = [];
      for (let start = 0; start < d.frames; start += PAGE_SIZE * 128) {
        signal.throwIfAborted();
        const end = pos + 4 * Math.min(PAGE_SIZE * 128, d.frames - start);
        const block = residentBlock(new Float32Array(await bytes(pos, end)));
        pos = end;
        for (let j = 0; j < block.length; j++)
          if (!Number.isFinite(block[j])) throw new Error('Non-finite audio in session.');
        for (let j = 0; j < block.length; j += PAGE_SIZE) pages.push(block.subarray(j, j + PAGE_SIZE));
      }
      planes.push(pages);
    }
    const audio = PcmAudio.fromPages(planes, d.rate, d.frames);
    if ('prepare' in file && file.prepare) {
      const edits = project.clips.flatMap((clip) => (clip.source === d.id && clip.warp ? [clip.warp] : []));
      file.prepare(audio, edits as ClipWarp[]);
    }
    return audio;
  };
  // While workers analyze the current document, read and validate the
  // next one. Keep one file reader and a bounded number of DSP jobs. Both
  // operations settle before a cancelled or corrupt session can return.
  let pcm: PcmAudio | undefined;
  for (const [i, d] of documents.entries()) {
    describe?.({ ...totals, stage: 'sources', name: d.name, sourcesReady: i, samplesReady: 0 });
    pcm ??= await read(d);
    const [current, next] = await Promise.allSettled([
      analyze(pcm, d.name, signal, (f) => step((i + f) / jobs)),
      documents[i + 1] ? read(documents[i + 1]) : undefined,
    ]);
    if (current.status === 'rejected') throw current.reason;
    if (next.status === 'rejected') throw next.reason;
    pcm = next.value;
    const audio = current.value;
    audio.operation.id = d.version;
    imports.push({ audio, consolePrint: d.print });
  }
  let done = documents.length;
  for (const [id, info] of embedded) {
    describe?.({
      ...totals,
      stage: 'samples',
      name: info.name,
      sourcesReady: documents.length,
      samplesReady: done - documents.length,
    });
    const inputs: Float32Array[] = [];
    for (let c = 0; c < info.channels; c++) {
      signal.throwIfAborted();
      const plane = sampleBlock(info.frames);
      for (let start = 0; start < info.frames; start += PAGE_SIZE * 128) {
        signal.throwIfAborted();
        const end = pos + 4 * Math.min(info.frames - start, PAGE_SIZE * 128);
        const block = new Float32Array(await bytes(pos, end));
        for (let j = 0; j < block.length; j++)
          if (!Number.isFinite(block[j])) throw new Error('Non-finite instrument sample.');
        plane.set(block, start);
        pos = end;
      }
      inputs.push(plane);
    }
    embedded.set(id, await finishSample(info, inputs, signal));
    step(++done / jobs);
  }
  describe?.({
    ...totals,
    stage: 'arrangement',
    name: title,
    sourcesReady: documents.length,
    samplesReady: embedded.size,
  });
  for (const t of project.tracks) if (t.instrument?.sample) t.instrument.sample = embedded.get(t.instrument.sample.id);
  for (const c of project.clips) c.source = ids.get(c.source);
  for (const v of project.videos ?? []) v.source = ids.get(v.source);
  if (project.trackOrder)
    project.trackOrder = project.trackOrder.map((id) => (typeof id === 'number' ? ids.get(id) : id));
  for (const t of project.tracks) if (t.source !== undefined) t.source = ids.get(t.source);
  return { title, project: project as Project, imports };
}
