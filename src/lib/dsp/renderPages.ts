import { PAGE_SIZE, PcmAudio } from './pcm';
import { cachedLevels, pageLevels, rememberLevels } from './sampleLevels';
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
  signal.throwIfAborted();
  const existing = direct && cachedLevels(direct);
  if (existing && Number.isFinite(existing.peak)) return { buffer: direct, peak: existing.peak, overs: existing.count };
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
    for (let c = 0; c < block.length; c++) {
      const plane = block[c];
      const level = pageLevels(plane);
      peak = Math.max(peak, level.peak);
      overs += level.count;
      if (!direct) pages[c].push(plane);
    }
    if (performance.now() > deadline) {
      progress(start / source.length);
      await yieldToBrowser();
      signal.throwIfAborted();
      deadline = performance.now() + 6;
    }
  }
  if (!Number.isFinite(peak)) throw Error('Invalid mix samples. Check the source and gain.');
  const buffer = direct ?? PcmAudio.fromPages(pages, source.sampleRate, source.length, sourcePeaks);
  rememberLevels(buffer, peak, overs);
  return { buffer, peak, overs };
}
