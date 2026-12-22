import type { PcmAudio } from '../dsp/pcm';
import type { Search } from './alignment';

export function sendTake(worker: Worker, audio: PcmAudio, reference: boolean, options: Search) {
  // Use the more energetic channel. Summing polarity-inverted stereo
  // into a mono buffer would erase exactly the signal we need to match.
  let best = 0,
    ch = 0;
  audio.planes.forEach((pages, c) => {
    let energy = 0;
    for (const page of pages) for (let i = 0; i < page.length; i += 17) energy += page[i] ** 2;
    if (energy > best) {
      best = energy;
      ch = c;
    }
  });
  const x = new Float32Array(audio.length);
  audio.copyTo(x, 0, ch, 0, audio.length);
  worker.postMessage({ reference, options, audio: { x, rate: audio.sampleRate } }, [x.buffer]);
}
