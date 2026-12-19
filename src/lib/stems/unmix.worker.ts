import { prepareGroup } from './unmix';
import type { Infer } from './network';

let predict: Infer;
self.onmessage = async ({ data }) => {
  try {
    if (data.weights) {
      predict = (await prepareGroup(data.engine, data.offset, data.weights, false)).predict;
      self.postMessage({ ready: true });
    } else {
      const out = await predict(data.input, data.frames);
      self.postMessage({ out }, { transfer: out.map((x) => x.buffer) });
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Fast separator unavailable.' });
  }
};

// Do not transfer the only copy of a model until the receiver is installed.
self.postMessage({ listening: true });
