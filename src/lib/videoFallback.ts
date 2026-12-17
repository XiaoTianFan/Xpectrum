import {
  BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, FlacOutputFormat, Mp3OutputFormat,
  Mp4OutputFormat, OggOutputFormat, Output, type InputAudioTrack,
} from 'mediabunny';
import { PcmAudio } from './dsp/pcm';
import { trackBounds } from './trackTiming';
import type { JobProgress } from './dsp/pool';

// Copy encoded packets without transcoding or bringing the video into the
// offline decoder. This chunk is loaded only when direct decoding fails.
export async function decodeAudioPackets(track: InputAudioTrack, progress?: JobProgress) {
  progress?.signal.throwIfAborted();
  const codec = await track.getCodec();
  if (!codec) throw new Error('Unknown audio encoding');
  const format = codec === 'opus' || codec === 'vorbis' ? new OggOutputFormat()
    : codec === 'flac' ? new FlacOutputFormat()
    : codec === 'mp3' ? new Mp3OutputFormat() : new Mp4OutputFormat();
  const target = new BufferTarget();
  const output = new Output({ format, target });
  const sink = new EncodedPacketSink(track);
  const source = new EncodedAudioPacketSource(codec);
  output.addAudioTrack(source);
  const config = await track.getDecoderConfig();
  const duration = await track.getDurationFromMetadata();
  await output.start();
  let first: number | undefined;
  let last = performance.now();
  try {
    for await (const packet of sink.packets()) {
      progress?.signal.throwIfAborted();
      const meta = first === undefined && config ? { decoderConfig: config } : undefined;
      first ??= packet.timestamp;
      await source.add(packet.clone({ timestamp: packet.timestamp - first }), meta);
      if (performance.now() - last > 80) {
        if (duration && duration > 0) progress?.update(Math.min(1, (packet.timestamp - first) / duration));
        await new Promise(resolve => setTimeout(resolve, 0));
        last = performance.now();
      }
    }
    await output.finalize();
  } catch (error) {
    await output.cancel();
    throw error;
  }
  progress?.signal.throwIfAborted();
  const context = new OfflineAudioContext(1, 1, 48000);
  let audio = await context.decodeAudioData(target.buffer);
  progress?.signal.throwIfAborted();
  if (audio.numberOfChannels > 2) {
    const downmix = new OfflineAudioContext(2, audio.length, audio.sampleRate);
    const node = downmix.createBufferSource();
    node.buffer = audio;
    node.connect(downmix.destination);
    node.start();
    audio = await downmix.startRendering();
  }
  const { start, length } = trackBounds(audio.length, audio.sampleRate, first ?? 0, duration);
  if (!length) throw new Error('Empty audio');
  const channels = Array.from({ length: audio.numberOfChannels },
    (_, c) => audio.getChannelData(c).subarray(start, start + length));
  return PcmAudio.fromChannels(channels, audio.sampleRate);
}
