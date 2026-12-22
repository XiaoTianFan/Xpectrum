import { PcmAudio } from '../dsp/pcm';
import { exportRecording } from '../exportAudio';
import type { ExportOptions } from './pcm';

export type LossyFile = 'mp3' | 'mp4' | 'webm';

// Codec priming and the amount the browser trims during decoding vary.
// Match a sparse set of strong samples from across the six-second preview.
// Keep the nominal delay for periodic signals with several equal fits.
export function leadingPadding(dry: Float32Array[], wet: Float32Array[], nominal: number) {
  const length = dry[0].length;
  const padding = Math.min(4096, wet[0].length - length);
  if (padding <= 0) return 0;
  const step = Math.max(1, Math.ceil(length / 192));
  const positions: number[] = [];
  const values: number[] = [];
  const channels: number[] = [];
  for (let start = 0; start < length; start += step) {
    let level = 1e-7,
      at = -1,
      selected = 0;
    for (let c = 0; c < dry.length; c++)
      for (let i = start; i < Math.min(length, start + step); i++) {
        const x = Math.abs(dry[c][i]);
        if (x > level) {
          level = x;
          at = i;
          selected = c;
        }
      }
    if (at >= 0) {
      positions.push(at);
      channels.push(selected);
      values.push(dry[selected][at]);
    }
  }
  const score = (lag: number) => {
    let dot = 0,
      power = 0;
    for (let i = 0; i < positions.length; i++) {
      const x = wet[channels[i]][positions[i] + lag];
      dot += values[i] * x;
      power += x * x;
    }
    return dot / Math.sqrt(power + 1e-18);
  };
  let best = Math.min(nominal, padding);
  let high = score(best);
  for (let k = 0; k <= padding; k++) {
    const value = score(k);
    if (value > high * 1.0001 + 1e-12) {
      high = value;
      best = k;
    }
  }
  return best;
}

export async function compressedAudition(
  dry: Float32Array[],
  options: ExportOptions,
  format: LossyFile,
  signal: AbortSignal,
) {
  const pcm = PcmAudio.fromChannels(dry, options.rate);
  // The excerpt has already been channel-mapped, resampled and gain-adjusted.
  const encoder: ExportOptions = { ...options, channel: 'source', scope: 'all', gain: 1, dither: 'off' };
  const file =
    format === 'mp3'
      ? await (await exportRecording(pcm, [], encoder, signal, () => {})).arrayBuffer()
      : await (await import('./movie')).previewSoundtrack(pcm, encoder, format, signal);
  signal.throwIfAborted();
  const decoder = new OfflineAudioContext(dry.length, 1, options.rate);
  const decoded = await decoder.decodeAudioData(file);
  signal.throwIfAborted();
  if (decoded.numberOfChannels !== dry.length) throw new Error('The decoded channel count changed.');
  const wet = dry.map((_, c) => decoded.getChannelData(c));
  const delay = leadingPadding(dry, wet, format === 'mp3' ? 1105 : 0);
  return wet.map((plane) => {
    const copy = new Float32Array(pcm.length);
    copy.set(plane.subarray(delay, delay + pcm.length));
    return copy;
  });
}
