import { prepareLevels } from './sampleData';
import { inspectSample } from './sampleAnalysis';
export type SampleTask =
  | { kind: 'levels'; planes: Float32Array[] }
  | { kind: 'inspect'; planes: Float32Array[]; rate: number; start: number; end: number };
self.onmessage = ({ data }: MessageEvent<SampleTask>) => {
  try {
    if (data.kind === 'levels') {
      const value = prepareLevels(data.planes);
      self.postMessage(
        { value },
        {
          transfer: value
            .flat()
            .map((a) => a.buffer)
            .filter((b) => b instanceof ArrayBuffer),
        },
      );
    } else {
      self.postMessage({ value: inspectSample(data.planes, data.rate, data.start, data.end) });
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Unable to prepare the sample.' });
  }
};
