import type { AudioSlice, Search } from './alignment';
import { findAlignments } from './phraseAlignment';

let reference: AudioSlice;
self.onmessage = ({ data }: MessageEvent<{ audio: AudioSlice; reference: boolean; options: Search }>) => {
  if (data.reference) reference = data.audio;
  else self.postMessage(findAlignments(reference, data.audio, data.options));
};
