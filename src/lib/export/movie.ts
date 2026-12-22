import {
  BufferTarget, EncodedPacket, EncodedAudioPacketSource, AudioSample, AudioSampleSource, canEncodeAudio, EncodedPacketSink, EncodedVideoPacketSource,
  MovOutputFormat, Mp4OutputFormat, Output, Quality, QUALITY_HIGH, StreamTarget, VideoSample,
  VideoSampleSink, VideoSampleSource, WebMOutputFormat, type InputVideoTrack, type StreamTargetChunk,
} from 'mediabunny';
import { mapTime, type Point } from '../processors/warp';
import type { SelectionArea } from '../../store';
import type { VideoSource } from '../importAudio';
import type { PcmAudio } from '../dsp/pcm';
import { PlaybackLoop, type PlaybackSource } from '../dsp/playbackLoop';
import { openVideoInput } from '../videoAudio';
import { chunks, exportPlan, outputGain, Resampler, sourceBlock } from './render';
import { pcmBlock, type ExportOptions } from './pcm';

export type MovieFormat = 'mp4' | 'mov' | 'webm';
type MovieOptions = Omit<ExportOptions, 'format'> & {
  // The Console supplies an absolute, already-trimmed timeline. Do not
  // remux extra frames after a short cut near the end of the picture.
  exactDuration?: boolean;
};
type Range = { start: number; end: number };
type Tick = (time: number) => Promise<void>;

// Keep completed chunks as browser-managed Blobs. The muxer can still
// seek back and patch container headers without copying an entire movie.
function movieTarget() {
  let parts: Blob[] = [];
  let length = 0;
  const target = new StreamTarget(new WritableStream<StreamTargetChunk>({
    write({ data, position }) {
      if (position === length) parts.push(new Blob([data]));
      else {
        const existing = new Blob(parts);
        parts = [existing.slice(0, position)];
        if (position > length) parts.push(new Blob([new Uint8Array(position - length)]));
        parts.push(new Blob([data]), existing.slice(position + data.length));
      }
      length = Math.max(length, position + data.length);
    },
  }), { chunked: true, chunkSize: 2 ** 21 });
  return { target, finish: (type: string) => new Blob(parts, { type }) };
}

async function soundtrack(format: MovieFormat, options: MovieOptions, channels: number) {
  const codec = format === 'mp4' ? 'aac' : format === 'webm' ? 'opus'
    : options.depth === 32 ? 'pcm-f32' : options.depth === 24 ? 'pcm-s24' : 'pcm-s16';
  if (format === 'mov') return new EncodedAudioPacketSource(codec);
  const config = { numberOfChannels: channels, sampleRate: options.rate, bitrate: options.bitrate * 1000 };
  // Some native WebKit encoders stamp every packet from one input block
  // with the same time. The worker AAC encoder accounts for priming and
  // timestamps each packet from the sample count on every browser.
  if (codec === 'aac') {
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
  } else if (!await canEncodeAudio(codec, config)) {
    throw new Error('Opus encoding is unavailable. Choose MP4 or MOV.');
  }
  return new AudioSampleSource({ codec, quality: new Quality({ bitrate: config.bitrate }) });
}

function* audioBlocks(pcm: PlaybackSource, ranges: (Range & { offset: number })[], options: MovieOptions, format: MovieFormat, stats?:{saturated:number}) {
  const ratio = pcm.sampleRate / options.rate;
  const resample = new Resampler(ratio);
  // One 20 ms frame per WebCodecs input keeps native Opus timestamps
  // distinct on WebKit. Carry partial frames across cuts without padding.
  const size = format === 'webm' ? 960 : format==='mov' ? 2048 : 32768;
  const count = options.channel === 'source' ? pcm.planes.length : 1;
  const buffer = Array.from({ length: count }, () => new Float32Array(size));
  let samples = 0, used = 0;
  const flush = () => {
    if(format==='mov'){
      const data=pcmBlock(buffer.map(c=>c.subarray(0,used)),options.depth,false,options.dither,samples,options.seed,stats);
      const packet={bytes:new Uint8Array(data),timestamp:samples/options.rate,duration:used/options.rate,close:()=>{}};
      samples+=used;
      used=0;
      return packet;
    }
    const data = new Float32Array(count * used);
    buffer.forEach((channel, i) => data.set(channel.subarray(0, used), i * used));
    const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: count,
      sampleRate: options.rate, timestamp: samples / options.rate });
    samples += used;
    used = 0;
    return sample;
  };
  for (const range of ranges) {
    for (const chunk of chunks(range.end - range.start, ratio)) {
      const planes = sourceBlock(pcm, range.offset + chunk.start, chunk.length, options.channel);
      const channels = outputGain(resample.convert(planes, chunk), options.gain);
      for (let start = 0; start < chunk.count;) {
        const n = Math.min(size - used, chunk.count - start);
        channels.forEach((channel, i) => buffer[i].set(channel.subarray(start, start + n), used));
        used += n;
        start += n;
        if (used === size) yield flush();
      }
    }
  }
  if (used) yield flush();
}

