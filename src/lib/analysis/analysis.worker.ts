import { createAnalysis } from './extract';

let job: ReturnType<typeof createAnalysis>;
self.onmessage = ({ data }) => {
  try {
    if (data.options) job = createAnalysis(data.rate, data.length, data.options);
    else if (data.chunk) job.push(data.chunk);
    else if (data.finish) {
      const result = job.finish();
      self.postMessage({ result }, { transfer: Object.values(result.series).map(x => x.buffer) });
      return;
    }
    self.postMessage({ ready: true });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
