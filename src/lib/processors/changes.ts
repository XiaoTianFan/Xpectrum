import type { SampleSpan } from '../dsp/audition';
import type { PcmAudio } from '../dsp/pcm';

// Track actual writes independently of visual overlay thresholds. One
// bitmap covers both channels. A mark can overestimate, never truncate,
// the affected samples. Cost is one byte for every 1024 input frames.
export type Mark = (start: number, end?: number) => void;
export function trackChanges(length: number) {
  const block = 1024;
  const written = new Uint8Array(Math.ceil(length / block));
  const mark: Mark = (start, end = start + 1) => {
    const a = Math.floor(start / block),
      b = Math.ceil(end / block);
    if (b === a + 1) written[a] = 1;
    else written.fill(1, a, b);
  };
  function pack(planes: Float32Array[]) {
    const spans: SampleSpan[] = [];
    let size = 0;
    for (let i = 0; i < written.length; i++) {
      if (!written[i]) continue;
      const start = i * block,
        end = Math.min(length, start + block);
      const last = spans.at(-1);
      // Coalesce nearby bursts to avoid hundreds of tiny FFT refreshes.
      if (last && start - last.end <= 4 * block) {
        size += end - last.end;
        last.end = end;
      } else {
        size += end - start;
        spans.push({ start, end });
      }
      if (size * 4 > length || spans.length > Math.max(16, length / 16384)) return { planes };
    }
    return {
      spans,
      planes: planes.map((x) => {
        const y = new Float32Array(size);
        let at = 0;
        for (const { start, end } of spans) {
          y.set(x.subarray(start, end), at);
          at += end - start;
        }
        return y;
      }),
    };
  }
  return { mark, pack };
}

export function installChanges(source: PcmAudio, spans: SampleSpan[], planes: Float32Array[]) {
  let at = 0;
  return source.withPatches(
    spans.map(({ start, end }) => {
      const samples = planes.map((x) => x.subarray(at, at + end - start));
      at += end - start;
      return { start, samples };
    }),
  );
}
