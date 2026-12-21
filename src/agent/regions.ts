import type { AudioHistoryState, SelectionArea } from '../store';
import { frequencyToNormalized, normalizedToFrequency } from '../lib/spectrogramView';
import { shiftedRegion, type Match } from '../lib/similarity';
import type { Args } from './catalog';
import { get, check, type Job } from './jobs';

type Shape = Args<'select'>['regions'][number];
export function makeRegion(r: Shape, audio: AudioHistoryState): SelectionArea {
  const { duration, sampleRate } = audio;
  const x = (s: number) => {
    check(s <= duration, 'Time exceeds recording duration.');
    return s / duration;
  };
  const y = (hz: number) => {
    check(hz <= sampleRate / 2, 'Frequency exceeds Nyquist.');
    return frequencyToNormalized(hz, sampleRate);
  };
  const area: SelectionArea = {
    id: crypto.randomUUID(),
    type: r.type,
    channels: 'all',
    coordinateSpace: 'channel-local',
    startX: 0,
    endX: 1,
    startY: 0,
    endY: 1,
    sourcePane: 0,
  };
  if ('start' in r) {
    check(r.end > r.start, 'End must follow start.');
    area.startX = x(r.start);
    area.endX = x(r.end);
  }
  if ('low' in r) {
    check(r.high > r.low, 'High must exceed low.');
    area.startY = y(r.high);
    area.endY = y(r.low);
  }
  if ('points' in r) {
    const points = (area.points = r.points.map((p) => ({ x: x(p.time), y: y(p.hz) })));
    area.startX = Math.min(...points.map((p) => p.x));
    area.endX = Math.max(...points.map((p) => p.x));
    area.startY = Math.min(...points.map((p) => p.y));
    area.endY = Math.max(...points.map((p) => p.y));
    if (r.type === 'brush') {
      const center = r.points[0].hz;
      area.brushSizeXNorm = Math.min(2, (2 * r.radiusSeconds) / duration);
      area.brushSizeYNorm =
        2 *
        Math.max(
          y(Math.max(0, center - r.radiusHz)) - y(center),
          y(center) - y(Math.min(sampleRate / 2, center + r.radiusHz)),
        );
    } else check(area.endX > area.startX && area.endY > area.startY, 'Lasso has no area.');
  }
  return area;
}

export function describeRegion(r: SelectionArea, audio: AudioHistoryState, points = false) {
  const time = (x: number) => x * audio.duration;
  const freq = (y: number) => normalizedToFrequency(y, audio.sampleRate);
  const path = r.points;
  let x0 = Math.min(r.startX, r.endX),
    x1 = Math.max(r.startX, r.endX);
  let y0 = Math.min(r.startY, r.endY),
    y1 = Math.max(r.startY, r.endY);
  for (const p of path ?? []) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  const rx = (r.brushSizeXNorm ?? 0) / 2,
    ry = (r.brushSizeYNorm ?? 0) / 2;
  if (r.type === 'brush') {
    x0 = Math.max(0, x0 - rx);
    x1 = Math.min(1, x1 + rx);
    y0 = Math.max(0, y0 - ry);
    y1 = Math.min(1, y1 + ry);
  }
  return {
    id: r.id,
    type: r.type,
    channels: r.channels ?? 'all',
    start: r.type === 'frequency' ? 0 : time(x0),
    end: r.type === 'frequency' ? audio.duration : time(x1),
    low: r.type === 'time' ? 0 : freq(y1),
    high: r.type === 'time' ? audio.sampleRate / 2 : freq(y0),
    pointCount: path?.length,
    points: points && path ? path.map((p) => ({ time: time(p.x), hz: freq(p.y) })) : undefined,
  };
}

export function select(args: Args<'select'>, source: AudioHistoryState) {
  const s = get();
  const { regions, action } = args;
  if (action === 'clear' || action === 'invert') {
    check(!regions, 'Omit regions when clearing or inverting.');
    if (action === 'clear') s.clearSelections();
    else {
      check(s.selections.length, 'Select a region before inverting.');
      s.invertSelection();
    }
    return;
  }
  check(regions, 'This action requires regions.');
  const next = regions.map((r) => makeRegion(r, source));
  s.beginEdit();
  try {
    if (action === 'replace' && s.selectionInverted) s.invertSelection();
    s.setRegions(action === 'add' ? [...s.selections, ...next] : next);
  } finally {
    s.endEdit();
  }
}

export async function similar(args: Args<'find_similar'>, source: AudioHistoryState, job: Job) {
  const s = get();
  const seed = s.selections.at(-1);
  check(seed && !s.selectionInverted, 'Select a non-inverted seed region first.');
  const spectrum = source.spectrogram;
  const worker = new Worker(new URL('../lib/similar.worker.ts', import.meta.url), { type: 'module' });
  let stop: () => void;
  try {
    const hits = await new Promise<Match[]>((resolve, reject) => {
      stop = () => reject(job.signal.reason);
      job.signal.addEventListener('abort', stop, { once: true });
      let index = 0;
      worker.onerror = worker.onmessageerror = () => reject(Error('Could not search this selection.'));
      worker.onmessage = ({ data }) => {
        if (data.next) {
          const levels = spectrum.tiles[index++].levels;
          job.update(index / spectrum.tiles.length);
          worker.postMessage({ levels, last: index === spectrum.tiles.length });
        } else if (data.error) reject(Error(data.error));
        else resolve(data.hits);
      };
      worker.postMessage({
        samples: source.audioBuffer.length,
        frames: spectrum.frames,
        channels: spectrum.channels,
        selections: s.selections,
        allBands: args.allBands,
      });
    });
    job.signal.throwIfAborted();
    const chosen = hits.filter((h) => h.score >= args.threshold).slice(0, args.limit);
    const found = chosen.map((h) => shiftedRegion(seed, h, crypto.randomUUID()));
    if (args.add && found.length) {
      const now = get();
      check(
        now.selections === s.selections &&
          !now.selectionInverted &&
          now.audioHistory[now.currentHistoryIndex] === source,
        'Selection changed while searching.',
        'STALE_REVISION',
      );
      s.setRegions([...s.selections, ...found]);
    }
    return {
      matches: found.map((r, i) => ({ score: chosen[i].score, ...describeRegion(r, source) })),
      added: args.add ? found.length : 0,
    };
  } finally {
    job.signal.removeEventListener('abort', stop);
    worker.terminate();
  }
}
