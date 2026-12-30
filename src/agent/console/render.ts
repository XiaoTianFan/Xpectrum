import { pulse } from '../../lib/console/tempo';
import type { Args } from '../catalog';
import { consoleCatalog } from './schema';
import { check, runJob, type Job } from '../jobs';
import { findTrack, guard, read, validRange, proposal } from './context';
import { graphPcm } from '../graph';
import { meterOptions } from '../meterOptions';
import { measurePcm, meterPcm } from '../readings';
import { media, save } from '../resources';
import { samples } from '../../lib/console/graph';
import { planMixdown } from '../../lib/console/mixdown';
import { renderChannel } from '../../lib/console/prepare';
import { encodePcmWav, exportName, exportRecording } from '../../lib/exportAudio';
import { fileGain, measureMix } from '../../lib/export/mixLevels';
import type { ExportOptions } from '../../lib/export/pcm';
import { isKit } from '../../lib/console/instrument';
import { writeMidi } from '../../lib/console/midiFile';
import { archive } from '../../lib/console/project';
import { session } from '../../lib/console/session';
import { notes } from './notes';
import { omitLanes } from '../../lib/console/midiLanes';
import { setTrack, instrument } from './context';
import { performedNotes } from '../../lib/console/midiDevices';
import { sliceMidiNote } from '../../lib/console/instrument';
import type { PcmAudio } from '../../lib/dsp/pcm';
import type { Project, Library } from '../../lib/console/model';
import { checkChannel } from '../media';
type Read = Args<'console_render'>;
type Save = Args<'console_export'>;

