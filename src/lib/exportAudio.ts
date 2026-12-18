import type { PcmAudio } from './dsp/pcm';
import { AudioHistoryState } from '../store';

export interface SaveAudioResult {
  ok: boolean;
  fileName?: string;
  error?: string;
}

const WAV_FORMAT_PCM = 1;
export type WavDepth = 16 | 24;
const WAV_HEADER_BYTES = 44;
const MAX_WAV_CHUNK_SIZE = 0xffffffff;

export async function saveAudioToWav(audioState: AudioHistoryState | null, bits: WavDepth = 16): Promise<SaveAudioResult> {
  if (!audioState?.audioBuffer) {
    return { ok: false, error: 'No audio loaded to save.' };
  }

  const buffer = audioState.audioBuffer;
  const numChannels = buffer.numberOfChannels;

  if (numChannels !== 1 && numChannels !== 2) {
    return { ok: false, error: 'Xpectrum v1 can export mono and stereo WAV files only.' };
  }

  try {
    const wavBuffer = encodePcmWav(buffer, bits);
    const fileName = getExportFileName(audioState.sourceFileName);
    const blob = new Blob([wavBuffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();

    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { ok: true, fileName };
  } catch (error) {
    console.error('Failed to export WAV:', error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to save audio. Please try again.',
    };
  }
}

export function getExportFileName(sourceFileName: string | null | undefined) {
  const baseName = getBaseName(sourceFileName || 'audio');
  return `${sanitizeFileBaseName(baseName)}-xpectrum.wav`;
}

export function encodePcm16Wav(buffer: PcmAudio) {
  return encodePcmWav(buffer, 16);
}

export function encodePcmWav(buffer: PcmAudio, bits: WavDepth) {
  const bytesPerSample = bits / 8;
  const scale = 2 ** (bits - 1);
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = buffer.length * blockAlign;

  const fileSize = WAV_HEADER_BYTES + dataSize + (dataSize & 1);
  if (fileSize > MAX_WAV_CHUNK_SIZE) {
    throw new Error('This audio file is too large for a standard PCM WAV export.');
  }

  const arrayBuffer = new ArrayBuffer(fileSize);
  const view = new DataView(arrayBuffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, fileSize - 8, true);
  writeString(view, 8, 'WAVE');

  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, WAV_FORMAT_PCM, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bits, true);

  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = WAV_HEADER_BYTES;
  for (let page = 0; page < buffer.planes[0].length; page++) {
    const channels = buffer.planes.map(plane => plane[page]);
    for (let i = 0; i < channels[0].length; i++) {
      for (let c = 0; c < numChannels; c++) {
        // Invert the signed PCM decoder with the same scale on both
        // half cycles. +1 is one step above the largest positive code.
        const sample = Math.max(-scale, Math.min(scale - 1, Math.round(channels[c][i] * scale)));
        view.setUint16(offset, sample, true);
        if (bits === 24) view.setInt8(offset + 2, sample >> 16);
        offset += bytesPerSample;
      }
    }
  }

  return arrayBuffer;
}

function writeString(view: DataView, offset: number, value: string) {
  for (let index = 0; index < value.length; index++) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

function getBaseName(fileName: string) {
  const lastSeparator = Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\'));
  const leafName = lastSeparator >= 0 ? fileName.slice(lastSeparator + 1) : fileName;
  const extensionIndex = leafName.lastIndexOf('.');

  return extensionIndex > 0 ? leafName.slice(0, extensionIndex) : leafName;
}

function sanitizeFileBaseName(baseName: string) {
  const safeName = baseName
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .slice(0, 120);

  return safeName || 'audio';
}
