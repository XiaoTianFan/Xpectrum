import type { PcmAudio } from '../dsp/pcm';
import { MeasureMix, type Peak } from './mixDetector';
import type { ExportOptions } from './pcm';
import { chunks, convertedFrames, sourceBlock } from './render';

export type Adjustment = {
  mode: 'off' | 'gain' | 'sample' | 'true';
  level: number;
  reduceOnly: boolean;
};
export function fileGain(adjust: Adjustment, peak?: Peak, options?: ExportOptions) {
  if (adjust.mode === 'off') return 1;
  if (!Number.isFinite(adjust.level) || adjust.level < -60 || adjust.level > (adjust.mode === 'gain' ? 24 : 0))
    throw new Error(adjust.mode === 'gain' ? 'Enter a gain from −60 to +24 dB.' : 'Enter a target from −60 to 0 dB.');
  const level = 10 ** (adjust.level / 20);
  if (adjust.mode === 'gain') return level;
  const measured = adjust.mode === 'true' ? peak?.truePeak : peak?.sample;
  if (measured === undefined) throw new Error('Peak measurement is missing.');
  // Digital silence must remain silence. Avoid dividing by zero.
  if (!measured) return 1;
  // At exactly 0 dB, positive integer full scale is one step below +1.
  // Reserve one more step for optional dither and a small margin for
  // float32 rounding of a 4x true-peak estimate.
  let target = level;
  if (options && (options.depth !== 32 || options.format === 'aiff') && options.format !== 'mp3') {
    const steps = options.dither && options.dither !== 'off' ? 2 : 1;
    target = Math.min(target, 1 - Math.max(2 ** -24, steps / 2 ** (options.depth - 1)));
  }
  const gain = (target / measured) * (adjust.mode === 'true' ? 0.999998 : 1);
  return adjust.reduceOnly ? Math.min(1, gain) : gain;
}

export async function measureMix(
  audio: PcmAudio,
  options: Pick<ExportOptions, 'channel' | 'rate'>,
  intersample: boolean,
  signal: AbortSignal,
  step: (fraction: number) => void,
) {
  signal.throwIfAborted();
  const ratio = audio.sampleRate / options.rate;
  const frames = convertedFrames(audio.length, ratio);
  let worker: Worker;
  try {
    worker = new Worker(new URL('./mixLevels.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    /* Use the same streaming implementation in cooperative blocks. */
  }
  const fallback = worker ? undefined : new MeasureMix();
  let rejectBlock: (reason: unknown) => void;
  const cancel = () => rejectBlock?.(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  let peak: Peak;
  try {
    for (const chunk of chunks(audio.length, ratio)) {
      signal.throwIfAborted();
      const planes = sourceBlock(audio, chunk.start, chunk.length, options.channel);
      const count = chunk.offset + chunk.count;
      const block = { chunk, ratio, planes, intersample, last: count === frames };
      if (worker) {
        peak = await new Promise<Peak>((resolve, reject) => {
          rejectBlock = reject;
          worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data));
          worker.onerror = worker.onmessageerror = () =>
            reject(new Error('Peak measurement stopped. Try a shorter range.'));
          worker.postMessage(
            block,
            planes.map((p) => p.buffer),
          );
        });
        rejectBlock = undefined;
      } else {
        await new Promise((resolve) => setTimeout(resolve, 0));
        peak = fallback.push(block);
      }
      step(count / frames);
    }
    signal.throwIfAborted();
    return peak;
  } finally {
    worker?.terminate();
    signal.removeEventListener('abort', cancel);
  }
}
