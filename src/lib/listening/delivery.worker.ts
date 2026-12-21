import { measure, type Levels } from '../processors/target';
import { loadDetector } from '../processors/trueCeiling';
import { engine } from './codec';
import { convertDelivery } from './convert';
import { lossy, type Encoding } from './stream';
import { codecSpectrum } from './spectrum';

type Job = { planes: Float32Array[]; rate: number; settings: Encoding; before?: Levels };
let detector: ReturnType<typeof loadDetector>;
self.onmessage = async ({ data }: MessageEvent<Job>) => {
  const { planes, rate, settings: v } = data;
  try {
    const [codec, converter, meter] = await Promise.all([
      lossy(v.codec) ? engine(v.codec) : undefined,
      v.rate && v.rate !== rate ? engine('converter') : undefined,
      data.before ? undefined : (detector ??= loadDetector()),
    ]);
    const before = data.before ?? measure(planes, rate, meter);
    self.postMessage({ before });
    const spectrum = codecSpectrum(planes, rate);
    const result = convertDelivery(planes, rate, v, codec, converter, (page, from) => {
      spectrum.push(page, from);
      self.postMessage({ page, from }, { transfer: page.map((x) => x.buffer) });
    });
    self.postMessage({ result: { ...result, spectrum: spectrum.finish() } });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Unable to simulate the delivery codec.' });
  }
};
