import { equalize } from './eq';
import { applyGate } from './gate';
import { reachTarget, type TargetReport } from './target';
import type { Effect } from './model';

type Job = { planes: Float32Array[]; rate: number; effect: Effect };

self.onmessage = ({ data }: MessageEvent<Job>) => {
  const { planes, rate, effect } = data;
  try {
    let report: TargetReport;
    if (effect.kind === 'eq') equalize(planes, rate, effect);
    if (effect.kind === 'gate') applyGate(planes, rate, effect);
    if (effect.kind === 'loudness') report = reachTarget(planes, rate, effect, progress => self.postMessage({ progress }));
    let peak = 0;
    for (const plane of planes) {
      for (let i = 0; i < plane.length; i++) peak = Math.max(peak, Math.abs(plane[i]));
    }
    if (!Number.isFinite(peak)) throw Error('Invalid audio output. Reduce the gain or check the source.');
    self.postMessage({ planes, peak, report }, { transfer: planes.map(x => x.buffer) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Unable to process this recording.' });
  }
};