// Small, weakly held cache shared by A/B listening, graphs and readings.
// Never keep the source, an old project or a long bounce alive for the cache.
type Entry = { project: WeakRef<Project>; library: WeakRef<Library>; key: string; audio: PcmAudio };
const recent: Entry[] = [];
function asserted(c: ReturnType<typeof read>, job: Job) {
  job.signal.throwIfAborted();
  guard(c.revision);
  if (c.previewId) proposal(c.previewId);
}
async function render(a: Read | Save, job: Job, review?: { start: number; span: number }) {
  check(!('includePending' in a && a.includePending && !a.automation), 'Turn automation on to hear the pending pass.');
  const c = read(a);
  if ('probe' in a && a.probe) {
    check(
      a.probe.every((n) => n.start + n.duration <= 30),
      'Keep probe notes inside the first 30 seconds.',
    );
    // Use a temporary piano roll, bypassing MIDI generators while retaining
    // the patch, sampler, channel processing and their automation.
    notes(c, { op: 'notes', track: a.track, mode: 'replace', notes: a.probe });
    const t = instrument(c, a.track);
    setTrack(c, t, { midiDevices: undefined, mix: omitLanes(t.mix, 'midi.') });
  }
  const { project, library } = c;
  const track = findTrack(c, a.track);
  const { rate, automation, ignoreMuteSolo } = a;
  const video = 'format' in a && (a.format === 'mov' || a.format === 'mp4' || a.format === 'webm');
  const lane = video ? project.videos?.find((v) => v.enabled) : undefined;
  check(!video || lane, 'Enable one video lane before exporting a movie.');
  const listen = 'kind' in a && a.kind === 'audio';
  const scope = a.range ? validRange(a.range) : lane ? { start: lane.start, end: lane.start + lane.length } : undefined;
  const settings = {
    channel: track.id,
    rate,
    scope,
    tail: a.tail ?? (scope ? 0 : project.tail),
    automation,
    ignoreMuteSolo,
    video: lane,
  };
  let mix = planMixdown(project, library, settings);
  // Window the full mix after planning. A review can include a long
  // explicit tail, even beyond the natural decay of all devices.
  if (review) {
    const first = samples(review.start, rate),
      end = Math.min(mix.end, first + samples(review.span, rate));
    check(end > first, 'The chosen excerpt is past the end of this mix.');
    mix = { ...mix, first, end, duration: (end - first) / rate };
  } else if (listen && !scope && mix.duration > 10) mix = { ...mix, end: 10 * rate, duration: 10 };
  check(!listen || mix.duration <= 30, 'Limit listening to 30 seconds including tails, or use console_export.');
  const start = mix.first / rate,
    end = mix.end / rate;
  const key = JSON.stringify([
    track.id,
    rate,
    automation,
    ignoreMuteSolo,
    mix.first,
    mix.end,
    mix.through,
    settings.tail,
  ]);
  let audio = recent.find(
    (x) => x.key === key && x.project.deref() === project && x.library.deref() === library,
  )?.audio;
  if (!audio) {
    ({ audio } = await renderChannel(
      mix.plan,
      library,
      track.id,
      job.signal,
      (p) => job.update(p * 0.65, 'Rendering ' + track.name),
      { start, end },
    ));
    asserted(c, job);
    if (globalThis.WeakRef && audio.length * audio.numberOfChannels <= 4_000_000) {
      recent.unshift({ key, project: new WeakRef(project), library: new WeakRef(library), audio });
      recent.length = Math.min(2, recent.length);
    }
  }
  return {
    c,
    audio,
    track,
    picture: mix.picture,
    info: {
      revision: c.revision,
      previewId: c.previewId,
      capturedAt: c.capturedAt,
      ...('probe' in a && a.probe && { probe: true }),
      track: track.id,
      rate,
      start,
      end,
      duration: audio.duration,
      channels: audio.numberOfChannels,
      frames: audio.length,
    },
  };
}
// The person reviewing a proposal hears the unquantized mix. No shared
// resource is created and no agent permission is needed for local playback.
export async function reviewPcm(id: string, proposed: boolean, start: number, span: number, signal: AbortSignal) {
  return runJob('console_render', { signal }, async (job) => {
    proposal(id);
    const a = consoleCatalog.console_render.schema.parse({ previewId: proposed ? id : undefined });
    const p = await render(a, job, { start, span });
    proposal(id);
    return p.audio;
  });
}
export async function audition(a: Read, job: Job) {
  const { audio, info, track } = await render(a, job);
  const { signal } = job;
  const { kind, inline } = a;
  const next = { signal, update: (f: number) => job.update(0.65 + 0.35 * f, kind) };
  const title = info.probe ? 'probe' : info.previewId ? 'preview' : info.capturedAt ? 'pending' : 'current';
  if (kind === 'meters') {
    const readings = await meterPcm(
      audio,
      { start: 0, meters: a.meters ?? meterOptions.meters.parse(undefined), settings: a.settings },
      next,
    );
    return { ...readings, ...info, kind };
  }
  if (kind === 'audio') {
    const blob = new Blob([encodePcmWav(audio, 16)], { type: 'audio/wav' });
    return { ...info, kind, depth: 16, ...(await media(blob, title + '-console.wav', inline, signal)) };
  }
  if (kind === 'levels') return { ...info, kind, ...(await measurePcm(audio, { start: 0 }, next, info.start)) };
  const plot = await graphPcm(
    audio,
    { ...a, view: kind, channel: 'source', start: 0 },
    next,
    track.name,
    title,
    info.start,
  );
  return { ...info, kind, ...plot };
}

