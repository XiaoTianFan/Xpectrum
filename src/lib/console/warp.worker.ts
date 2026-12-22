import { renderWarp, type WarpRequest, type WarpResponse } from './warpRender';
import { sharedPCM } from '../dsp/pcm';

const send = (data: WarpResponse, transfer: ArrayBuffer[] = []) => self.postMessage(data, { transfer });
self.onmessage = async ({ data }: MessageEvent<WarpRequest>) => {
  try {
    const pages = await renderWarp(data, (progress) => send({ progress }));
    send({ pages }, sharedPCM ? [] : [...new Set(pages.flat().map((p) => p.buffer as ArrayBuffer))]);
  } catch (e) {
    send({ error: e instanceof Error ? e.message : 'Unable to stretch the selected clip.' });
  }
};
