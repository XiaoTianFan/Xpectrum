import { align, type AudioSlice } from './alignment';

let reference: AudioSlice;
self.onmessage = ({ data }: { data: { audio: AudioSlice; reference: boolean } }) => {
  if (data.reference) reference = data.audio;
  else self.postMessage(align(reference, data.audio));
};