export async function output(a: Save, job: Job) {
  const c = read(a);
  check(
    c.previewId || !session().monitor,
    'Finish the current automation pass before exporting. Use console_render with includePending for an audition.',
    'BUSY',
  );
  const { format, rate, depth = 24, bitrate = 256, channel, dither, level } = a;
  const { signal } = job;
  const { project: p, library, previewId, revision } = c;
  const track = findTrack(c, a.track);
  const name = a.name ?? (track.kind === 'master' ? session().title : track.name);
  const base = exportName(name.replace(/\.(xpectrum|mid)$/i, ''), 'wav').slice(0, -4);
  if (format === 'xpectrum') {
    check(
      track.kind === 'master' && !a.range && a.automation && !a.ignoreMuteSolo,
      'Project files always contain the whole session.',
    );
    const blob = await archive(p, library, base, signal, (f) => job.update(f, 'Saving project'), a.template);
    asserted(c, job);
    return { revision, previewId, format, template: a.template, resource: save(blob, base + '.xpectrum') };
  }
  check(!a.template, 'Templates require xpectrum format.');
  if (format === 'mid') {
    check(track.instrument, 'Choose an instrument track to export MIDI.');
    let notes = a.performed
      ? performedNotes(a.automation ? track : { ...track, mix: { ...track.mix, curves: {} } }, p)
      : track.instrument.notes;
    if (a.range) {
      const { start, end } = validRange(a.range);
      notes = notes
        .filter((n) => n.start < end && n.start + n.duration > start)
        .map((n) => {
          const event = sliceMidiNote(n, Math.max(start, n.start), Math.min(end, n.start + n.duration));
          return { ...event, start: event.start - start };
        });
    }
    const bytes = writeMidi(notes, pulse(p), p.beats, isKit(track.instrument));
    return {
      revision,
      previewId,
      format,
      track: track.id,
      notes: notes.length,
      resource: save(new Blob([bytes], { type: 'audio/midi' }), base + '.mid'),
    };
  }
  const compressed = format === 'mp3' || format === 'mp4' || format === 'webm';
  const movie = format === 'mp4' || format === 'webm' || format === 'mov';
  const rates =
    format === 'mp3'
      ? [32000, 44100, 48000]
      : format === 'mp4'
        ? [44100, 48000]
        : format === 'webm'
          ? [48000]
          : undefined;
  check(!rates || rates.includes(rate), 'Unsupported sample rate for ' + format + '.');
  check(
    compressed ? a.depth === undefined : a.bitrate === undefined,
    'Choose depth for PCM or bitrate for compressed audio.',
  );
  check(dither === 'off' || (!compressed && depth !== 32), 'Dither requires 16-bit or 24-bit PCM.');
  check(
    level === 'off' ? a.levelDb === undefined : a.levelDb !== undefined && (level === 'gain' || a.levelDb <= 0),
    'Specify levelDb for gain or peak normalization. Peak targets cannot exceed zero.',
  );
  const { audio, info, picture } = await render(a, job);
  checkChannel(audio, channel);
  check(
    !(format === 'mp4' && bitrate > 256 && (channel !== 'source' || audio.numberOfChannels === 1)),
    'Mono MP4 supports up to 256 kbps.',
  );
  const options: ExportOptions = {
    scope: 'all',
    format: movie ? 'wav' : format,
    channel,
    dither,
    rate,
    depth,
    bitrate,
  };
  const peak =
    level === 'sample' || level === 'true'
      ? await measureMix(audio, options, level === 'true', signal, (f) =>
          job.update(0.65 + 0.12 * f, 'Measuring peaks'),
        )
      : undefined;
  const gain = fileGain({ mode: level, level: a.levelDb, reduceOnly: a.reduceOnly }, peak, options);
  const stats = { saturated: 0 };
  const progress = (pct: number) => job.update(0.77 + 0.0023 * pct, 'Encoding ' + format);
  const blob = movie
    ? await (
        await import('../../lib/export/movie')
      ).exportMovie(
        picture,
        audio,
        [],
        { ...options, gain, exactDuration: picture.trimmed },
        format,
        signal,
        progress,
        undefined,
        stats,
      )
    : await exportRecording(audio, [], { ...options, gain }, signal, progress, stats);
  asserted(c, job);
  return {
    ...info,
    format,
    channel,
    outputChannels: channel === 'source' ? audio.numberOfChannels : 1,
    ...(compressed ? { bitrate } : { depth, dither }),
    gainDb: 20 * Math.log10(gain),
    saturated: stats.saturated,
    resource: save(blob, exportName(name, format)),
  };
}
