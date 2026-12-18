import { clip } from './clipper';
import { deess, declip, fade, image, trimGate, type Trace } from './dynamics';
import { selectionSpans } from '../dsp/playbackLoop';
import { equalize } from './eq';
import { applyGate } from './gate';
import { reachTarget, type TargetReport } from './target';
import type { Effect } from './model';
import { repair, type Region } from './repair';
import { declick, denoise, dehum } from './restore';
import type { Point } from './warp';
import type { SampleSpan } from '../dsp/audition';
import { retime } from './retime';

type Job = { planes: Float32Array[]; rate: number; effect: Effect; region: Region; span: SampleSpan };
const progress = (progress: number) => self.postMessage({ progress });

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  const { rate, effect, region, span } = data;
  let { planes } = data;
  try {
    let report: TargetReport, note: string, map: Point[], trace: Trace;
    const partial = (c: number) => (n: number) => progress((c + n) / planes.length);
    switch (effect.kind) {
      case 'eq':
        equalize(planes, rate, effect);
        break;
      case 'gate': {
        const envelope = applyGate(planes, rate, effect);
        if (effect.trim) ({ planes, map, note } = trimGate(planes, rate, envelope, effect));
        break;
      }
      case 'deess':
        trace = deess(planes, rate, effect);
        break;
      case 'clipper':
        ({ trace, note } = clip(planes, rate, effect));
        break;
      case 'declip':
        ({ trace, note } = declip(planes, rate, effect));
        break;
      case 'image':
        planes = image(planes, rate, effect);
        break;
      case 'fade':
        fade(planes, selectionSpans(region.selections, planes[0].length), effect);
        break;
      case 'loudness':
        report = reachTarget(planes, rate, effect, progress);
        break;
      case 'repair':
        planes = planes.map((x, c) => repair(x, rate, effect, region, partial(c)));
        break;
      case 'denoise':
        planes = planes.map((x, c) => denoise(x, effect, partial(c), c));
        break;
      case 'declick': {
        const results = planes.map((x) => declick(x, rate, effect));
        planes = results.map((r) => r.samples);
        note = results.map((r) => r.count).join(' / ') + ' repairs by channel';
        break;
      }
      case 'dehum':
        ({ planes, note } = dehum(planes, rate, effect, progress));
        break;
      case 'pitch':
      case 'stretch': {
        const init = async () => (await import('virtual:offline-stretch')).default();
        ({ planes, map } = await retime(planes, rate, effect, span, progress, init));
        break;
      }
    }
    let peak = 0,
      overs = 0;
    for (const plane of planes) {
      for (let i = 0; i < plane.length; i++) {
        const value = Math.abs(plane[i]);
        peak = Math.max(peak, value);
        if (value > 1) overs++;
      }
    }
    if (!Number.isFinite(peak)) throw Error('Invalid audio output. Reduce the gain or check the source.');
    self.postMessage({ planes, peak, overs, trace, report, note, map }, { transfer: planes.map((x) => x.buffer) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Unable to process this recording.' });
  }
};
