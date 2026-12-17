import { Analyzer, type Readings } from './analyzer';
import type { MeterId } from './catalog';
import type { Settings } from './settings';

export interface Request {
  id: number;
  generation: number;
  rate: number;
  enabled: MeterId[];
  end: boolean;
  samples: Float32Array[];
  settings?: Settings;
  resets?: MeterId[];
}

export interface Response {
  id: number;
  generation: number;
  samples: Float32Array[];
  readings: Readings;
}

let analyzer: Analyzer;
let session = -1;
self.onmessage = ({ data }: MessageEvent<Request>) => {
  const { id, rate, enabled, generation, samples } = data;
  if (session !== generation || analyzer.rate !== rate) {
    analyzer = new Analyzer(rate);
    session = generation;
  }
  analyzer.configure(data.settings, data.resets);
  const readings = analyzer.process(samples, enabled, data.end);
  // Return the input storage to the producer. Readouts are compact snapshots,
  // never the worker's filter delay lines or its FFT scratch memory.
  self.postMessage({ id, generation, samples, readings } satisfies Response,
    { transfer: samples.map(s => s.buffer) as ArrayBuffer[] });
};
