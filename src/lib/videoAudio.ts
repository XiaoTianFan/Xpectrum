import {
  AudioSampleSink, BlobSource, CustomSource, Input, MATROSKA, MP4, MPEG_TS, OGG, QTFF, WEBM,
  type AudioSample, type InputAudioTrack,
} from 'mediabunny';
import { AudioImportError, type DecodedMedia } from './importAudio';
import { PAGE_SIZE, PcmAudio } from './dsp/pcm';
import { foldChannel, SourcePeaks } from './dsp/surround';
import { trackBounds } from './trackTiming';
import type { JobProgress } from './dsp/pool';

const maxCacheSize = 2 * 1024 * 1024;

// Some M2TS muxers mark AAC as private data in the program map. Only
// reinterpret that entry if its own audio PES packet starts with an ADTS
// sync word. The adapter works on a temporary read, never the original file.
function payloadStart(bytes: Uint8Array, at: number) {
  if (!(bytes[at + 1] & 0x40) || !(bytes[at + 3] & 0x10)) return -1;
  return at + 4 + ((bytes[at + 3] & 0x20) ? 1 + bytes[at + 4] : 0);
}

function findAdts(head: DataView) {
  const bytes = new Uint8Array(head.buffer, head.byteOffset, head.byteLength);
  const ids = new Set<number>();
  for (let at = 4; at + 188 <= bytes.length; at += 192) {
    const p = payloadStart(bytes, at);
    if (p < 0 || p + 9 > at + 188 || bytes[p] || bytes[p + 1] || bytes[p + 2] !== 1) continue;
    if ((bytes[p + 3] & 0xe0) !== 0xc0 && bytes[p + 3] !== 0xbd) continue;
    const a = p + 9 + bytes[p + 8];
    if (a + 7 <= at + 188 && bytes[a] === 0xff && (bytes[a + 1] & 0xf6) === 0xf0 &&
        ((bytes[a + 2] >> 2) & 15) < 13) {
      ids.add(((bytes[at + 1] & 31) << 8) | bytes[at + 2]);
    }
  }
  return ids;
}

function identifyPrivateAac(bytes: Uint8Array, at: number, ids: Set<number>) {
  const p = payloadStart(bytes, at);
  if (p < 0 || p >= at + 188) return;
  const table = p + 1 + bytes[p];
  if (table + 12 > at + 188 || bytes[table] !== 2 || (bytes[table + 1] & 0xf0) !== 0xb0) return;
  const size = (i: number) => ((bytes[i] & 15) << 8) | bytes[i + 1];
  const end = Math.min(at + 188, table + 3 + size(table + 1) - 4);
  for (let i = table + 12 + size(table + 10); i + 5 <= end; i += 5 + size(i + 3)) {
    if (bytes[i] === 6 && ids.has(((bytes[i + 1] & 31) << 8) | bytes[i + 2])) bytes[i] = 15;
  }
}

function videoSource(file: File, head: DataView) {
  // AVCHD uses a four-byte time code before every 188-byte transport packet.
  // Expose plain TS to the demuxer without rewriting a camera file in memory.
  if (head.byteLength > 388 && [4, 196, 388].every(i => head.getUint8(i) === 0x47)) {
    const adts = findAdts(head);
    return new CustomSource({
      maxCacheSize, prefetchProfile: 'fileSystem',
      getSize: () => Math.floor(file.size / 192) * 188,
      async read(start, end) {
        const first = Math.floor(start / 188);
        const last = Math.ceil(end / 188);
        const bytes = new Uint8Array(await file.slice(first * 192, last * 192).arrayBuffer());
        for (let i = 0; i < last - first; i++) {
          const at = i * 192 + 4;
          if (adts.size) identifyPrivateAac(bytes, at, adts);
          bytes.copyWithin(i * 188, at, at + 188);
        }
        return bytes.subarray(start - first * 188, end - first * 188);
      },
    });
  }
  return new BlobSource(file, { maxCacheSize, useStreamReader: false });
}

// Decode only the selected track into the editor's immutable page layout.
// Copy native samples before closing them so decoder buffers are freed promptly.
class AudioPages {
  private readonly planes: Float32Array[][];
  private scratch?: Float32Array;
  private peaks?: SourcePeaks;
  private length = 0;

