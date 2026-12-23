import { type PcmAudio } from '../dsp/pcm';
import { yieldToBrowser } from '../dsp/yield';
import { compileWindows, type Voice } from './graph';
import { warpAudio } from './warpAudio';
import { sampleBlock } from './sampleData';
import { finishSample } from './sampleJobs';
import { clamp, newProject, type Clip, type Library } from './model';
import { maxSampleSeconds } from './sampler';

export type SampleInput = { name: string; pcm: PcmAudio; clip?: Clip; library?: Library };
type Progress = (fraction: number) => void;

// Snapshot the clip as heard before its channel inserts. Use exactly
// the arrangement's rounding origin, warp, fades and trim. This also
// works with a clip split in the middle of an equal-power fade.
export async function capturePlanes(
  input: SampleInput,
  startSeconds: number,
  lengthSeconds: number,
  signal: AbortSignal,
  step: Progress,
) {
  signal.throwIfAborted();
  const { clip, library } = input;
  let pcm = input.pcm;
  const rate = pcm.sampleRate;
  if (rate < 8000 || rate > 96000 || pcm.numberOfChannels > 2)
    throw new Error('Choose mono or stereo between 8 and 96 kHz.');
  let voice: Voice;
  if (clip) {
    const { voices } = compileWindows({ ...newProject(), clips: [{ ...clip, muted: false }] }, library, rate);
    voice = voices.get(clip.track)?.[0];
    if (!voice) throw new Error('The clip is empty.');
    if (clip.warp) pcm = await warpAudio(pcm, clip.warp, signal, (f) => step(0.48 * f));
  }
  const offset = voice ? voice.first + voice.delta : 0;
  const available = voice ? voice.last - voice.first : pcm.length;
  const start = clamp(Math.round(startSeconds * rate), 0, available);
  const frames = Math.min(
    available - start,
    Math.round(Math.min(maxSampleSeconds, lengthSeconds) * rate),
    pcm.length - offset - start,
  );
  if (!Number.isSafeInteger(frames) || frames <= 0) throw new Error('Choose a range inside the audio.');
  const channels = pcm.numberOfChannels;
  const planes: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    const plane = sampleBlock(frames);
    let updated = performance.now();
    for (let begin = 0; begin < frames; begin += 131072) {
      signal.throwIfAborted();
      const end = Math.min(frames, begin + 131072);
      pcm.copyTo(plane, begin, c, offset + start + begin, end - begin);
      if (voice && (voice.gain !== 1 || voice.fadeIn || voice.fadeOut)) {
        for (let i = begin; i < end; i++) {
          const a = start + i + voice.fadeInElapsed,
            b = available - start - i - 1 + voice.fadeOutElapsed;
          let g = voice.gain;
          if (a < voice.fadeIn) g *= Math.sin((Math.PI * 0.5 * a) / voice.fadeIn);
          if (b < voice.fadeOut) g *= Math.sin((Math.PI * 0.5 * b) / voice.fadeOut);
          plane[i] *= g;
        }
      }
      if (performance.now() - updated > 8) {
        step(0.5 + (0.28 * (c + end / frames)) / channels);
        await yieldToBrowser();
        updated = performance.now();
      }
    }
    planes.push(plane);
  }
  step(0.8);
  return { rate, planes, name: (input.name || 'Sample').slice(0, 512) };
}
export async function captureSample(...args: Parameters<typeof capturePlanes>) {
  const { rate, planes, name } = await capturePlanes(...args);
  return finishSample(
    { id: crypto.randomUUID(), name, rate, channels: planes.length, frames: planes[0].length },
    planes,
    args[3],
  );
}
