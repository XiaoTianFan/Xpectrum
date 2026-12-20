import { PAGE_SIZE, PcmAudio } from './pcm';
import { yieldToBrowser } from './yield';

// The fast, seekable preview and its final render use the same page
// function. Direct sources can be reused unchanged by copy-on-write history.
export async function renderPages(
  source: PcmAudio,
  read: (start: number, count: number) => Float32Array[],
  signal: AbortSignal,
  progress: (fraction: number) => void,
  direct?: PcmAudio,
  sourcePeaks?: PcmAudio['sourcePeaks'],
) {
  const pages: Float32Array[][] = source.planes.map(() => []);
  let peak = 0,
    overs = 0,
    deadline = performance.now() + 6;
  for (let p = 0, start = 0; start < source.length; p++, start += PAGE_SIZE) {
    signal.throwIfAborted();
    const block =
      direct && !direct.streaming
        ? direct.planes.map((ch) => ch[p])
        : read(start, Math.min(PAGE_SIZE, source.length - start));
    for (const [c, plane] of block.entries()) {
      pages[c].push(plane);
      for (let i = 0; i < plane.length; i++) {
        const a = Math.abs(plane[i]);
        if (a > 1) overs++;
        peak = Math.max(peak, a);
      }
    }
    if (performance.now() > deadline) {
      progress(start / source.length);
      await yieldToBrowser();
      signal.throwIfAborted();
      deadline = performance.now() + 6;
    }
  }
  if (!Number.isFinite(peak)) throw Error('Invalid mix samples. Check the source and gain.');
  return { buffer: direct ?? PcmAudio.fromPages(pages, source.sampleRate, source.length, sourcePeaks), peak, overs };
}
