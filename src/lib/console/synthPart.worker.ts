import { renderPart, type PartJob } from './synthPart';
self.onmessage = ({ data: job }: MessageEvent<PartJob>) => {
  const value = renderPart(job, typeof SharedArrayBuffer !== 'undefined' && !!self.crossOriginIsolated);
  const buffer = value.data.buffer;
  self.postMessage(value, { transfer: buffer instanceof ArrayBuffer ? [buffer] : [] });
};
