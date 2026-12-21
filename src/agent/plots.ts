import { peakColumns } from '../lib/analysis/waveform';
import { fft } from '../lib/fft';
import { HOP_SIZE, WINDOW_SIZE, loadKernel, BINS } from '../lib/dsp/kernel';
import { PAGE_SIZE, type PcmAudio } from '../lib/dsp/pcm';
import { yieldToBrowser } from '../lib/dsp/yield';
import { sourceBlock } from '../lib/export/render';
import type { AudioHistoryState } from '../store';
import type { Args } from './catalog';
import { checkChannel, interval } from './media';
import { resolve } from './session';
import { check, type Job } from './jobs';

type Channel = Args<'audio'>['channel'];
type Range = ReturnType<typeof interval>;
export function planes(pcm: PcmAudio, channel: Channel) {
  checkChannel(pcm, channel);
  if (channel === 'mid' || channel === 'side') return [{ index: -1, label: channel === 'mid' ? 'M' : 'S' }];
  const labels = pcm.numberOfChannels === 1 ? ['Mono'] : ['L', 'R'];
  return labels
    .map((label, index) => ({ label, index }))
    .filter((p) => channel === 'source' || p.index === +(channel === 'right'));
}

export async function waveform(pcm: PcmAudio, range: Range, channel: Channel, width: number, job: Job) {
  const output = planes(pcm, channel).map((p) => ({
    ...p,
    min: new Float32Array(width),
    max: new Float32Array(width),
  }));
  let next = performance.now() + 8;
  if (output[0].index !== -1) {
    const view = { startX: range.first / pcm.length, endX: range.last / pcm.length };
    for (const { channel: c, x, lows, highs } of peakColumns(pcm, view, width)) {
      const dest = output.find((d) => d.index === c);
      if (!dest) continue;
      dest.min.set(lows, x);
      dest.max.set(highs, x);
      if (performance.now() > next) {
        await yieldToBrowser();
        job.signal.throwIfAborted();
        next = performance.now() + 8;
      }
    }
  } else {
    // Combine channels before bucketing to preserve cancellations.
    const { min, max } = output[0];
    min.fill(Infinity);
    max.fill(-Infinity);
    const step = range.count / width;
    for (let i = 0; i < range.count; i += PAGE_SIZE) {
      const n = Math.min(PAGE_SIZE, range.count - i);
      const [x] = sourceBlock(pcm, range.first + i, n, channel);
      for (let j = 0; j < n; j++) {
        const k = Math.min(width - 1, Math.max(0, Math.ceil((i + j + 1) / step) - 1));
        min[k] = Math.min(min[k], x[j]);
        max[k] = Math.max(max[k], x[j]);
      }
      if (performance.now() > next) {
        await yieldToBrowser();
        job.signal.throwIfAborted();
        next = performance.now() + 8;
      }
    }
    let last = width - 1;
    for (let k = width - 1; k >= 0; k--) {
      if (min[k] !== Infinity) last = k;
      else {
        min[k] = min[last];
        max[k] = max[last];
      }
    }
  }
  return output;
}

// Hann-window amplitude normalized so a full-scale bin-centred sine reads 0 dBFS.
// Only the first and last bins lack a conjugate partner.
function analyzer(pcm: PcmAudio, channel: Channel, index: number, n: number) {
  const window = Float32Array.from({ length: n }, (_, k) => 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (n - 1)));
  const re = new Float32Array(n),
    im = new Float32Array(n);
  const scratch = index === -1 ? new Float32Array(n) : null;
  const scale = 4 / (n - 1);
  const power = new Float32Array(n / 2 + 1);
  return (center: number) => {
    const start = Math.max(0, center - n / 2);
    const count = Math.min(pcm.length, center + n / 2) - start;
    const left = start - center + n / 2;
    re.fill(0);
    im.fill(0);
    pcm.copyTo(re, left, Math.max(index, 0), start, count);
    if (scratch) {
      scratch.fill(0);
      pcm.copyTo(scratch, left, 1, start, count);
      const sign = channel === 'side' ? -1 : 1;
      for (let i = 0; i < n; i++) re[i] = (re[i] + sign * scratch[i]) * 0.5;
    }
    for (let i = 0; i < n; i++) re[i] *= window[i];
    fft(re, im);
    for (let k = 0; k <= n / 2; k++) power[k] = (re[k] * re[k] + im[k] * im[k]) * scale * scale;
    power[0] *= 0.25;
    power[n / 2] *= 0.25;
    return power;
  };
}
export async function samples(args: Args<'samples'>, job: Job) {
  const { audio, info } = resolve(args);
  const pcm = audio.audioBuffer;
  const range = interval(pcm, args);
  const at = args.at ?? (range.start + range.end) / 2;
  check(at >= range.start && at <= range.end, 'FFT center must lie in the requested interval.');
  const center = Math.min(pcm.length - 1, Math.round(at * pcm.sampleRate));
  const peaks = await waveform(pcm, range, args.channel, args.buckets, job);
  const channels = peaks.map(({ label, min, max, index }) => {
    const power = analyzer(pcm, args.channel, index, args.fftSize)(center);
    return { label, min, max, spectrumDbfs: Array.from(power, (p) => (p > 0 ? 10 * Math.log10(p) : null)) };
  });
  return {
    ...info,
    start: range.start,
    end: range.end,
    fftSize: args.fftSize,
    window: 'Hann',
    at: center / pcm.sampleRate,
    binHz: pcm.sampleRate / args.fftSize,
    readings: channels,
  };
}

