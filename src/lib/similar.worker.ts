import { buildGrid, findSimilar } from './similarity';
import type { SelectionArea } from '../store';

type Job = { frames: number; channels: number; samples: number; selections: SelectionArea[]; allBands: boolean };
let grid: ReturnType<typeof buildGrid>, job: Job;
self.onmessage = ({ data }: MessageEvent<Job | { levels: Uint16Array; last: boolean }>) => {
  try {
    if ('frames' in data) {
      job = data;
      grid = buildGrid(job.frames, job.channels, job.samples);
    } else {
      grid.append(data.levels);
      if (data.last) {
        self.postMessage({ hits: findSimilar(grid.finish(), job.selections, job.allBands) });
        return;
      }
    }
    self.postMessage({ next: true });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not search the recording.' });
  }
};
