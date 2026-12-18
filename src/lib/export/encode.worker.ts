import { Encoder, type EncodeJob } from './encode';

const encoder = new Encoder();
self.onmessage = async ({ data }: MessageEvent<EncodeJob>) => {
  try {
    const blocks = await encoder.encode(data);
    self.postMessage({ blocks, saturated:encoder.stats.saturated }, { transfer: blocks });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
