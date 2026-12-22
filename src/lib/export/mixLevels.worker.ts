import { MeasureMix, type MeasureBlock } from './mixDetector';
const meter = new MeasureMix();
self.onmessage = ({ data }: MessageEvent<MeasureBlock>) => {
  try {
    self.postMessage(meter.push(data));
  } catch (err) {
    self.postMessage({ error: (err as Error).message });
  }
};
