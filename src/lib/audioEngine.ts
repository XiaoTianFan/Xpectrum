import { ChannelStrategy, SelectionArea } from '../store';
import { stft, istft } from './fft';
import { binIndexToNormalized, normalizedToBinIndex } from './spectrogramView';

export const WINDOW_SIZE = 2048;
export const HOP_SIZE = 512;
const SPECTROGRAM_BACKGROUND = { r: 242, g: 240, b: 237 };
const SPECTROGRAM_FOREGROUND = { r: 0, g: 47, b: 167 };

export interface SpectrogramData {
  imageUrl: string;
  pixels: Uint8ClampedArray;
  frames: number;
  bins: number;
  duration: number;
  sampleRate: number;
  channels: number;
  stftReal: Float32Array[][];
  stftImag: Float32Array[][];
}

export interface SelectionMaskDescriptor {
  maskPixels: Uint8ClampedArray;
  dirtyFrameRange: { start: number; end: number };
  dirtyBinRange: { start: number; end: number };
  hasMask: boolean;
}

export interface GainEditResult {
  stftReal: Float32Array[][];
  stftImag: Float32Array[][];
  dirtyFrameRange: { start: number; end: number };
  dirtyBinRange: { start: number; end: number };
  hasMask: boolean;
}

export interface BufferBuildResult {
  audioBuffer: AudioBuffer;
  clippedSamples: number;
}

export async function decodeAudioFile(file: File, audioCtx: AudioContext): Promise<AudioBuffer> {
  const arrayBuffer = await file.arrayBuffer();
  return await audioCtx.decodeAudioData(arrayBuffer);
}

export async function processAudioToSpectrogram(buffer: AudioBuffer): Promise<SpectrogramData> {
  const channels = buffer.numberOfChannels;
  const channelAnalyses = Array.from({ length: channels }, (_, channelIndex) =>
    stft(buffer.getChannelData(channelIndex), WINDOW_SIZE, HOP_SIZE)
  );

  const frames = channelAnalyses[0].frames;
  const bins = WINDOW_SIZE / 2; // Nyquist limit
  
  // Create an offscreen canvas to render the spectrogram
  const canvas = document.createElement('canvas');
  canvas.width = frames;
  canvas.height = bins;
  const ctx = canvas.getContext('2d')!;
  
  const imgData = ctx.createImageData(frames, bins);
  
  let maxMag = 0;
  const channelMags = Array.from({ length: channels }, () => new Float32Array(frames * bins));
  
  // Calculate magnitudes
  for (let channel = 0; channel < channels; channel++) {
    const analysis = channelAnalyses[channel];
    const mags = channelMags[channel];

    for (let frame = 0; frame < frames; frame++) {
      for (let bin = 0; bin < bins; bin++) {
        const mag = Math.sqrt(analysis.real[frame][bin] * analysis.real[frame][bin] + analysis.imag[frame][bin] * analysis.imag[frame][bin]);
        mags[frame * bins + bin] = mag;
        if (mag > maxMag) maxMag = mag;
      }
    }
  }
  
  const maxDb = 20 * Math.log10(Math.max(maxMag, 1e-10));
  const minDb = maxDb - 80; // 80dB dynamic range
  
  fillSpectrogramBackground(imgData.data);

  if (channels === 2) {
    drawChannelSpectrogram(channelMags[0], imgData.data, frames, bins, 0, Math.floor(bins / 2), minDb, maxDb, buffer.sampleRate);
    drawChannelSpectrogram(channelMags[1], imgData.data, frames, bins, Math.floor(bins / 2), bins - Math.floor(bins / 2), minDb, maxDb, buffer.sampleRate);
  } else {
    drawChannelSpectrogram(channelMags[0], imgData.data, frames, bins, 0, bins, minDb, maxDb, buffer.sampleRate);
  }

  if (channels === 2) {
    const dividerY = Math.floor(bins / 2);
    for (let x = 0; x < frames; x++) {
      const idx = (dividerY * frames + x) * 4;
      imgData.data[idx] = 209;
      imgData.data[idx + 1] = 206;
      imgData.data[idx + 2] = 199;
      imgData.data[idx + 3] = 255;
    }
  }
  
  ctx.putImageData(imgData, 0, 0);
  const imageUrl = canvas.toDataURL('image/png');
  
  return {
    imageUrl,
    pixels: new Uint8ClampedArray(imgData.data),
    frames,
    bins,
    duration: buffer.duration,
    sampleRate: buffer.sampleRate,
    channels,
    stftReal: channelAnalyses.map((analysis) => analysis.real),
    stftImag: channelAnalyses.map((analysis) => analysis.imag)
  };
}

