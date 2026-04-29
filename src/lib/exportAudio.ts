import { AudioHistoryState } from '../store';

export interface SaveAudioResult {
  ok: boolean;
  fileName?: string;
  error?: string;
}

const WAV_FORMAT_PCM = 1;
const BIT_DEPTH = 16;
const BYTES_PER_SAMPLE = BIT_DEPTH / 8;
const WAV_HEADER_BYTES = 44;
const MAX_WAV_CHUNK_SIZE = 0xffffffff;

export async function saveAudioToWav(audioState: AudioHistoryState | null): Promise<SaveAudioResult> {
  if (!audioState?.audioBuffer) {
    return { ok: false, error: 'No audio loaded to save.' };
  }

  const buffer = audioState.audioBuffer;
  const numChannels = buffer.numberOfChannels;

  if (numChannels !== 1 && numChannels !== 2) {
    return { ok: false, error: 'Xpectrum v1 can export mono and stereo WAV files only.' };
  }

  try {
    const wavBuffer = encodePcm16Wav(buffer);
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

    window.setTimeout(() => URL.revokeObjectURL(url), 0);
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

function encodePcm16Wav(buffer: AudioBuffer) {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const blockAlign = numChannels * BYTES_PER_SAMPLE;
  const byteRate = sampleRate * blockAlign;
  const dataSize = buffer.length * blockAlign;

  if (WAV_HEADER_BYTES + dataSize > MAX_WAV_CHUNK_SIZE) {
    throw new Error('This audio file is too large for a standard PCM WAV export.');
  }

  const arrayBuffer = new ArrayBuffer(WAV_HEADER_BYTES + dataSize);
  const view = new DataView(arrayBuffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');

  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, WAV_FORMAT_PCM, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, BIT_DEPTH, true);

  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const channelData = Array.from({ length: numChannels }, (_, channelIndex) =>
    buffer.getChannelData(channelIndex),
  );

  let offset = WAV_HEADER_BYTES;
  for (let sampleIndex = 0; sampleIndex < buffer.length; sampleIndex++) {
    for (let channelIndex = 0; channelIndex < numChannels; channelIndex++) {
      const sample = Math.max(-1, Math.min(1, channelData[channelIndex][sampleIndex]));
      const intSample = Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
      view.setInt16(offset, intSample, true);
      offset += BYTES_PER_SAMPLE;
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
