import { learnTexture } from './roomTexture';
import type { RoomInput } from './ambienceMatch';

self.onmessage = ({ data }: MessageEvent<RoomInput>) => {
  try {
    const texture = learnTexture(data, (progress) => self.postMessage({ progress }));
    self.postMessage({ texture }, { transfer: [...texture.fixed, ...texture.changing].map((x) => x.buffer) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'Could not learn this background.' });
  }
};
