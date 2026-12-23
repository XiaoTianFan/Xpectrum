import { assemble, type BuildRequest } from './sampleAssembly';
import { factorySample, type FactorySample } from './sampleBank';
import { prepareLevels } from './sampleData';
import { inspectSample, inspectTuning } from './sampleAnalysis';
export type SampleTask =
  | BuildRequest
  | { kind: 'sound'; which: FactorySample }
  | { kind: 'levels'; planes: Float32Array[] }
  | { kind: 'roots'; planes: Float32Array[]; rate: number; edges: number[] }
  | { kind: 'inspect'; planes: Float32Array[]; rate: number; start: number; end: number };
self.onmessage = ({ data }: MessageEvent<SampleTask>) => {
  try {
    if (data.kind === 'sound' || data.kind === 'assemble') {
      const result = data.kind === 'sound' ? factorySample(data.which) : assemble(data);
      const value = result.sample;
      self.postMessage(
        { value: data.kind === 'sound' ? value : result },
        {
          transfer: [...value.planes, ...value.levels.flat()]
            .map((a) => a.buffer)
            .filter((b) => b instanceof ArrayBuffer),
        },
      );
    } else if (data.kind === 'levels') {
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
    } else if (data.kind === 'roots') {
      self.postMessage({ value: inspectTuning(data.planes, data.rate, data.edges) });
    } else {
      self.postMessage({ value: inspectSample(data.planes, data.rate, data.start, data.end) });
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Unable to prepare the sample.' });
  }
};
