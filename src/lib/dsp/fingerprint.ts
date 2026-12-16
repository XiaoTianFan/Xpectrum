import type { FingerprintConfig } from '../../store';
import {
  prepareWatermark,
  WatermarkDetectResult, WatermarkEmbedResult,
} from '../watermarkEngine';
import { BINS, HOP_SIZE, Kernel, OVERLAP } from './kernel';
import { addDelta } from './process';

const BAND_BLOCK = 64;

export interface FingerprintJob {
  embed: boolean;
  samples: Float32Array[];
  frames: number;
  sampleRate: number;
  config: FingerprintConfig;
}

export interface FingerprintResult {
  detection: WatermarkDetectResult;
  edit?: Pick<WatermarkEmbedResult, 'dirtyBinRange' | 'dirtyFrameRange' | 'carriersUsed'> & {
    samples: Float32Array[];
    clippedSamples: number;
  };
}

// Fingerprinting alone needs complex coefficients. Materialize only the
// positive-frequency carrier band and discard it when the operation finishes.
function readBand(kernel: Kernel, job: FingerprintJob, width: number) {
  const channels = job.samples.map(samples => {
    const values = new Float32Array(job.frames * 2 * width);
    for (let i = 0; i < job.frames; i += BAND_BLOCK) {
      const count = Math.min(BAND_BLOCK, job.frames - i);
      const length = (count + OVERLAP) * HOP_SIZE;
      const slice = samples.subarray(i * HOP_SIZE, i * HOP_SIZE + length);
      kernel.input.set(slice);
      if (slice.length < length) kernel.input.fill(0, slice.length, length);
      kernel.readBand(count, width);
      values.set(kernel.output.subarray(0, count * 2 * width), i * 2 * width);
    }
    const frames = (offset: number) => Array.from({ length: job.frames }, (_, i) =>
      values.subarray((2 * i + offset) * width, (2 * i + offset + 1) * width));
    return { real: frames(0), imag: frames(1) };
  });
  return { stftReal: channels.map(c => c.real), stftImag: channels.map(c => c.imag) };
}

function applyBandDelta(
  kernel: Kernel, job: FingerprintJob, width: number,
  original: ReturnType<typeof readBand>, edit: WatermarkEmbedResult,
) {
  let clipped = 0;
  for (let c = 0; c < job.samples.length; c++) {
    const delta = new Float32Array((job.frames + OVERLAP) * HOP_SIZE);
    for (let i = 0; i < job.frames; i += BAND_BLOCK) {
      const count = Math.min(BAND_BLOCK, job.frames - i);
      let index = 0;
      for (let f = i; f < i + count; f++) {
        const real = edit.stftReal[c][f], oldReal = original.stftReal[c][f];
        const imag = edit.stftImag[c][f], oldImag = original.stftImag[c][f];
        for (let k = 0; k < width; k++) kernel.input[index++] = real[k] - oldReal[k];
        for (let k = 0; k < width; k++) kernel.input[index++] = imag[k] - oldImag[k];
      }
      kernel.inverseBand(count, width);
      for (let j = 0; j < (count + OVERLAP) * HOP_SIZE; j++) delta[i * HOP_SIZE + j] += kernel.output[j];
    }
    const samples = job.samples[c].subarray(0, delta.length);
    clipped += addDelta(samples, delta, 0, job.frames, samples.length);
  }
  return clipped;
}

export async function processFingerprint(kernel: Kernel, job: FingerprintJob): Promise<FingerprintResult> {
  const { config, sampleRate, frames } = job;
  const { width, embed, detect } = await prepareWatermark({ frames, sampleRate, config, bins: BINS }, job.embed);
  let band = readBand(kernel, job, width);
  if (!embed) return { detection: await detect(band) };

  let target: Set<number> | undefined;
  let clippedSamples = 0;
  let metadata: Pick<WatermarkEmbedResult, 'dirtyBinRange' | 'dirtyFrameRange' | 'carriersUsed'>;
  for (let pass = 0; ; pass++) {
    const edit = embed(band, target);
    if (pass === 0) {
      const { dirtyBinRange, dirtyFrameRange, carriersUsed } = edit;
      metadata = { dirtyBinRange, dirtyFrameRange, carriersUsed };
    }
    clippedSamples += applyBandDelta(kernel, job, width, band, edit);
    band = readBand(kernel, job, width);
    const detection = await detect(band);
    if (detection.status === 'detected') {
      return { detection, edit: { samples: job.samples, ...metadata, clippedSamples } };
    }
    if (pass === 2) return { detection };
    target = new Set(detection.lowConfidenceBits?.slice(0, 256));
    if (!target.size) target = undefined;
  }
}
