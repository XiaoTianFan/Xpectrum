import { loadConvolution } from '../processors/convolution';
import { loadOversampler } from '../processors/oversample';
import { Measurements, renderedPeaks } from '../processors/measurements';
import { systemPath } from './systems';
import { micPath } from './microphones';
import type { Hardware } from './hardware';
import { emulate } from './acoustics';
import { engine } from './codec';

type Job = { sourceId: number; rate: number; effect: Hardware; planes: Float32Array[] };
let convolution: ReturnType<typeof loadConvolution>;
let sampler: ReturnType<typeof loadOversampler>;
const measured = new Measurements();
self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const { planes, rate, effect } = data;
    const path = effect.kind === 'microphone' ? micPath(effect) : systemPath(effect);
    const [filters, oversampler, converter] = await Promise.all([
      (convolution ??= loadConvolution()),
      path.nonlinear && !path.bypass && effect.character ? (sampler ??= loadOversampler()) : undefined,
      path.phone && rate !== 8000 ? engine('converter') : undefined,
    ]);
    const cache = measured.forSource(data.sourceId, effect.kind);
    let last = -1;
    const result = emulate(
      planes,
      rate,
      effect,
      path,
      { convolution: filters, oversampler, converter, cache },
      (progress) => {
        const n = Math.floor(progress * 100);
        if (n > last) {
          last = n;
          self.postMessage({ progress });
        }
      },
    );
    self.postMessage({ ...result, planes, ...renderedPeaks(planes) }, { transfer: planes.map((p) => p.buffer) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'Unable to model this device.' });
  }
};