  constructor(private rate: number, private channels: number, discrete=false) {
    this.planes = Array.from({ length: discrete? channels : Math.min(2, channels) }, () => []);
    if (!discrete && channels > 2) {
      this.scratch = new Float32Array(PAGE_SIZE);
      this.peaks = new SourcePeaks(channels);
    }
  }

  append(sample: AudioSample) {
    if (sample.sampleRate !== this.rate || sample.numberOfChannels !== this.channels) {
      throw new AudioImportError('The audio format changes during this track. Try a different track or an audio export.');
    }
    const end = sample.numberOfFrames;
    for (let pos = 0; pos < end;) {
      const offset = this.length % PAGE_SIZE;
      const count = Math.min(PAGE_SIZE - offset, end - pos);
      for (let c = 0; c < this.planes.length; c++) {
        const plane = this.planes[c];
        if (!offset) plane.push(new Float32Array(PAGE_SIZE));
        const dest = plane.at(-1)!.subarray(offset, offset + count);
        sample.copyTo(dest, {
          format: 'f32-planar', planeIndex: c, frameOffset: pos, frameCount: count,
        });
        this.peaks?.capture(c, dest, this.length);
      }
      for (let c = this.planes.length; c < this.channels; c++) {
        const extra = this.scratch.subarray(0, count);
        sample.copyTo(extra, { format: 'f32-planar', planeIndex: c, frameOffset: pos, frameCount: count });
        this.peaks.capture(c, extra, this.length);
        foldChannel(this.channels, c, extra, this.planes[0].at(-1).subarray(offset), this.planes[1].at(-1).subarray(offset));
      }
      // Raw float recordings can contain non-finite values. A single NaN
      // would otherwise poison every FFT window containing that sample.
      for (const plane of this.planes) {
        const page = plane.at(-1)!;
        for (let i = offset; i < offset + count; i++) if (!Number.isFinite(page[i])) page[i] = 0;
      }
      this.length += count;
      pos += count;
    }
  }

  finish(first: number, duration: number | null) {
    const { start, length } = trackBounds(this.length, this.rate, first, duration);
    if (!length) throw new AudioImportError('The selected audio track is empty.');
    const raw = PcmAudio.fromPages(this.planes, this.rate, this.length);
    // Shift in place before handing ownership to history. No second PCM copy.
    for (const [channel, plane] of this.planes.entries()) {
      if (start) {
        for (let i = 0; i < length; i += PAGE_SIZE) {
          raw.copyTo(plane[i / PAGE_SIZE], 0, channel, i + start, Math.min(PAGE_SIZE, length - i));
        }
      }
      plane.length = Math.ceil(length / PAGE_SIZE);
      if (length % PAGE_SIZE) plane[plane.length - 1] = plane.at(-1)!.subarray(0, length % PAGE_SIZE);
    }
    if (this.peaks) this.peaks.offset = start;
    return PcmAudio.fromPages(this.planes, this.rate, length, this.peaks);
  }
}

async function decodeTrack(track: InputAudioTrack, progress?: JobProgress,discrete=false) {
  const duration = await track.getDurationFromMetadata();
  const sink = new AudioSampleSink(track);
  let pages: AudioPages | undefined;
  let first: number | undefined;
  let last = performance.now();
  for await (const sample of sink.samples()) {
    try {
      progress?.signal.throwIfAborted();
      const { numberOfChannels, sampleRate, timestamp } = sample;
      if (numberOfChannels < 1 || numberOfChannels > 8 || sampleRate < 8000 || sampleRate > 96000) {
        throw new AudioImportError('This track needs audio conversion before playback.');
      }
      pages ??= new AudioPages(sampleRate, numberOfChannels,discrete);
      first ??= timestamp;
      pages.append(sample);
      if (performance.now() - last > 80) {
        if (duration && duration > 0) progress?.update(Math.max(0, Math.min(1, timestamp / duration)));
        await new Promise(resolve => setTimeout(resolve, 0));
        last = performance.now();
      }
    } finally {
      sample.close();
    }
  }
  if (!pages || first === undefined) throw new AudioImportError('This audio track contains no samples.');
  return pages.finish(first, duration);
}

