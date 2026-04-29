import { SelectionArea } from '../store';
import { stft, istft } from './fft';

export const WINDOW_SIZE = 2048;
export const HOP_SIZE = 512;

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
  const mags = new Float32Array(frames * bins);
  
  // Calculate magnitudes
  for (let i = 0; i < frames; i++) {
    for (let j = 0; j < bins; j++) {
      // We render frequencies from bottom (0Hz) to top (Nyquist), 
      // so we invert the Y axis when mapping to canvas.
      let mag = 0;
      for (const analysis of channelAnalyses) {
        mag += Math.sqrt(analysis.real[i][j] * analysis.real[i][j] + analysis.imag[i][j] * analysis.imag[i][j]);
      }
      mag /= channels;
      mags[i * bins + j] = mag;
      if (mag > maxMag) maxMag = mag;
    }
  }
  
  const maxDb = 20 * Math.log10(Math.max(maxMag, 1e-10));
  const minDb = maxDb - 80; // 80dB dynamic range
  
  // Map magnitudes to pixel brightness (grayscale)
  for (let i = 0; i < frames; i++) {
    for (let j = 0; j < bins; j++) {
      const mag = mags[i * bins + j];
      const db = 20 * Math.log10(Math.max(mag, 1e-10));
      
      let intensity = (db - minDb) / (maxDb - minDb);
      intensity = Math.max(0, Math.min(1, intensity));
      
      // Spectrogram normally renders low frequencies at the bottom (y = height - 1)
      const x = i;
      const y = bins - 1 - j; 
      
      const idx = (y * frames + x) * 4;
      const val = Math.floor(intensity * 255);
      
      // Monochromatic grey, mimicking the stylistic grey output
      imgData.data[idx] = val;
      imgData.data[idx + 1] = val;
      imgData.data[idx + 2] = val;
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
      ctx.lineWidth = sel.brushSizeNorm
        ? sel.brushSizeNorm * Math.min(width, height)
        : sel.brushSize || 10;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(sel.points[0].x * width, sel.points[0].y * height);
      for (let i = 1; i < sel.points.length; i++) {
        ctx.lineTo(sel.points[i].x * width, sel.points[i].y * height);
      }
      ctx.stroke();
    }
  }
  
  return ctx.getImageData(0, 0, width, height).data;
}

export function applyEditsToSTFT(
  real: Float32Array[][],
  imag: Float32Array[][],
  selections: SelectionArea[],
  frames: number,
  bins: number
) {
  // Deep copy so we don't mutate the history state
  const newReal = real.map(channel => channel.map(frame => new Float32Array(frame)));
  const newImag = imag.map(channel => channel.map(frame => new Float32Array(frame)));
  
  const maskPixels = drawMaskCanvas(selections, frames, bins);
  
  for (const sel of selections) {
    if (!sel.gain) continue;
    
    // Scale factor
    const factor = Math.pow(10, sel.gain / 20);
    
    for (let i = 0; i < frames; i++) {
      for (let j = 0; j < bins; j++) {
        // Y was inverted when drawing (visual Y=0 is j=bins-1)
        const y = bins - 1 - j;
        const x = i;
        
        const offset = (y * frames + x) * 4;
        const maskAlpha = maskPixels[offset]; // red channel is fine (white on black)
        
        if (maskAlpha > 0) {
          // If we want blended gain based on mask antialiasing (like brush edges)
          const weight = maskAlpha / 255;
          const currentFactor = 1.0 + (factor - 1.0) * weight;

          for (let channel = 0; channel < newReal.length; channel++) {
            newReal[channel][i][j] *= currentFactor;
            newImag[channel][i][j] *= currentFactor;

            // Mirror bin
            if (j > 0 && j < bins) {
              const mirrorBin = WINDOW_SIZE - j;
              newReal[channel][i][mirrorBin] *= currentFactor;
              newImag[channel][i][mirrorBin] *= currentFactor;
            }
          }
        }
      }
    }
  }
  
  return { newReal, newImag };
}

export function buildAudioBufferFromSTFT(
  audioCtx: AudioContext,
  real: Float32Array[][],
  imag: Float32Array[][],
  duration: number,
  sampleRate: number
): AudioBuffer {
  const expectedLength = Math.ceil(duration * sampleRate);
  const newBuffer = audioCtx.createBuffer(real.length, expectedLength, sampleRate);

  real.forEach((channelReal, channelIndex) => {
    const outFloat = istft(channelReal, imag[channelIndex], WINDOW_SIZE, HOP_SIZE, expectedLength);
    newBuffer.copyToChannel(outFloat, channelIndex);
  });
  
  return newBuffer;
}
