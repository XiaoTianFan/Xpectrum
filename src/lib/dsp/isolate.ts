import type { SelectionArea } from '../../store';
import { BINS, frameCount, HOP_SIZE as H, OVERLAP, normalization, type Kernel } from './kernel';
import { extendMask, fillMask, melMap } from './mask';
import { gainMask } from './feather';
import type { PcmAudio } from './pcm';

// Render only the masked STFT components, with zero-padded context on
// both ends so the inverse windows never divide by a near-zero weight.
export function isolate(audio: PcmAudio, start: number, count: number, selections: SelectionArea[], kernel: Kernel,
  gainHardness?: number) {
  const first = Math.floor(start / H) - OVERLAP;
  const frames = Math.ceil((start + count) / H) - first;
  // Export places the mask at window centers. The gain editor addresses
  // the displayed FFT columns, extending the last column over the tail.
  const edit = gainHardness !== undefined;
  const total = edit ? frameCount(audio.length) : Math.ceil(audio.length / H);
  const from = edit ? first : first + 2;
  const left = Math.max(0, -from);
  const right = Math.min(frames, Math.max(left + 1, total - from));
  const { weights, input, output } = kernel;
  const rows = melMap(audio.sampleRate, BINS).rows;
  const mask = weights.subarray(left * BINS);
  if (edit) {
    if (!gainMask(selections, Math.min(total - 1, from + left), right - left, total, rows, mask, audio.sampleRate, gainHardness)) {
      return audio.planes.map(() => new Float32Array(count));
    }
  } else {
    fillMask(selections, from + left, right - left, total, rows, mask);
  }
  extendMask(weights, left, right, frames);
  const length = (frames + OVERLAP) * H;
  const pad = Math.max(0, -first * H);
  const offset = start - first * H;
  const inv = OVERLAP * H;
  return audio.planes.map((_, c) => {
    input.fill(0, 0, length);
    audio.copyTo(input, pad, c, first * H + pad, length - pad);
    kernel.gain(frames, 1);
    const samples = output.slice(offset, offset + count);
    for (let i = 0; i < count; i++) samples[i] *= normalization[inv + (start + i) % H];
    return samples;
  });
}
