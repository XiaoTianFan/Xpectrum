import { SelectionArea } from '../store';
import { stft, istft } from './fft';

export const WINDOW_SIZE = 2048;
export const HOP_SIZE = 512;

export interface SpectrogramData {
  imageUrl: string;
  frames: number;
  bins: number;
  duration: number;
  sampleRate: number;
  stftReal: Float32Array[];
  stftImag: Float32Array[];
}

export async function decodeAudioFile(file: File, audioCtx: AudioContext): Promise<AudioBuffer> {
  const arrayBuffer = await file.arrayBuffer();
  return await audioCtx.decodeAudioData(arrayBuffer);
}

export async function processAudioToSpectrogram(buffer: AudioBuffer): Promise<SpectrogramData> {
  // Using only the first channel for simplicity
  const channelData = buffer.getChannelData(0);
  
  const { real, imag, frames } = stft(channelData, WINDOW_SIZE, HOP_SIZE);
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
      const mag = Math.sqrt(real[i][j] * real[i][j] + imag[i][j] * imag[i][j]);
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
    frames,
    bins,
    duration: buffer.duration,
    sampleRate: buffer.sampleRate,
    stftReal: real,
    stftImag: imag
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
      ctx.lineWidth = sel.brushSize || 10; // default brush size fallback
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
  real: Float32Array[],
  imag: Float32Array[],
  selections: SelectionArea[],
  frames: number,
  bins: number
) {
  // Deep copy so we don't mutate the history state
  const newReal = real.map(frame => new Float32Array(frame));
  const newImag = imag.map(frame => new Float32Array(frame));
  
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
          
          newReal[i][j] *= currentFactor;
          newImag[i][j] *= currentFactor;
          
          // Mirror bin
          if (j > 0 && j < bins) {
            const mirrorBin = WINDOW_SIZE - j;
            newReal[i][mirrorBin] *= currentFactor;
            newImag[i][mirrorBin] *= currentFactor;
          }
        }
      }
    }
  }
  
  return { newReal, newImag };
}

export function buildAudioBufferFromSTFT(
  audioCtx: AudioContext,
  real: Float32Array[],
  imag: Float32Array[],
  duration: number,
  sampleRate: number
): AudioBuffer {
  const expectedLength = Math.ceil(duration * sampleRate);
  const outFloat = istft(real, imag, WINDOW_SIZE, HOP_SIZE, expectedLength);
  
  const newBuffer = audioCtx.createBuffer(1, expectedLength, sampleRate);
  newBuffer.copyToChannel(outFloat, 0);
  
  return newBuffer;
}
