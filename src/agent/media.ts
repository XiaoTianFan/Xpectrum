import { PcmAudio } from '../lib/dsp/pcm';
import { sourceBlock, exportPlan } from '../lib/export/render';
import { encodePcmWav, exportRecording, exportName } from '../lib/exportAudio';
import { mapRegions, scaleRegions } from '../lib/processors/warp';
import { audition } from './audition';
import { resolve } from './session';
import { check, type Job } from './jobs';
import { media, save } from './resources';
import type { Args } from './catalog';

type Channel = Args<'audio'>['channel'];
export function checkChannel(audio: PcmAudio, channel: Channel) {
  check(
    audio.numberOfChannels > 1 || channel === 'source' || channel === 'left',
    'Choose source or left for a mono recording.',
  );
}
export function interval(audio: PcmAudio, args: { start: number; end?: number }, fallback = audio.duration) {
  const rate = audio.sampleRate;
  const first = Math.round(args.start * rate);
  const last = Math.round((args.end ?? Math.min(audio.duration, args.start + fallback)) * rate);
  check(last > first && last <= audio.length, 'Choose a non-empty interval within the recording in seconds.');
  return { first, last, count: last - first, start: first / rate, end: last / rate };
}

export async function listen(args: Args<'audio'>, job: Job) {
  const target = resolve(args);
  const { audio, info } = target;
  const pcm = audio.audioBuffer;
  const range = interval(pcm, args, 5);
  const { first, count, start, end } = range;
  checkChannel(pcm, args.channel);
  check(
    count <= pcm.sampleRate * 30 && count * pcm.numberOfChannels <= 8_000_000,
    'Choose a shorter excerpt (up to 30 s and 8 million samples) or use export.',
  );
  const { chunk, playback } = args.playback
    ? await audition(target, range, args.channel, info.version === 'preview' ? targetRegions(target) : undefined, job)
    : {
        chunk: PcmAudio.fromChannels(sourceBlock(pcm, first, count, args.channel), pcm.sampleRate),
        playback: undefined,
      };
  const blob = new Blob([encodePcmWav(chunk, args.depth)], { type: 'audio/wav' });
  return {
    ...info,
    start,
    end,
    playback,
    channel: args.channel,
    clipFrames: chunk.length,
    clipChannels: chunk.numberOfChannels,
    depth: args.depth,
    ...(await media(blob, info.version + '-clip.wav', args.inline, job.signal)),
  };
}

export function targetRegions(target: ReturnType<typeof resolve>) {
  const { audio, doc, info } = target;
  const active = doc.audioHistory[doc.currentHistoryIndex];
  if (info.version === 'current') return doc.selections;
  if (info.version === 'preview') {
    const options = target.options;
    if (options.placedAt !== undefined) return [];
    if (options.warp) return mapRegions(doc.selections, options.warp);
  }
  if (info.version !== 'preview')
    check(
      active.duration === audio.duration && active.timeMap === audio.timeMap,
      'Selection belongs to a different timeline. Undo the timing change or choose the full recording.',
    );
  return scaleRegions(doc.selections, active.duration / audio.duration);
}

export async function exportFile(args: Args<'export'>, job: Job) {
  const target = resolve(args);
  const { audio, info, doc } = target;
  const { format, scope, channel, dither } = args;
  const pcm = audio.audioBuffer;
  checkChannel(pcm, channel);
  const selections = scope === 'all' ? [] : targetRegions(target);
  check(scope === 'all' || selections.length, 'Select material in this timeline first.');
  const movie = format === 'mp4' || format === 'mov' || format === 'webm';
  const compressed = format === 'mp3' || format === 'mp4' || format === 'webm';
  check(!movie || doc.video, 'A video export requires a video track.');
  const rates =
    format === 'webm' ? [48000] : format === 'mp4' ? [44100, 48000] : format === 'mp3' ? [32000, 44100, 48000] : null;
  const rate = args.rate ?? (rates && !rates.includes(audio.sampleRate) ? 48000 : audio.sampleRate);
  check(!rates || rates.includes(rate), 'Choose a supported sample rate for this codec.');
  const depth = args.depth ?? 24;
  const bitrate = args.bitrate ?? 192;
  check(
    compressed ? args.depth === undefined : args.bitrate === undefined,
    'Choose depth for PCM or bitrate for compressed audio.',
  );
  check(
    !compressed || [128, 160, 192, 256, 320].includes(bitrate),
    'Supported bitrates are 128, 160, 192, 256 and 320 kbps.',
  );
  check(
    !(format === 'mp4' && bitrate > 256 && (channel !== 'source' || audio.channels === 1)),
    'Mono MP4 supports up to 256 kbps.',
  );
  check(dither === 'off' || (!compressed && depth !== 32), 'Dither is available for 16-bit and 24-bit PCM.');
  check(
    args.hardness === undefined || scope === 'regions' || scope === 'inverse',
    'Edge hardness requires regions or inverse.',
  );
  check(!args.loopPass || scope === 'regions' || scope === 'inverse', 'Loop pass requires regions or inverse.');
  const options = {
    channel,
    scope,
    depth,
    rate,
    bitrate,
    dither,
    seed: args.seed,
    loopPass: args.loopPass,
    gainEdges: args.hardness,
  };
  const plan = exportPlan(pcm, selections, options);
  const outputSeconds =
    plan.ranges.reduce((n, r) => n + Math.max(1, Math.round(((r.end - r.start) * rate) / pcm.sampleRate)), 0) / rate;
  const stats = { saturated: 0 };
  const update = (p: number) => job.update(p / 100, 'Encoding ' + format);
  const blob = movie
    ? await (
        await import('../lib/export/movie')
      ).exportMovie(doc.video, pcm, selections, options, format, job.signal, update, audio.timeMap, stats)
    : await exportRecording(pcm, selections, { ...options, format }, job.signal, update, stats);
  job.signal.throwIfAborted();
  return {
    ...info,
    scope,
    channel,
    format,
    rate,
    outputSeconds,
    outputChannels: channel === 'source' ? pcm.numberOfChannels : 1,
    ...(compressed ? { bitrate } : { depth, dither }),
    saturated: stats.saturated,
    resource: save(blob, exportName(args.name ?? audio.sourceFileName ?? 'recording', format)),
  };
}
