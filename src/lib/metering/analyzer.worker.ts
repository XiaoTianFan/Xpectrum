import { MeterFeed, type FeedCommand } from './feed';
import type { Readings } from './analyzer';
import { AnalysisGroup } from './analysisGroup';
import { recycledPlanes, type ComparisonBlock } from './comparison';
import type { MeterId } from './catalog';
import type { Settings } from './settings';

export interface Request {
  id: number;
  generation: number;
  rate: number;
  enabled: MeterId[];
  end: boolean;
  samples: Float32Array[];
  comparison?: ComparisonBlock;
  settings?: Settings;
  resets?: MeterId[];
}

export interface Response {
  id: number;
  generation: number;
  samples: Float32Array[];
  readings: Readings;
}

let analyzer: AnalysisGroup;
let session = -1;
const stream = new MeterFeed(frame => self.postMessage(frame));
self.onmessage = ({ data }: MessageEvent<Request | FeedCommand>) => {
  if ('kind' in data) return stream.command(data);
  const { id, generation } = data;
  if (session !== generation) {
    analyzer = new AnalysisGroup();
    session = generation;
  }
  const readings = analyzer.analyze(data);
  const samples = recycledPlanes(data.samples, data.comparison);
  // Return the input storage to the producer. Readouts are compact snapshots,
  // never the worker's filter delay lines or its FFT scratch memory.
  self.postMessage({ id, generation, samples, readings } satisfies Response,
    { transfer: samples.map(s => s.buffer) as ArrayBuffer[] });
};
