import { AudioImportError, SilentVideoError } from './importAudio';
import type { JobProgress } from './dsp/pool';

export interface MotionJpeg {
  rate: number;
  // Pairs of byte offsets. Decode only the frame under the audio cursor.
  frames: number[];
}

type Chunk = { id: string; kind?: string; start: number; end: number };
type Stream = { id: string; enabled: boolean; format?: DataView; codec?: string; channels: number };

function tag(bytes: DataView, i: number) {
  return String.fromCharCode(bytes.getUint8(i), bytes.getUint8(i + 1), bytes.getUint8(i + 2), bytes.getUint8(i + 3));
}

// AVI is a collection of RIFF lists. Walk only the known list levels and
// skip picture payloads and indexes by size. Each read is bounded even when
// the file contains very large frames or several OpenDML AVIX segments.
async function readAvi(file: File, head: DataView, progress?: JobProgress) {
  const invalid = 'This AVI is incomplete or damaged. Try downloading the original file again.';
  let cache = new DataView(new ArrayBuffer(0));
  let base = 0;
  const read = async (at: number, size: number) => {
    if (at + size <= head.byteLength) return new DataView(head.buffer, head.byteOffset + at, size);
    if (at < base || at + size > base + cache.byteLength) {
      progress?.signal.throwIfAborted();
      base = at;
      cache = new DataView(await file.slice(at, Math.min(file.size, at + 256 * 1024)).arrayBuffer());
      if (cache.byteLength < size) throw new AudioImportError(invalid);
    }
    return new DataView(cache.buffer, at - base, size);
  };

  let last = performance.now();
  async function* chunks(parent: Pick<Chunk, 'start' | 'end'>): AsyncGenerator<Chunk> {
    for (let i = parent.start; i + 8 <= parent.end;) {
      progress?.signal.throwIfAborted();
      const header = await read(i, 8);
      const id = tag(header, 0);
      const size = header.getUint32(4, true);
      const start = i + 8, end = start + size;
      if (end > parent.end) throw new AudioImportError(invalid);
      if (id === 'LIST' || id === 'RIFF') {
        if (size < 4) throw new AudioImportError(invalid);
        yield { id, kind: tag(await read(start, 4), 0), start: start + 4, end };
      } else {
        yield { id, start, end };
      }
      i = end + (size & 1);
      if (performance.now() - last > 80) {
        await new Promise(resolve => setTimeout(resolve, 0));
        last = performance.now();
      }
    }
  }

  const streams: Stream[] = [];
  const media: Chunk[] = [];
  let streamIndex = 0;
  let hasVideo = false;
  let jpeg: MotionJpeg | undefined;
  let frameId: string;
  for await (const riff of chunks({ start: 0, end: file.size })) {
    if (riff.id !== 'RIFF' || (riff.kind !== 'AVI ' && riff.kind !== 'AVIX')) continue;
    for await (const list of chunks(riff)) {
      if (list.kind === 'movi') media.push(list);
      if (list.kind !== 'hdrl') continue;
      for await (const entry of chunks(list)) {
        if (entry.kind !== 'strl') continue;
        // Stream numbers include non-audio streams such as video and subtitles.
        const id = String(streamIndex++).padStart(2, '0') + 'wb';
        let enabled: boolean | undefined;
        let format: DataView | undefined;
        for await (const part of chunks(entry)) {
          const size = part.end - part.start;
          if (part.id === 'strh' && size >= 12) {
            const data = await read(part.start, Math.min(28, size));
            if (tag(data, 0) === 'vids') {
              hasVideo = true;
              if (!jpeg && size >= 28 && /^(MJPG|JPEG)$/i.test(tag(data, 4))) {
                const rate = data.getUint32(24, true) / data.getUint32(20, true);
                if (rate > 0 && Number.isFinite(rate)) {
                  jpeg = { rate, frames: [] };
                  frameId = id.slice(0, 2) + 'dc';
                }
              }
            }
            if (tag(data, 0) === 'auds') enabled = !(data.getUint32(8, true) & 1);
          }
          if (part.id === 'strf' && size >= 16) format = await read(part.start, Math.min(40, size));
        }
        if (enabled === undefined) continue;
        const code = format?.getUint16(0, true);
        const channels = format?.getUint16(2, true) ?? 0;
        const codec = code === 0x55 ? 'MP3' : code === 1 || code === 3 || code === 0xfffe ? 'PCM' : undefined;
        streams.push({ id, enabled, format, codec, channels });
      }
    }
  }
  async function scan(audioId?: string) {
    // Blob slices reference the local file. Only the selected audio is exposed
    // to the paged WAV reader or the browser's MP3 decoder.
    const parts: Blob[] = [];
    const collect = (chunk: Chunk) => {
      if (jpeg && chunk.id === frameId) {
        const offsets = jpeg.frames;
        if (chunk.end > chunk.start) offsets.push(chunk.start, chunk.end);
        else if (offsets.length) offsets.push(offsets.at(-2)!, offsets.at(-1)!); // Repeated frame
      }
      if (chunk.id === audioId && chunk.end > chunk.start) parts.push(file.slice(chunk.start, chunk.end));
    };
    for (const list of media) {
      for await (const chunk of chunks(list)) {
        if (chunk.kind === 'rec ') {
          for await (const frame of chunks(chunk)) collect(frame);
        } else collect(chunk);
      }
    }
    progress?.signal.throwIfAborted();
    return parts;
  }
  return { streams, jpeg, hasVideo, scan };
}

// Index picture offsets without constructing an audio blob. Silent AVI files
// and AVIs with unsupported soundtracks can still be used for sonification.
export async function aviPictures(file: File, head: DataView, signal: AbortSignal) {
  const { scan, jpeg } = await readAvi(file, head, { signal, update: () => {} });
  if (!jpeg) return;
  await scan();
  return jpeg.frames.length ? jpeg : undefined;
}

export async function extractAviTrack(file: File, head: DataView, progress?: JobProgress, preferred?: number) {
  const { streams, jpeg, hasVideo, scan } = await readAvi(file, head, progress);
  if (!streams.length) throw new SilentVideoError();
  const supported = (track: Stream) => !!track.codec && track.channels >= 1 && track.channels <= 8;
  const main = streams.findIndex(t => t.enabled && supported(t));
  const selected = preferred ?? (main < 0 ? streams.findIndex(supported) : main);
  const track = streams[selected];
  if (!track || !supported(track)) {
    if (streams.length === 1 && preferred === undefined) return null; // Try native AVI support.
    throw new AudioImportError('Choose an AVI track with up to eight channels of PCM or MP3 audio.');
  }

  const parts = await scan(track.id);
  if (!parts.length) throw new AudioImportError('The selected AVI audio track is empty.');
  const labels = streams.map((s, i) => [i + 1, s.codec, s.channels === 1 ? 'Mono' :
    s.channels === 2 ? 'Stereo' : s.channels + ' ch'].filter(Boolean).join(' · '));
  return {
    audio: new Blob(parts), hasVideo, jpeg: jpeg?.frames.length ? jpeg : undefined,
    format: track.codec === 'PCM' ? track.format : undefined,
    tracks: streams.length > 1 ? { file, selected, labels, downmixed: track.channels > 2 } : undefined,
  };
}
