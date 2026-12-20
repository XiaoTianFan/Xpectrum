import { PAGE_SIZE, PcmAudio } from '../dsp/pcm';
import { yieldToBrowser } from '../dsp/yield';

const silence = new Float32Array(PAGE_SIZE);

// All difference-enabled effects preserve the layout and sample clock.
// Compare the final rounded samples, including corrections after clipping,
// and share silence where no edit occurred. A sparse repair on a long file
// should cost only its changed pages, even on the first audition.
export async function differenceAudio(dry: PcmAudio, wet: PcmAudio, restored: boolean, signal: AbortSignal) {
  if (
    dry.streaming ||
    wet.streaming ||
    dry.length !== wet.length ||
    dry.sampleRate !== wet.sampleRate ||
    dry.numberOfChannels !== wet.numberOfChannels
  )
    throw Error('The original and edited signals must have the same length and channels.');
  signal.throwIfAborted();
  let deadline = performance.now() + 4;
  const pages: Float32Array[][] = [];
  for (let c = 0; c < dry.numberOfChannels; c++) {
    const channel: Float32Array[] = [];
    const positive = (restored ? wet : dry).planes[c],
      negative = (restored ? dry : wet).planes[c];
    for (let i = 0; i < positive.length; i++) {
      const a = positive[i],
        b = negative[i];
      let j = 0;
      if (a === b) j = a.length;
      else while (j < a.length && a[j] === b[j]) j++;
      if (j === a.length) channel.push(j === PAGE_SIZE ? silence : silence.subarray(0, j));
      else {
        const out = new Float32Array(a.length);
        for (; j < a.length; j++) out[j] = a[j] - b[j];
        channel.push(out);
      }
      if (performance.now() >= deadline) {
        await yieldToBrowser();
        signal.throwIfAborted();
        deadline = performance.now() + 4;
      }
    }
    pages.push(channel);
  }
  return PcmAudio.fromPages(pages, dry.sampleRate, dry.length);
}
