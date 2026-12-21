import { PlaybackLoop, type PlaybackSource } from '../lib/dsp/playbackLoop';
import { RateWindow } from '../lib/dsp/playbackRate';
import { playbackRegions, timelineMode } from '../lib/dsp/audition';
import { amplitude } from '../lib/playbackGain';
import { playbackDb } from '../lib/loudnessMatch';
import { PcmAudio } from '../lib/dsp/pcm';
import { sourceBlock } from '../lib/export/render';
import { yieldToBrowser } from '../lib/dsp/yield';
import type { Args } from './catalog';
import type { resolve } from './session';
import type { interval } from './media';
import { check, get, type Job } from './jobs';
import type { SelectionArea } from '../store';

export async function audition(
  target: ReturnType<typeof resolve>,
  range: ReturnType<typeof interval>,
  channel: Args<'audio'>['channel'],
  regions: SelectionArea[] | undefined,
  job: Job,
) {
  const s = get();
  check(
    s.activeRecording === target.info.track && (target.info.version === 'current' || target.info.version === 'preview'),
    'Playback settings apply to the active track or its staged preview. For other versions request raw audio.',
  );
  const pcm = target.audio.audioBuffer;
  const { isLooping, speed, keepPitch } = s;
  const mode = timelineMode(s);
  let source: PlaybackSource = pcm;
  let start = range.first,
    length = range.count;
  if (isLooping || mode) {
    const mask = regions ?? playbackRegions(s);
    check(mask.length || !mode, 'No selection available to audition in this revision.');
    const loop = new PlaybackLoop(
      pcm,
      mask,
      mode,
      isLooping,
      s.audition && s.previewGainEdges ? s.hardness : undefined,
    );
    await loop.prepare();
    source = loop;
    start = loop.offsetAt(range.first);
    length = Math.min(length, loop.length - start);
  }
  const volumeDb = playbackDb(s);
  const gain = amplitude(volumeDb);
  const frames = Math.ceil(length / speed);
  check(
    frames > 0 && frames <= pcm.sampleRate * 30 && frames * pcm.numberOfChannels <= 8000000,
    'Choose a shorter interval at this playback speed.',
  );
  const out = pcm.planes.map(() => new Float32Array(frames));
  const window = speed === 1 ? undefined : new RateWindow(source, start, speed, keepPitch);
  let recent: Float32Array[];
  let next = performance.now() + 8;
  for (let i = 0; i < frames; ) {
    job.signal.throwIfAborted();
    const x = window
      ? window.next(recent)?.channels
      : source.planes.map((_, c) => source.read(c, start + i, Math.min(16384, frames - i)));
    check(x?.[0]?.length, 'Playback stopped before the excerpt was complete.', 'PROCESSING_FAILED');
    const n = Math.min(frames - i, x[0].length);
    for (let c = 0; c < x.length; c++) for (let j = 0; j < n; j++) out[c][i + j] = x[c][j] * gain;
    recent = x;
    i += n;
    if (performance.now() > next) {
      job.update(i / frames);
      await yieldToBrowser();
      next = performance.now() + 8;
    }
  }
  const mixed = PcmAudio.fromChannels(out, pcm.sampleRate);
  const chunk =
    channel === 'source' ? mixed : PcmAudio.fromChannels(sourceBlock(mixed, 0, frames, channel), pcm.sampleRate);
  return {
    chunk,
    playback: {
      speed,
      keepPitch,
      volumeDb,
      loop: isLooping,
      mode: mode ?? 'off',
      duration: chunk.duration,
      actualStart: (source instanceof PlaybackLoop ? source.sampleAt(start) : start) / pcm.sampleRate,
    },
  };
}
