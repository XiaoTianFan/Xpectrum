import { fillAhead, serviceAhead } from './ahead';
import { Readers, type Source } from './source';
import type { Planes } from './render';
self.onmessage = ({ data }: MessageEvent<Source[]>) => {
  const readers = new Readers(2048);
  const tasks = data.map(({ ahead, ...source }) => {
    const reader = readers.get(source);
    const { period, step } = source.filter;
    const frames = Math.round((source.length * period) / step + 1e-5);
    const render = (first: number, end: number, output: Planes, offset: number) => {
      for (let i = first; i < end; ) {
        const count = reader.read(i, Math.min(2048, end - i));
        output[0].set(reader.left.subarray(0, count), offset);
        if (output[1]) output[1].set(reader.right.subarray(0, count), offset);
        offset += count;
        i += count;
      }
    };
    return (distance: number) => fillAhead(ahead, reader.mode, frames, distance, render);
  });
  serviceAhead(data[0].ahead.wake, tasks);
};
