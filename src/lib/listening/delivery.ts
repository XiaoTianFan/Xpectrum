import { PAGE_SIZE, PcmAudio } from '../dsp/pcm';
import type { Levels } from '../processors/target';
import { shareRender } from '../processors/renderTask';
import { copyForWorker } from '../processors/transfer';
import { sameEncoding, type Encoding, type Streaming } from './stream';
import type { CodecSpectrum } from './spectrum';
import { playbackGain } from './streamLevels';

export type Delivery = {
  decoded: PcmAudio;
  before: Levels;
  spectrum: CodecSpectrum;
  kbps?: number;
  clipped: number;
  dual: boolean;
};
type PartialDelivery = {
  pages: readonly (readonly Float32Array[])[];
  before: Levels;
  through: number;
  settings: Encoding;
};
const measuring = new WeakMap<PcmAudio, PartialDelivery>();
const measured = new WeakMap<PcmAudio, Levels>();
let spare: Worker, expiry: ReturnType<typeof setTimeout>;

// Key the expensive stage by PCM revision and encoding only. Playback
// policy, gain and headroom never require another encode.
export const deliver = shareRender<PcmAudio, Encoding, Delivery>(
  sameEncoding,
  async (audio, settings, { signal, update }) => {
    const rate = audio.sampleRate;
    const planes = await copyForWorker(audio, signal);
    signal.throwIfAborted();
    clearTimeout(expiry);
    const worker = spare ?? new Worker(new URL('./delivery.worker.ts', import.meta.url), { type: 'module' });
    spare = undefined;
    const pages: Float32Array[][] = planes.map(() => []);
    const current: PartialDelivery = { settings, pages, through: 0, before: measured.get(audio) };
    measuring.set(audio, current);
    let stop: () => void;
    let reusable = false;
    try {
      return await new Promise<Delivery>((resolve, reject) => {
        stop = () => reject(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        worker.onerror = worker.onmessageerror = () =>
          reject(Error('Streaming worker unavailable. Reload or try a shorter file.'));
        worker.onmessage = ({ data }) => {
          if (signal.aborted) return;
          if (data.error) return reject(Error(data.error));
          if (data.before) {
            current.before = data.before;
            measured.set(audio, data.before);
            update(0.04);
          } else if (data.page) {
            const page = data.page as Float32Array[];
            if (
              current.through !== data.from ||
              page.length !== planes.length ||
              page.some((x) => x.length !== Math.min(PAGE_SIZE, audio.length - data.from))
            )
              return reject(Error('Missing decoded audio.'));
            page.forEach((p, i) => pages[i].push(p));
            current.through += page[0].length;
            update(0.04 + (0.96 * current.through) / audio.length);
          } else if (data.result) {
            if (current.through !== audio.length || !current.before)
              return reject(Error('Incomplete delivery preview.'));
            reusable = true;
            resolve({
              ...data.result,
              before: current.before,
              decoded: PcmAudio.fromPages(pages, rate, audio.length, audio.sourcePeaks),
            });
          }
        };
        worker.postMessage(
          { planes, rate, settings, before: current.before },
          planes.map((x) => x.buffer),
        );
      });
    } finally {
      if (measuring.get(audio) === current) measuring.delete(audio);
      signal.removeEventListener('abort', stop);
      worker.onerror = worker.onmessageerror = worker.onmessage = null;
      if (!reusable || signal.aborted) worker.terminate();
      else {
        clearTimeout(expiry);
        spare?.terminate();
        spare = worker;
        expiry = setTimeout(() => {
          spare?.terminate();
          spare = undefined;
        }, 15000);
      }
    }
  },
  true,
  350,
);

// Publish only exact decoded pages with ample transport lookahead. A seek
// outside the prefix suspends early audition until that point arrives.
// Limit mode needs the full linked envelope, so waits for the final pass.
export function deliveryPrefix(audio: PcmAudio, settings: Streaming, cached?: Delivery) {
  const partial: PartialDelivery = cached
    ? { settings, pages: cached.decoded.planes, before: cached.before, through: audio.length }
    : measuring.get(audio);
  if (!partial?.before || !partial.through || settings.policy === 'limit' || !sameEncoding(settings, partial.settings))
    return;
  const gain = 10 ** (playbackGain(partial.before, settings) / 20);
  const buffer = PcmAudio.stream(audio.sampleRate, audio.numberOfChannels, audio.length, PAGE_SIZE, (from, count) =>
    partial.pages.map((channel, c) => {
      const page = channel[from / PAGE_SIZE];
      // The transport can ask for distant pages before a seek notification
      // reaches React. Never index an unfinished buffer or emit silence.
      const input = page ?? audio.read(c, from, count);
      if (gain === 1) return input;
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = input[i] * gain;
      return out;
    }),
  );
  return { buffer, partial, cached };
}
