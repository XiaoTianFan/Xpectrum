import type { MovieFormat } from './export/movie';
import type { SelectionArea } from '../store';
import { PlaybackLoop } from './dsp/playbackLoop';
import type { PcmAudio } from './dsp/pcm';
import type { Encoder, EncodeJob } from './export/encode';
import { pcmBlock, pcmHeader, type ExportOptions } from './export/pcm';
import { chunks, convertedFrames, exportPlan, sourceBlock } from './export/render';

export function exportName(name: string, format: ExportOptions['format'] | MovieFormat) {
  const base = name.trim().replace(/\.(wav|aiff?|mp3|mp4|mov|webm)$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ').replace(/\.+$/g, '').slice(0, 120);
  return (base || 'audio') + '.' + format;
}

export function encodePcm16Wav(buffer: PcmAudio) {
  return encodePcmWav(buffer, 16);
}

export function encodePcmWav(buffer: PcmAudio, bits: 16 | 24 | 32) {
  const { header, size } = pcmHeader(buffer.length, buffer.numberOfChannels, buffer.sampleRate, bits, false);
  const bytes = new Uint8Array(size);
  bytes.set(new Uint8Array(header));
  let offset = header.byteLength;
  for (let page = 0; page < buffer.planes[0].length; page++) {
    const block = pcmBlock(buffer.planes.map(p => p[page]), bits, false);
    bytes.set(new Uint8Array(block), offset);
    offset += block.byteLength;
  }
  return bytes.buffer;
}

const types = { wav: 'audio/wav', aiff: 'audio/aiff', mp3: 'audio/mpeg' };

export async function exportRecording(audio: PcmAudio, selections: SelectionArea[], options: ExportOptions,
  signal: AbortSignal, progress: (percent: number) => void, stats?:{saturated:number}) {
  const { format, channel, rate, depth } = options;
  const { ranges, source } = exportPlan(audio, selections, options);
  const ratio = audio.sampleRate / rate;
  const frames = ranges.reduce((sum, r) => sum + convertedFrames(r.end - r.start, ratio), 0);
  const channels = channel === 'source' ? audio.numberOfChannels : 1;
  const pcm = format === 'mp3' ? null : pcmHeader(frames, channels, rate, depth, format === 'aiff');
  const parts: BlobPart[] = pcm ? [pcm.header] : [];
  if (source instanceof PlaybackLoop) await source.prepare();
  let worker: Worker | undefined;
  let fallback: Encoder;
  let rejectJob: ((reason: unknown) => void) | undefined;
  const cancel = () => {
    worker?.terminate();
    rejectJob?.(signal.reason);
  };
  let done = 0;
  const encode = async (job: EncodeJob) => {
    if (!worker) {
      fallback ??= new (await import('./export/encode')).Encoder();
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      return fallback.encode(job);
    }
    return new Promise<ArrayBuffer[]>((resolve, reject) => {
      rejectJob = reject;
      worker.onmessage = ({ data }) => {
        if(data.error) return reject(new Error(data.error));
        if(stats) stats.saturated=data.saturated;
        resolve(data.blocks);
      };
      worker.onerror = worker.onmessageerror = () => reject(new Error('Encoder unavailable. Reload and try again.'));
      worker.postMessage(job, job.planes.map(p => p.buffer));
    });
  };
  try {
    signal.throwIfAborted();
    try { worker = new Worker(new URL('./export/encode.worker.ts', import.meta.url), { type: 'module' }); }
    catch { /* Use the same encoder in small chunks on the page. */ }
    signal.addEventListener('abort', cancel);
    for (const { start, end, offset } of ranges) {
      for (const chunk of chunks(end - start, ratio)) {
        signal.throwIfAborted();
        const planes = sourceBlock(source, offset + chunk.start, chunk.length, channel);
        done += chunk.count;
        const blocks = await encode({ options, ratio, planes, chunk, last: done === frames });
        rejectJob = undefined;
        signal.throwIfAborted();
        parts.push(...blocks);
        progress(Math.round(done * 100 / frames));
      }
    }
    signal.throwIfAborted();
    if(stats && fallback) stats.saturated=fallback.stats.saturated;
    if (pcm?.pad) parts.push(new Uint8Array(1));
    return new Blob(parts, { type: types[format] });
  } finally {
    signal.removeEventListener('abort', cancel);
    worker?.terminate();
  }
}