async function describe(track: InputAudioTrack, i: number) {
  const [codec, language, name, channels] = await Promise.all([
    track.getCodec(), track.getLanguageCode(), track.getName(), track.getNumberOfChannels(),
  ]);
  const title = name && !/^(?:soundhandler|audio)$/i.test(name) ? name : null;
  const lang = language && language !== 'und' ? language.toUpperCase() : null;
  const layout = channels > 2 ? channels + ' ch → Stereo' : channels === 2 ? 'Stereo' : 'Mono';
  return [String(i + 1), title, lang, codec?.toUpperCase(), layout].filter(Boolean).join(' · ');
}

export function openVideoInput(file: File, head: DataView) {
  return new Input({
    source: videoSource(file, head),
    formats: [MP4, QTFF, WEBM, MATROSKA, MPEG_TS, OGG],
  });
}

async function videoTiming(input: Input, track: InputAudioTrack, file: File) {
  const pictures = await input.getVideoTracks();
  if (!pictures.length) return;
  const [firstAudio, firstFrame, end] = await Promise.all([
    track.getFirstTimestamp().catch(() => 0), pictures[0].getFirstTimestamp().catch(() => 0),
    pictures[0].getDurationFromMetadata().catch(() => null),
  ]);
  // AAC priming is already removed from our PCM. Keep a positive audio
  // delay relative to the start of the movie, even on an alternate track.
  const audioStart = Math.max(0, firstAudio);
  const origin = Math.max(0, Math.min(firstFrame, audioStart));
  const videoEnd = end && end > firstFrame ? end - origin : undefined;
  return { file, offset: audioStart - origin, audioStart, videoEnd };
}

// Restrict inputs to local containers. Playlists must never trigger external requests.
export async function extractAudio(
  file: File, head: DataView, progress?: JobProgress, preferred?: number, discrete=false,
): Promise<DecodedMedia | null> {
  const input = openVideoInput(file, head);
  const abort = () => input.dispose();
  progress?.signal.addEventListener('abort', abort, { once: true });
  try {
    if (!await input.canRead()) return null;
    const tracks = await input.getAudioTracks();
    if (!tracks.length) throw new AudioImportError('No audio track was found in this video. Choose a video with sound.');
    const labels = await Promise.all(tracks.map((t, i) => describe(t, i).catch(() => 'Track ' + (i + 1))));
    const main = preferred ?? (tracks.length === 1 ? 0 :
      tracks.indexOf(await input.getPrimaryAudioTrack().catch(() => tracks[0])));
    const order = preferred === undefined ? [...new Set([main, ...tracks.keys()])] : [preferred];
    for (const selected of order) {
      progress?.signal.throwIfAborted();
      const track = tracks[selected];
      if (!track) continue;
      let pcm: PcmAudio | undefined;
      // WebKit can advertise Opus/Vorbis via WebCodecs yet hang or terminate
      // the page during decode. Use its offline audio decoder for these codecs.
      try {
        const codec = await track.getCodec();
        const offline = (codec === 'opus' || codec === 'vorbis') && globalThis.navigator?.vendor === 'Apple Computer, Inc.';
        if (!offline && await track.canDecode()) pcm = await decodeTrack(track, progress,discrete);
      } catch {
        // A missing or malformed codec on this track must not block other tracks.
        progress?.signal.throwIfAborted();
      }
      if (!pcm) {
        // Older Safari and some desktop builds expose more codecs to Web
        // Audio than to WebCodecs. Pass just this soundtrack to that decoder.
        try {
          const { decodeAudioPackets } = await import('./videoFallback');
          pcm = await decodeAudioPackets(track, progress,discrete);
        } catch {
          progress?.signal.throwIfAborted();
          continue;
        }
      }
      progress?.signal.throwIfAborted();
      const downmixed = await track.getNumberOfChannels().catch(() => pcm.numberOfChannels) > 2;
      const video = await videoTiming(input, track, file).catch(() => undefined);
      progress?.signal.throwIfAborted();
      return { pcm, video, tracks: tracks.length > 1 || downmixed ? { file, selected, labels, downmixed } : undefined };
    }
    if (tracks.length === 1) return null;
    throw new AudioImportError('This audio track could not be decoded. Try another track or export a stereo AAC or WAV file.');
  } catch (error) {
    progress?.signal.throwIfAborted();
    if (error instanceof AudioImportError) throw error;
    throw new AudioImportError('The video could not be read. Check that the download is complete and the file is unprotected.');
  } finally {
    progress?.signal.removeEventListener('abort', abort);
    input.dispose();
  }
}
