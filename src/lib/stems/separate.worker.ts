import { inflate } from './inflate';
import { transferablePieces } from './output';
import { unmix } from './ensemble';
import { prepareLite } from './recurrent';
import { converters, type Segment } from './segments';
import { inferSegment } from './network';
import type { StemModel } from './mix';

type Request =
  | { type: 'start'; model: StemModel; rate: number; threads: number; compat: boolean; files: ArrayBuffer[] }
  | { type: 'run'; planes: Float32Array[]; segment: Segment };

async function start(model: StemModel, threads: number, files: ArrayBuffer[], compat: boolean, rate: number) {
  const [engine, ...weights] = files;
  self.postMessage({ stage: 'Unpacking model' });
  const progress = (fraction: number) => self.postMessage({ stage: 'Preparing model', fraction });
  const step = (fraction: number) => self.postMessage({ stage: 'Separating stems', fraction });
  const starting = () => self.postMessage({ stage: 'Starting engine' });
  if (model === 'lite') {
    const [runtime, network] = await Promise.all([inflate([engine], compat), inflate(weights, compat)]);
    starting();
    const lite = await prepareLite(runtime, network, rate, true);
    return async (planes: Float32Array[]) => lite(planes);
  }
  if (model === 'umx') {
    const runtime = await inflate([engine], compat);
    starting();
    const { infer, dsp } = await unmix(runtime, weights, threads, compat, progress, step);
    convert = converters(rate, model, dsp);
    return (planes: Float32Array[]) => inferSegment(planes, model, infer, dsp);
  }
  const [runtime, network, { detail }] = await Promise.all([
    inflate([engine], compat),
    inflate(weights, compat),
    import('./detail'),
  ]);
  starting();
  const infer = await detail(runtime, network, step);
  return (planes: Float32Array[]) => inferSegment(planes, model, infer);
}

let infer: Awaited<ReturnType<typeof start>>, convert: ReturnType<typeof converters>;
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.type === 'start') {
      convert = converters(data.rate, data.model);
      infer = await start(data.model, data.threads, data.files, data.compat, data.rate);
      self.postMessage({ ready: true });
    } else {
      const { planes, segment } = data;
      const input = convert.read(planes, segment);
      const predictions = await infer(input);
      const samples = convert.write(predictions, segment);
      for (const channel of samples) {
        for (let i = 0; i < channel.length; i++)
          if (!Number.isFinite(channel[i])) throw Error('Invalid model output. Try another mode.');
      }
      const pieces = transferablePieces(samples, segment);
      self.postMessage({ pieces }, { transfer: pieces.flatMap((part) => part.samples.map((x) => x.buffer)) });
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not separate this recording.' });
  }
};

// Do not transfer the only copy of a model until the receiver is installed.
self.postMessage({ listening: true });