// Peak-pool every linear bin before projecting to the display scale. The
// editor's compact overview samples individual mel rows, which can miss a
// narrow high-frequency line. Process at most 64 frames in scratch memory.
// The single active job owns this kernel and never mutates the source.
let plotKernel: ReturnType<typeof loadKernel>;
export async function spectrogram(
  audio: AudioHistoryState,
  range: Range,
  channel: Channel,
  index: number,
  width: number,
  height: number,
  hz: (row: number) => number,
  job: Job,
) {
  const { audioBuffer: pcm, sampleRate: rate } = audio;
  const { input, output, readBand } = await (plotKernel ??= loadKernel());
  const n = BINS + 1;
  const stride = range.count / width;
  const batch = stride >= HOP_SIZE ? 64 : 1;
  const count = batch === 1 ? width : Math.ceil(range.count / HOP_SIZE);
  const start = range.first + Math.floor((range.count - (count - 1) * HOP_SIZE) / 2);
  const image = new Float32Array(width * height);
  const edge = (r: number) => Math.min(BINS, Math.max(0, Math.round((hz(r / height) * WINDOW_SIZE) / rate)));
  const begin = Int32Array.from({ length: height }, (_, r) => edge(r + 1));
  const end = Int32Array.from(begin, (lo, r) => (!r && edge(0) === BINS ? n : Math.max(lo + 1, edge(r))));
  const power = new Float32Array(n);
  const scale = (4 / (WINDOW_SIZE - 1)) ** 2;
  const midSide = index === -1 ? new Float32Array(input.length) : null;
  let next = performance.now() + 8,
    x = 0;
  const flush = () => {
    for (let r = 0; r < height; r++) {
      let peak = 0;
      for (let k = begin[r]; k < end[r]; k++) peak = Math.max(peak, power[k]);
      image[r * width + x] = 10 * Math.log10(peak * scale);
    }
    power.fill(0);
    x++;
  };
  for (let i = 0; i < count; i += batch) {
    job.signal.throwIfAborted();
    const frames = Math.min(batch, count - i);
    const center = batch === 1 ? range.first + Math.floor((i + 0.5) * stride) : start + i * HOP_SIZE;
    const from = center - BINS;
    const size = WINDOW_SIZE + (frames - 1) * HOP_SIZE;
    const pad = Math.max(0, -from);
    const first = from + pad;
    const length = Math.min(size - pad, pcm.length - first);
    if (length !== size) input.fill(0, 0, size);
    pcm.copyTo(input, pad, Math.max(0, index), first, length);
    if (midSide) {
      pcm.copyTo(midSide, 0, 1, first, length);
      const sign = channel === 'side' ? -1 : 1;
      for (let j = 0; j < length; j++) input[pad + j] = (input[pad + j] + sign * midSide[j]) * 0.5;
    }
    readBand(frames, n);
    for (let f = 0; f < frames; f++) {
      const column = batch === 1 ? i : Math.min(width - 1, Math.floor((center + f * HOP_SIZE - range.first) / stride));
      if (column !== x) flush();
      const off = f * 2 * n;
      for (let k = 0; k < n; k++) {
        const real = output[off + k],
          imag = output[off + n + k];
        const p = (real * real + imag * imag) * (k === 0 || k === BINS ? 0.25 : 1);
        if (p > power[k]) power[k] = p;
      }
    }
    if (performance.now() > next) {
      await yieldToBrowser();
      next = performance.now() + 8;
    }
  }
  flush();
  return image;
}
