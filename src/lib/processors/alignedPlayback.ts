import { extendedMix } from './mixing';
import type { AppState } from '../../store';
import { PcmAudio } from '../dsp/pcm';
import type { Offset } from './alignment';
import { alignedStream } from './retime';

// Reuse the linked-channel, pitch-preserving overlap renderer. PCM pages
// are produced on demand and an edit can never reuse a stale source.
const streams = new WeakMap<Offset, WeakMap<PcmAudio, PcmAudio>>();

export function alignedAudio(audio: PcmAudio, take?: Offset) {
  if (!take?.map || !audio) return audio;
  let cache = streams.get(take);
  if (!cache) streams.set(take, (cache = new WeakMap()));
  let stream = cache.get(audio);
  if (!stream) cache.set(audio, (stream = alignedStream(audio, take.map)));
  return stream;
}

export function activeAlignment(s: AppState) {
  return (s.alignmentPreview ?? s.alignment)?.offsets[s.activeRecording];
}

export function playbackMap(s: AppState) {
  if (extendedMix(s)) return undefined;
  if (!s.alignmentPreview && s.monitor?.kind === 'rendered' && s.monitor.listen && s.monitor.map) return s.monitor.map;
  return activeAlignment(s)?.map;
}
