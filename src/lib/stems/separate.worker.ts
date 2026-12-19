import * as ort from 'onnxruntime-web/wasm';
import runtimeModule from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasm from 'virtual:stem-runtime';
import drums from './weights/drums0.onnx.bin?url';
import bass from './weights/bass0.onnx.bin?url';
import other from './weights/other0.onnx.bin?url';
import vocals from './weights/vocals0.onnx.bin?url';
import detail0 from './weights/scnet0.onnx.bin?url';
import detail1 from './weights/scnet1.onnx.bin?url';
import { createInference } from './inference';
import { converters, type Segment } from './segments';
import { inferSegment, type Infer } from './network';
import type { StemModel } from './mix';

type Request =
  | { type: 'start'; model: StemModel; rate: number; threads: number }
  | { type: 'run'; planes: Float32Array[]; segment: Segment };

// Load only the chosen graph(s). The two parts of SCNet form one gzip
// stream. Inflate in order without holding a second copy of all the input.
async function bytes(urls: string[], progress: (url: string, fraction: number, bytes?: number) => void) {
  const responses = await Promise.all(
    urls.map(async (url) => {
      const r = await fetch(url, { cache: import.meta.env.DEV ? 'default' : 'force-cache' });
      if (!r.ok) throw Error('Could not download the separator. Check your connection and retry.');
      return r;
    }),
  );
  if (import.meta.env.DEV && urls[0] === wasm) {
    const buffer = await responses[0].arrayBuffer();
    progress(urls[0], 1);
    return new Uint8Array(buffer);
  }
  if (typeof DecompressionStream === 'function' && responses.every((r) => r.body)) {
    const readers = responses.map((r) => r.body.getReader());
    let i = 0,
      received = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { value, done } = await readers[i].read();
        if (done) {
          progress(urls[i], 1);
          received = 0;
          if (++i === readers.length) controller.close();
        } else {
          controller.enqueue(value);
          received += value.length;
          const length = Number(responses[i].headers.get('content-length'));
          progress(urls[i], length > 0 ? Math.min(1, received / length) : 0, value.byteLength);
        }
      },
      cancel() {
        for (const r of readers) void r.cancel();
      },
    });
    return new Uint8Array(await new Response(stream.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  }
  const { gunzipSync } = await import('fflate');
  const buffers = await Promise.all(responses.map((r) => r.arrayBuffer()));
  urls.forEach((url) => progress(url, 1));
  return gunzipSync(new Uint8Array(await new Blob(buffers).arrayBuffer()));
}

// Pthreads load ORT's own module, never this worker. Sessions are reused
// across the track and released with the worker, including on cancellation.
async function start(model: StemModel, threads: number): Promise<Infer> {
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.wasmPaths = { mjs: new URL(runtimeModule, self.location.href).href };
  ort.env.wasm.proxy = false;
  const fast = model === 'umx';
  const files = fast ? [[drums], [bass], [other], [vocals]] : [[detail0, detail1]];
  const groups = [[wasm], ...files];
  const loaded = new Map(groups.flat().map((url) => [url, 0]));
  let pct = 0,
    transferred = 0;
  const progress = (url: string, portion: number, size = 0) => {
    transferred += size;
    loaded.set(url, portion);
    const next = Math.floor((100 * [...loaded.values()].reduce((a, b) => a + b, 0)) / loaded.size);
    if (next <= pct) return;
    pct = next;
    const stage = 'Loading model' + (transferred ? ' · ' + (transferred / 1e6).toFixed(1) + ' MB' : '');
    self.postMessage({ stage, fraction: (0.07 * pct) / 100 });
  };
  const [runtime, ...graphs] = await Promise.all(groups.map((urls) => bytes(urls, progress)));
  ort.env.wasm.wasmBinary = runtime;
  self.postMessage({ stage: 'Preparing model', fraction: 0.07 });
  return createInference(model, graphs, (value) =>
    self.postMessage({ stage: 'Preparing model', fraction: 0.07 + 0.03 * value }),
  );
}

let infer: Infer, convert: ReturnType<typeof converters>, model: StemModel;
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.type === 'start') {
      model = data.model;
      convert = converters(data.rate);
      infer = await start(model, data.threads);
      self.postMessage({ ready: true });
    } else {
      const { planes, segment } = data;
      const input = convert.read(planes, segment);
      const predictions = await inferSegment(input, model, infer);
      const samples = convert.write(predictions, segment);
      for (const channel of samples) {
        for (let i = 0; i < channel.length; i++)
          if (!Number.isFinite(channel[i])) throw Error('Invalid model output. Try another mode.');
      }
      self.postMessage({ samples }, { transfer: samples.map((x) => x.buffer) });
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not separate this recording.' });
  }
};
