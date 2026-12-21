import type { PcmAudio } from '../dsp/pcm';
import type { SampleSpan } from '../dsp/audition';
import { loadKernel } from '../dsp/kernel';
import { noiseProfile } from './denoise';

export async function learnNoise(audio: PcmAudio, spans: SampleSpan[]) {
  if (!spans.length) throw Error('Select a noise sample first.');
  // Sample at most 128 windows so learning a long selection doesn't
  // require cloning the recording or retaining its sample pages.
  const length = spans.reduce((n, r) => n + r.end - r.start, 0);
  const size = 2048;
  const count = Math.min(128, Math.max(1, Math.ceil(length / size)));
  const ranges: { start: number; end: number }[] = [];
  const kernel = await loadKernel();
  const power: Float64Array[] = [];
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const chunks = new Float32Array(count * size);
    let index = 0,
      previous = 0;
    for (let j = 0; j < count; j++) {
      const position = Math.floor(((j + 0.5) * length) / count);
      while (index < spans.length - 1 && position >= previous + spans[index].end - spans[index].start) {
        previous += spans[index].end - spans[index].start;
        index++;
      }
      const { start, end } = spans[index];
      const offset = Math.max(start, Math.min(end - size, start + position - previous - size / 2));
      const n = Math.min(size, end - start);
      if (!c) ranges.push({ start: j * size, end: j * size + n });
      audio.copyTo(chunks, j * size, c, offset, n);
    }
    power.push(noiseProfile(chunks, ranges, kernel));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { seconds: length / audio.sampleRate, power };
}