function fillSpectrogramBackground(pixels: Uint8ClampedArray) {
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = SPECTROGRAM_BACKGROUND.r;
    pixels[offset + 1] = SPECTROGRAM_BACKGROUND.g;
    pixels[offset + 2] = SPECTROGRAM_BACKGROUND.b;
    pixels[offset + 3] = 255;
  }
}

function drawChannelSpectrogram(
  magnitudes: Float32Array,
  pixels: Uint8ClampedArray,
  frames: number,
  bins: number,
  displayTop: number,
  displayHeight: number,
  minDb: number,
  maxDb: number,
  sampleRate: number,
) {
  if (displayHeight <= 0) return;

  for (let frame = 0; frame < frames; frame++) {
    for (let displayRow = 0; displayRow < displayHeight; displayRow++) {
      const sourceBin = normalizedToBinIndex(displayRow / Math.max(1, displayHeight - 1), bins, sampleRate);
      const mag = magnitudes[frame * bins + sourceBin];
      const db = 20 * Math.log10(Math.max(mag, 1e-10));
      const intensity = Math.max(0, Math.min(1, (db - minDb) / Math.max(1e-10, maxDb - minDb)));
      const idx = ((displayTop + displayRow) * frames + frame) * 4;

      pixels[idx] = mixChannel(SPECTROGRAM_BACKGROUND.r, SPECTROGRAM_FOREGROUND.r, intensity);
      pixels[idx + 1] = mixChannel(SPECTROGRAM_BACKGROUND.g, SPECTROGRAM_FOREGROUND.g, intensity);
      pixels[idx + 2] = mixChannel(SPECTROGRAM_BACKGROUND.b, SPECTROGRAM_FOREGROUND.b, intensity);
      pixels[idx + 3] = 255;
    }
  }
}

function mixChannel(background: number, foreground: number, amount: number) {
  return Math.round(background + (foreground - background) * amount);
}

