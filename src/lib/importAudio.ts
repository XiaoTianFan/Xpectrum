import { type Wave, waveChannel } from './dsp/wave';
import { analyzeWave, processAudioToSpectrogram } from './audioEngine';
import { PAGE_SIZE, PcmAudio } from './dsp/pcm';
import { foldChannel, mixDecoded, SourcePeaks } from './dsp/surround';
import type { JobProgress } from './dsp/pool';

export class AudioImportError extends Error {}
export class SilentVideoError extends AudioImportError {
  constructor() { super('No audio track was found in this video. Try Media to sound to use its pictures.'); }
}

const channelError = 'Xpectrum supports up to eight audio channels. Try a stereo mix.';
const truncated = 'This WAV is incomplete. Download the original file in Files, then try again.';

function checkCancelled(progress?: JobProgress) {
  if (progress?.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
}

async function read(file: Blob, start: number, length: number, progress?: JobProgress) {
  checkCancelled(progress);
  let bytes: ArrayBuffer;
  try {
    bytes = await file.slice(start, start + length).arrayBuffer();
  } catch {
    throw new AudioImportError('The file could not be read. Download it to this device in Files and try again.');
  }
  checkCancelled(progress);
  if (bytes.byteLength !== length) throw new AudioImportError(truncated);
  return new DataView(bytes);
}

// Identify the container by its bytes. Files providers can supply an empty MIME
// type, application/octet-stream, or a filename without an extension.
async function waveHeader(file: Blob, head: DataView, progress?: JobProgress): Promise<Wave | null> {
  if (head.byteLength < 12 || head.getUint32(8) !== 0x57415645) return null; // WAVE
  const container = head.getUint32(0);
  if (container !== 0x52494646 && container !== 0x52463634 && container !== 0x42573634) return null; // RIFF/RF64/BW64
  let format: DataView | undefined;
  let offset = 0, bytes = 0, extendedSize = 0;
  for (let pos = 12; pos + 8 <= file.size;) {
    // Skip artwork, metadata and broadcast chunks without loading their payloads.
    const chunk = pos + 48 <= head.byteLength
      ? new DataView(head.buffer, pos, 48)
      : await read(file, pos, Math.min(48, file.size - pos), progress);
    const id = chunk.getUint32(0);
    let size = chunk.getUint32(4, true);
    const payload = pos + 8;
    if (id === 0x64733634 && size >= 16 && chunk.byteLength >= 24) { // ds64
      extendedSize = chunk.getUint32(16, true) + chunk.getUint32(20, true) * 2 ** 32;
    } else if (id === 0x666d7420) { // fmt
      if (size < 16 || chunk.byteLength < 24) throw new AudioImportError(truncated);
      format = new DataView(chunk.buffer, chunk.byteOffset + 8, Math.min(size, chunk.byteLength - 8));
    } else if (id === 0x64617461) { // data
      offset = payload;
      if (size === 0xffffffff) size = extendedSize || file.size - payload;
      bytes = size;
    }
    if (size > file.size - payload) throw new AudioImportError(truncated);
    if (format && offset) break;
    pos = payload + size + (size & 1);
  }
  if (!format || !offset) throw new AudioImportError('This WAV is missing its format or audio data. Try exporting it again.');
  if (!bytes) throw new AudioImportError('This WAV has no audio samples.');
  return waveFormat(format, offset, bytes);
}

// AVI audio stream headers also carry a WAVEFORMATEX descriptor.
function waveFormat(format: DataView, offset: number, bytes: number): Wave | null {
  const channels = format.getUint16(2, true);
  if (channels < 1 || channels > 8) throw new AudioImportError(channelError);
  let code = format.getUint16(0, true);
  if (code === 0xfffe) { // WAVE_FORMAT_EXTENSIBLE
    if (format.byteLength < 40 || format.getUint16(16, true) < 22) throw new AudioImportError(truncated);
    if (format.getUint32(28) !== 0x00001000 || format.getUint32(32) !== 0x800000aa ||
        format.getUint32(36) !== 0x00389b71) return null;
    code = format.getUint32(24, true);
  }
  const rate = format.getUint32(4, true);
  const bits = format.getUint16(14, true);
  const stride = format.getUint16(12, true);
  const float = code === 3;
  // Unusual encodings (e.g. ADPCM) may be supported by the platform decoder.
  if (!(float ? [32, 64] : code === 1 ? [8, 16, 24, 32] : []).includes(bits)) return null;
  if (stride !== channels * bits / 8 || !rate || bytes % stride) throw new AudioImportError(truncated);
  // Web Audio implementations can reject extreme rates for a playback context.
  // Let the native decoder convert those to the fallback rate of 48 kHz.
  if (rate < 8000 || rate > 96000) return null;
  return { channels, rate, bits, float, stride, offset, length: bytes / stride };
}

async function decodeWave(file: Blob, wave: Wave, progress?: JobProgress, discrete=false) {
  const { channels, rate, length, offset, stride } = wave;
  const peaks = !discrete && channels > 2 ? new SourcePeaks(channels) : undefined;
  const planes = Array.from({ length: discrete ? channels : Math.min(2, channels) }, () => [] as Float32Array[]);
  // Cap encoded scratch at 1 MiB, independent of duration. Write directly into
  // history pages so a full-size interleaved buffer is never needed.
  const block = Math.floor(1048576 / stride / PAGE_SIZE) * PAGE_SIZE;
  for (let start = 0; start < length; start += block) {
    const count = Math.min(block, length - start);
    const bytes = await read(file, offset + start * stride, count * stride, progress);
    for (let channel = 0; channel < channels; channel++) {
      const samples = waveChannel(wave, bytes, channel);
      for (let page = 0; page < count; page += PAGE_SIZE) {
        const pcm = samples.subarray(page, page + PAGE_SIZE);
        peaks?.capture(channel, pcm, start + page);
        if (channel < planes.length) planes[channel].push(pcm);
        else {
          const index = (start + page) / PAGE_SIZE;
          foldChannel(channels, channel, pcm, planes[0][index], planes[1][index]);
        }
      }
    }
    progress?.update((start + count) / length);
  }
  return PcmAudio.fromPages(planes, rate, length, peaks);
}

export type AudioTracks = {
  file: File;
  selected: number;
  labels: string[];
  downmixed: boolean;
};

// The editor's timeline starts at the first audible sample. Native media
// and demuxed frames may use different origins (notably transport streams).
export type VideoSource = {
  file: File;
  offset: number;
  audioStart: number;
  videoEnd?: number;
  jpeg?: import('./aviAudio').MotionJpeg;
};

export type DecodedMedia = { pcm: PcmAudio; sourceDepth?: number; tracks?: AudioTracks; video?: VideoSource };

function mayContainVideo(file: File, head: DataView) {
  if (head.byteLength >= 12) {
    const tag = head.getUint32(0);
    const box = String.fromCharCode(...new Uint8Array(head.buffer, 4, 4));
    if (tag === 0x1a45dfa3 || ['ftyp', 'moov', 'mdat', 'wide', 'free', 'styp'].includes(box)) return true;
    if (head.byteLength > 396 && ((head.getUint8(0) === 0x47 && head.getUint8(188) === 0x47) ||
        (head.getUint8(4) === 0x47 && head.getUint8(196) === 0x47))) return true;
  }
  return file.type.startsWith('video/') || /\.(mov|mp4|m4v|qt|3gp[p2]?|3g2|mkv|webm|ogv|mka|ts|mts|m2ts)$/i.test(file.name);
}

// Retain a lazy local decoder only for the unedited source. New stereo
// revisions must never silently revert to the original multichannel file.
const originals=new WeakMap<PcmAudio,(job:JobProgress)=>Promise<PcmAudio>>();
export const sourceChannels=(audio:PcmAudio)=>originals.get(audio);

type Analysis = Awaited<ReturnType<typeof processAudioToSpectrogram>>;
type Phase = (label: string) => JobProgress;

// The editor needs both immutable PCM and a spectrum. The common WAV
// path can produce both in one pass, preserving the standalone decoder
// for file conversion, original multichannel exports and video containers.
export async function openMedia(file: File, phase: Phase, track?: number) {
  const media = await decodeMediaFile(file, phase('Reading audio'), track, phase);
  const analysis = media.analysis ?? await processAudioToSpectrogram(media.pcm, phase('Analyzing audio'));
  return { ...media, analysis };
}

// A picker and a local automation client create the same undoable document.
export async function importRecording(file: File, phase: Phase, track?: number): Promise<import('./recordings').ImportedRecording> {
  const { analysis, sourceDepth, tracks, video } = await openMedia(file, phase, track);
  const sourceFileName = tracks && tracks.labels.length > 1
    ? file.name.replace(/(\.[^.]*)?$/, ' - track ' + (tracks.selected + 1) + '$1')
    : file.name;
  return {
    audio: { sourceFileName, sourceDepth, ...analysis,
      operation: { id: crypto.randomUUID(), type: 'load', createdAt: Date.now() } },
    tracks, video,
  };
}

export async function decodeMediaFile(file: File, progress?: JobProgress, track?: number, phase?: Phase) {
  const result = await decode(file, progress, track, false, phase);
  if(result.pcm.sourcePeaks){
    const selected=result.tracks?.selected??track;
    originals.set(result.pcm,async job=>(await decode(file,job,selected,true)).pcm);
  }
  return result;
}

async function decode(file: File, progress: JobProgress | undefined, track: number | undefined,
  discrete: boolean, phase?: Phase): Promise<DecodedMedia & { analysis?: Analysis }> {
  if (!file.size) throw new AudioImportError('The file is empty. Download a local copy in Files and try again.');
  const head = await read(file, 0, Math.min(65536, file.size), progress);
  const wave = await waveHeader(file, head, progress);
  if (phase && wave && wave.channels <= 2) {
    const job = phase('Reading and analyzing audio');
    const analysis = await analyzeWave(wave, (offset, length) => read(file, offset, length, job), job);
    return { pcm: analysis.audioBuffer, sourceDepth: wave.bits, analysis };
  }
  if (wave) return { pcm: await decodeWave(file, wave, progress, discrete), sourceDepth: wave.bits };

  let source: Blob = file;
  let tracks: AudioTracks | undefined;
  let video: VideoSource | undefined;
  if (head.byteLength >= 12 && head.getUint32(0) === 0x52494646 && head.getUint32(8) === 0x41564920) { // RIFF AVI
    const { extractAviTrack } = await import('./aviAudio');
    checkCancelled(progress);
    const avi = await extractAviTrack(file, head, progress, track);
    if (avi?.hasVideo || !avi) video = { file, offset: 0, audioStart: 0, jpeg: avi?.jpeg };
    if (avi) {
      source = avi.audio;
      tracks = avi.tracks;
      if (avi.format) {
        const pcm = waveFormat(avi.format, 0, source.size);
        if (!pcm) throw new AudioImportError('This AVI needs audio conversion. Try a stereo PCM WAV export.');
        return { pcm: await decodeWave(source, pcm, progress, discrete), sourceDepth: pcm.bits, tracks, video };
      }
    }
  } else if (mayContainVideo(file, head)) {
    const { extractAudio } = await import('./videoAudio');
    checkCancelled(progress);
    const extracted = await extractAudio(file, head, progress, track, discrete);
    if (extracted) return extracted;
    if (file.type.startsWith('video/') || /\.(mov|mp4|m4v|mkv|webm|3gp|ogv|m?ts|m2ts)$/i.test(file.name)) {
      video = { file, offset: 0, audioStart: 0 };
    }
  }

  const data = await read(source, 0, source.size, progress);
  let decoded: AudioBuffer;
  try {
    // Decoding doesn't need a running playback device or autoplay permission.
    const context = new OfflineAudioContext(1, 1, 48000);
    decoded = await context.decodeAudioData(data.buffer as ArrayBuffer);
  } catch {
    throw new AudioImportError('This browser could not decode the file. Choose another recording or export its audio as a mono or stereo WAV.');
  }
  checkCancelled(progress);
  if (decoded.numberOfChannels > 8) throw new AudioImportError(channelError);
  const channels = Array.from({length: decoded.numberOfChannels}, (_,c) => decoded.getChannelData(c));
  return { pcm: discrete ? PcmAudio.fromChannels(channels,decoded.sampleRate) : mixDecoded(channels, decoded.sampleRate), tracks, video };
}

export async function decodeAudioFile(file: File, progress?: JobProgress): Promise<PcmAudio> {
  return (await decodeMediaFile(file, progress)).pcm;
}