// Encode a short soundtrack-only preview through the actual movie encoder.
// No picture decode or video codec is needed for this audition.
export async function previewSoundtrack(pcm: PcmAudio, options: MovieOptions,
  format: 'mp4' | 'webm', signal: AbortSignal) {
  const audio = await soundtrack(format, options, pcm.planes.length);
  if (!(audio instanceof AudioSampleSource)) throw new Error('Expected a compressed soundtrack.');
  signal.throwIfAborted();
  const target = new BufferTarget();
  const output = new Output({ target, format: format === 'mp4' ? new Mp4OutputFormat() : new WebMOutputFormat() });
  output.addAudioTrack(audio);
  try {
    await output.start();
    for (const sample of audioBlocks(pcm, [{ start: 0, end: pcm.length, offset: 0 }], options, format)) {
      try {
        signal.throwIfAborted();
        if (sample instanceof AudioSample) await audio.add(sample);
      } finally { sample.close(); }
    }
    audio.close();
    await output.finalize();
    return target.buffer;
  } catch (error) {
    if (output.state === 'started') await output.cancel().catch(() => {});
    throw error;
  }
}

async function copyPicture(track: InputVideoTrack, destination: EncodedVideoPacketSource, origin: number, tick: Tick) {
  const config = await track.getDecoderConfig();
  let first = true;
  for await (const packet of new EncodedPacketSink(track).packets()) {
    const time = packet.timestamp - origin;
    await tick(time);
    await destination.add(packet.clone({ timestamp: time }), first && config ? { decoderConfig: config } : undefined);
    first = false;
  }
  if (first) throw new Error('The movie has no readable frames.');
}

// Decode from the preceding key frame. The first visible frame may start
// before the cut. Hold one frame until its successor gives its exact end.
async function* pictureFrames(sink: VideoSampleSink, start: number, end: number, first: number) {
  const request = Math.max(start, first);
  let pending: VideoSample | undefined;
  try {
    for await (const sample of sink.samples(request, Math.max(end, request + .000001))) {
      const previous = pending;
      pending = sample;
      if (previous) {
        try { yield { sample: previous, until: Math.min(end, sample.timestamp) }; }
        finally { previous.close(); }
      }
    }
    pending ??= await sink.getSample(request);
    if (!pending) throw new Error('No picture is available for the selected time.');
    yield { sample: pending, until: end };
  } finally {
    pending?.close();
  }
}

async function* jpegFrames(video: VideoSource, start: number, end: number) {
  const { rate, frames } = video.jpeg;
  const last = frames.length / 2 - 1;
  for (let i = Math.max(0, Math.min(last, Math.floor(start * rate))); i <= last && i / rate < end; i++) {
    const image = await createImageBitmap(video.file.slice(frames[2 * i], frames[2 * i + 1], 'image/jpeg'));
    try {
      const sample = new VideoSample(image, { timestamp: i / rate });
      try { yield { sample, until: i === last ? end : Math.min(end, (i + 1) / rate) }; }
      finally { sample.close(); }
    } finally { image.close(); }
  }
}

async function renderPicture(track: InputVideoTrack | undefined, video: VideoSource, destination: VideoSampleSource,
  ranges: Range[], rate: number, tick: Tick, map?: Point[]) {
  const sink = track && new VideoSampleSink(track);
  const first = track ? await track.getFirstTimestamp() : 0;
  let elapsed = 0;
  let canvas: HTMLCanvasElement | undefined;
  for (const range of ranges) {
    const start = video.audioStart + mapTime(map,range.start/rate,true);
    const end = video.audioStart + mapTime(map,range.end/rate,true);
    const frames = sink ? pictureFrames(sink, start, end, first) : jpegFrames(video, start, end);
    let cursor = start;
    for await (const { sample, until } of frames) {
      if (until <= cursor) continue;
      const time = (elapsed-range.start)/rate + mapTime(map,cursor-video.audioStart);
      await tick(time);
      const duration = mapTime(map,until-video.audioStart)-mapTime(map,cursor-video.audioStart);
      if(duration<=0){cursor=until;continue;}
      const keyFrame = cursor === start;
      const w = sample.displayWidth, h = sample.displayHeight;
      if (sample.rotation || sample.flip || w % 2 || h % 2) {
        if (!canvas) {
          canvas = document.createElement('canvas');
          canvas.width = w + w % 2;
          canvas.height = h + h % 2;
        }
        sample.drawWithFit(canvas.getContext('2d', { alpha: false }), { fit: 'contain' });
        const upright = new VideoSample(canvas, { timestamp: time, duration });
        try { await destination.add(upright, { keyFrame }); }
        finally { upright.close(); }
      } else {
        sample.setTimestamp(time);
        sample.setDuration(duration);
        await destination.add(sample, { keyFrame });
      }
      cursor = until;
    }
    elapsed += range.end - range.start;
  }
}