export function drawMaskCanvas(selections: SelectionArea[], width: number, height: number): Uint8ClampedArray {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d')!;
  
  ctx.fillStyle = 'black';
  ctx.fillRect(0, 0, width, height);
  
  ctx.fillStyle = 'white';
  ctx.strokeStyle = 'white';

  for (const sel of selections) {
    if (sel.type === 'rectangle') {
      const x = Math.min(sel.startX, sel.endX) * width;
      const y = Math.min(sel.startY, sel.endY) * height;
      const w = Math.abs(sel.endX - sel.startX) * width;
      const h = Math.abs(sel.endY - sel.startY) * height;
      ctx.fillRect(x, y, w, h);
    } else if (sel.type === 'time') {
      const x = Math.min(sel.startX, sel.endX) * width;
      const w = Math.abs(sel.endX - sel.startX) * width;
      ctx.fillRect(x, 0, w, height);
    } else if (sel.type === 'frequency') {
      const y = Math.min(sel.startY, sel.endY) * height;
      const h = Math.abs(sel.endY - sel.startY) * height;
      ctx.fillRect(0, y, width, h);
    } else if (sel.type === 'lasso' && sel.points && sel.points.length > 2) {
      ctx.beginPath();
      ctx.moveTo(sel.points[0].x * width, sel.points[0].y * height);
      for (let i = 1; i < sel.points.length; i++) {
        ctx.lineTo(sel.points[i].x * width, sel.points[i].y * height);
      }
      ctx.closePath();
      ctx.fill();
    } else if (sel.type === 'brush' && sel.points && sel.points.length > 0) {
      const lineWidthX = sel.brushSizeXNorm
        ? sel.brushSizeXNorm * width
        : sel.brushSizeNorm
          ? sel.brushSizeNorm * Math.min(width, height)
          : sel.brushSize || 10;
      const lineWidthY = sel.brushSizeYNorm
        ? sel.brushSizeYNorm * height
        : lineWidthX;
      const scaleY = lineWidthX > 0 ? lineWidthY / lineWidthX : 1;

      ctx.save();
      ctx.scale(1, scaleY);
      ctx.lineWidth = lineWidthX;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(sel.points[0].x * width, (sel.points[0].y * height) / scaleY);
      for (let i = 1; i < sel.points.length; i++) {
        ctx.lineTo(sel.points[i].x * width, (sel.points[i].y * height) / scaleY);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  
  return ctx.getImageData(0, 0, width, height).data;
}

export function createSelectionMaskDescriptor(
  selections: SelectionArea[],
  frames: number,
  bins: number,
  sampleRate: number,
): SelectionMaskDescriptor {
  const maskPixels = drawMaskCanvas(selections, frames, bins);
  let minFrame = frames;
  let maxFrame = -1;
  let minBin = bins;
  let maxBin = -1;

  for (let frame = 0; frame < frames; frame++) {
    for (let bin = 0; bin < bins; bin++) {
      const visualY = Math.round(binIndexToNormalized(bin, bins, sampleRate) * Math.max(bins - 1, 0));
      const offset = (visualY * frames + frame) * 4;

      if (maskPixels[offset] > 0) {
        minFrame = Math.min(minFrame, frame);
        maxFrame = Math.max(maxFrame, frame);
        minBin = Math.min(minBin, bin);
        maxBin = Math.max(maxBin, bin);
      }
    }
  }

  return {
    maskPixels,
    hasMask: maxFrame >= 0 && maxBin >= 0,
    dirtyFrameRange: {
      start: minFrame === frames ? 0 : minFrame,
      end: maxFrame < 0 ? 0 : maxFrame,
    },
    dirtyBinRange: {
      start: minBin === bins ? 0 : minBin,
      end: maxBin < 0 ? 0 : maxBin,
    },
  };
}

export function applyGainEditToSTFT(
  real: Float32Array[][],
  imag: Float32Array[][],
  selections: SelectionArea[],
  frames: number,
  bins: number,
  gainDb: number,
  sampleRate = 44100,
  channelStrategy: ChannelStrategy = 'all',
): GainEditResult {
  // Deep copy so we don't mutate the history state
  const newReal = real.map(channel => channel.map(frame => new Float32Array(frame)));
  const newImag = imag.map(channel => channel.map(frame => new Float32Array(frame)));

  const mask = createSelectionMaskDescriptor(selections, frames, bins, sampleRate);
  const targetChannels = getTargetChannelIndexes(newReal.length, channelStrategy);
  const factor = Math.pow(10, gainDb / 20);

  if (mask.hasMask && targetChannels.length > 0) {
    for (let frame = mask.dirtyFrameRange.start; frame <= mask.dirtyFrameRange.end; frame++) {
      for (let bin = mask.dirtyBinRange.start; bin <= mask.dirtyBinRange.end; bin++) {
        const visualY = Math.round(binIndexToNormalized(bin, bins, sampleRate) * Math.max(bins - 1, 0));
        const offset = (visualY * frames + frame) * 4;
        const maskAlpha = mask.maskPixels[offset];

        if (maskAlpha > 0) {
          const weight = maskAlpha / 255;
          const currentFactor = 1.0 + (factor - 1.0) * weight;

          for (const channel of targetChannels) {
            newReal[channel][frame][bin] *= currentFactor;
            newImag[channel][frame][bin] *= currentFactor;

            // Preserve phase and real-signal conjugate symmetry by applying the
            // same magnitude factor to the mirrored FFT bin.
            if (bin > 0 && bin < bins) {
              const mirrorBin = WINDOW_SIZE - bin;
              newReal[channel][frame][mirrorBin] *= currentFactor;
              newImag[channel][frame][mirrorBin] *= currentFactor;
            }
          }
        }
      }
    }
  }
  
  return {
    stftReal: newReal,
    stftImag: newImag,
    dirtyFrameRange: mask.dirtyFrameRange,
    dirtyBinRange: mask.dirtyBinRange,
    hasMask: mask.hasMask && targetChannels.length > 0,
  };
}

function getTargetChannelIndexes(channelCount: number, strategy: ChannelStrategy) {
  if (strategy === 'left') {
    return channelCount > 0 ? [0] : [];
  }

  if (strategy === 'right') {
    return channelCount > 1 ? [1] : [];
  }

  return Array.from({ length: channelCount }, (_, channelIndex) => channelIndex);
}

export function buildAudioBufferFromSTFT(
  audioCtx: AudioContext,
  real: Float32Array[][],
  imag: Float32Array[][],
  duration: number,
  sampleRate: number
): BufferBuildResult {
  const expectedLength = Math.ceil(duration * sampleRate);
  const newBuffer = audioCtx.createBuffer(real.length, expectedLength, sampleRate);
  let clippedSamples = 0;

  real.forEach((channelReal, channelIndex) => {
    const outFloat = istft(channelReal, imag[channelIndex], WINDOW_SIZE, HOP_SIZE, expectedLength);
    for (let index = 0; index < outFloat.length; index++) {
      if (outFloat[index] > 1) {
        outFloat[index] = 1;
        clippedSamples++;
      } else if (outFloat[index] < -1) {
        outFloat[index] = -1;
        clippedSamples++;
      }
    }
    newBuffer.copyToChannel(outFloat, channelIndex);
  });
  
  return { audioBuffer: newBuffer, clippedSamples };
}

export const applyEditsToSTFT = (
  real: Float32Array[][],
  imag: Float32Array[][],
  selections: SelectionArea[],
  frames: number,
  bins: number
) => {
  const gainDb = selections.find((selection) => selection.gain !== undefined)?.gain ?? 0;
  const result = applyGainEditToSTFT(real, imag, selections, frames, bins, gainDb);
  return { newReal: result.stftReal, newImag: result.stftImag };
};
