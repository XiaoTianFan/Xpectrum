import type { SelectionArea } from '../../store';
import type { PcmAudio } from '../dsp/pcm';
import { PlaybackLoop } from '../dsp/playbackLoop';
import { pcmBlock, type ExportOptions } from './pcm';
import { chunks, convertedFrames, exportPlan, outputGain, Resampler, sourceBlock } from './render';

// Use the same range boundaries, resampling phase and absolute output frame
// as the file writer. Only allocate and quantize the requested six seconds.
export async function excerpt(
  audio: PcmAudio,
  selections: SelectionArea[],
  options: ExportOptions,
  position: number | 'tail',
  signal: AbortSignal,
) {
  const { rate, depth, channel } = options;
  const { ranges, source } = exportPlan(audio, selections, options);
  if (source instanceof PlaybackLoop) await source.prepare();
  signal.throwIfAborted();
  const ratio = audio.sampleRate / rate;
  const resampler = new Resampler(ratio);
  const frameCount = (len: number) => convertedFrames(len, ratio);
  let total = 0,
    cursor = 0;
  const sample = position === 'tail' ? audio.length : position * audio.sampleRate;
  for (const r of ranges) {
    const n = frameCount(r.end - r.start);
    total += n;
    if (sample >= r.end) cursor += n;
    else if (sample > r.start) cursor += Math.round((sample - r.start) / ratio);
  }
  const count = Math.min(total, rate * 6);
  if (!count) throw Error('There is no audio in this range.');
  const first = Math.min(total - count, Math.max(0, cursor));
  const planes = () =>
    Array.from({ length: channel === 'source' ? audio.numberOfChannels : 1 }, () => new Float32Array(count));
  const dry = planes(),
    wet = planes(),
    error = planes();
  const stats = { saturated: 0 };
  const little = options.format !== 'aiff';
  let base = 0;
  for (const r of ranges) {
    if (base >= first + count) break;
    const length = r.end - r.start;
    if (base + frameCount(length) > first)
      for (const chunk of chunks(length, ratio)) {
        const index = base + chunk.offset;
        if (index >= first + count) break;
        if (index + chunk.count <= first) continue;
        await new Promise((resolve) => setTimeout(resolve, 0));
        signal.throwIfAborted();
        const input = sourceBlock(source, r.offset + chunk.start, chunk.length, channel);
        const start = Math.max(0, first - index);
        const data = outputGain(
          resampler.convert(input, chunk).map((p) => p.subarray(start, first + count - index)), options.gain,
        );
        const bytes = new DataView(pcmBlock(data, depth, !little, options.dither, index + start, options.seed, stats));
        let offset = 0;
        for (let i = 0; i < data[0].length; i++)
          for (let c = 0; c < data.length; c++) {
            const j = index + start + i - first;
            dry[c][j] = data[c][i];
            if (depth === 32) {
              wet[c][j] = little ? bytes.getFloat32(offset, true) : bytes.getInt32(offset) / 2147483648;
            } else {
              const code = depth === 16
                ? bytes.getInt16(offset, little)
                : (bytes.getInt16(offset + Number(little), little) << 8) | bytes.getUint8(offset + (little ? 0 : 2));
              wet[c][j] = code / (depth === 16 ? 32768 : 8388608);
            }
            error[c][j] = wet[c][j] - dry[c][j];
            offset += depth / 8;
          }
      }
    base += frameCount(length);
  }
  return { dry, wet, error, first, ...stats };
}