export async function exportMovie(video: VideoSource, pcm: PcmAudio, selections: SelectionArea[], options: MovieOptions,
  format: MovieFormat, signal: AbortSignal, progress: (percent: number) => void, map?: Point[], stats?:{saturated:number}) {
  const { ranges, source } = exportPlan(pcm, selections, options);
  const duration = ranges.reduce((n, r) => n + r.end - r.start, 0) / pcm.sampleRate;
  const container = format === 'mp4' ? new Mp4OutputFormat({ fastStart: false })
    : format === 'mov' ? new MovOutputFormat({ fastStart: false }) : new WebMOutputFormat();
  const head = new DataView(await video.file.slice(0, 65536).arrayBuffer());
  signal.throwIfAborted();
  const input = video.jpeg ? undefined : openVideoInput(video.file, head);
  const target = movieTarget();
  const output = new Output({ format: container, target: target.target });
  try {
    const track = await input?.getPrimaryVideoTrack();
    if (!track && !video.jpeg) throw new Error('Cannot read this picture. Try a video in MP4, MOV or WebM.');
    const codec = await track?.getCodec();
    const whole = ranges.length === 1 && !ranges[0].start && ranges[0].end === pcm.length;
    const compatible = format === 'webm' ? ['vp8','vp9','av1'].includes(codec) : ['avc','hevc'].includes(codec);
    const copy = !map && whole && compatible && Math.abs(await track.getFirstTimestamp() - video.audioStart) < .00001 &&
      Math.abs(await track.computeDuration() - video.audioStart - duration) < (options.exactDuration ? 1 / pcm.sampleRate : .05);
    const picture = copy ? new EncodedVideoPacketSource(codec)
      : new VideoSampleSource({ codec: format === 'webm' ? 'vp9' : 'avc', quality: QUALITY_HIGH });
    if (!copy && (typeof VideoEncoder === 'undefined' || (track && !await track.canDecode()))) {
      throw new Error('This browser cannot render these video frames. Try a browser with WebCodecs or export audio only.');
    }
    const transform = copy && container.supportsVideoTransformationMetadata ? await track.getTransformationMatrix() : undefined;
    output.addVideoTrack(picture, { transformationMatrix: transform });
    const audio = await soundtrack(format, options, options.channel === 'source' ? pcm.planes.length : 1);
    output.addAudioTrack(audio);
    if (source instanceof PlaybackLoop) await source.prepare();
    signal.throwIfAborted();
    await output.start();

    // Feed the two tracks in timestamp order to bound the muxer's queue.
    const blocks = audioBlocks(source, ranges, options, format, stats);
    let audioEnd = 0, last = performance.now();
    const tick: Tick = async time => {
      signal.throwIfAborted();
      while (audioEnd <= time) {
        const next = blocks.next();
        if (next.done === true) break;
        const sample = next.value;
        try {
          if(audio instanceof EncodedAudioPacketSource && 'bytes' in sample) {
            await audio.add(new EncodedPacket(sample.bytes,'key',sample.timestamp,sample.duration),{
              decoderConfig:{codec:options.depth===32?'pcm-f32':options.depth===24?'pcm-s24':'pcm-s16',
                sampleRate:options.rate,numberOfChannels:options.channel==='source'?pcm.numberOfChannels:1}
            });
          } else if(audio instanceof AudioSampleSource && sample instanceof AudioSample) await audio.add(sample);
          else throw new Error('Unexpected movie audio format.');
          audioEnd = sample.timestamp + sample.duration;
        } finally { sample.close(); }
        signal.throwIfAborted();
      }
      if (performance.now() - last > 70) {
        progress(Math.max(0, Math.min(99, Math.floor(time / duration * 100))));
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        last = performance.now();
      }
    };
    if (picture instanceof EncodedVideoPacketSource) await copyPicture(track, picture, video.audioStart, tick);
    else await renderPicture(track, video, picture, ranges, pcm.sampleRate, tick, map);
    picture.close();
    await tick(Infinity);
    audio.close();
    await output.finalize();
    signal.throwIfAborted();
    return target.finish(container.mimeType);
  } catch (error) {
    if (output.state === 'started') await output.cancel().catch(() => {});
    throw error;
  } finally {
    input?.dispose();
  }
}
