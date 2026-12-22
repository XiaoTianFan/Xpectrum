import type { SelectionArea } from '../../store';
import { PlaybackLoop, selectionSpans, type PlaybackSource } from '../dsp/playbackLoop';
import type { PcmAudio } from '../dsp/pcm';
import type { ExportOptions } from './pcm';

// Consume exactly one pass of the playback reader. Source times remain
// available for picture cuts while offset addresses the joined audio.
export function exportPlan(audio: PcmAudio, selections: SelectionArea[],
  { scope, loopPass, gainEdges }: Pick<ExportOptions, 'scope' | 'loopPass' | 'gainEdges'>) {
  if (scope !== 'all' && !selections.length) throw new Error('Draw a selection in Editor first.');
  if (scope === 'inverse' || scope === 'regions') {
    const source = new PlaybackLoop(audio, selections, scope === 'inverse' ? 'invert' : 'solo', !!loopPass, gainEdges);
    return { source, ranges: source.ranges };
  }
  const ranges = selectionSpans(scope === 'all' ? [] : selections, audio.length);
  return { source: audio, ranges: ranges.map(r => ({ ...r, offset: r.start })) };
}

export function sourceBlock(audio: PlaybackSource, start: number, count: number, channel: ExportOptions['channel']) {
  const planes = audio.planes.map((_, c) => audio.read(c, start, count));
  if (channel === 'source' || planes.length === 1) return planes;
  const [left, right] = planes;
  if (channel === 'left' || channel === 'right') return [channel === 'left' ? left : right];
  const sign = channel === 'side' ? -1 : 1;
  for (let i = 0; i < count; i++) left[i] = (left[i] + sign * right[i]) * .5;
  return [left];
}

// Both export and audition own these blocks. Apply file gain exactly once
// after sample-rate conversion and before either rounding or compression.
export function outputGain(planes: Float32Array[], gain = 1) {
  if (gain !== 1) for (const p of planes) for (let i = 0; i < p.length; i++) p[i] *= gain;
  return planes;
}

export { chunks, convertedFrames, Resampler, type Chunk } from '../dsp/resample';
