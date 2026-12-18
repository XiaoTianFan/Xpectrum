import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioSampleSink, BlobSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource,
  Input, Mp4OutputFormat, Output, QTFF,
} from 'mediabunny';
import { exportMovie } from '../export/movie';
import { exportName } from '../exportAudio';
import { PcmAudio } from './pcm';

// One 16x16 black H.264 frame, encoded from the ffmpeg color source.
// This exercises the real muxer and demuxer without requiring hardware codecs.
async function videoFixture() {
  const key = new Uint8Array(Buffer.from('AAAAAWdCwArZHsBEAAADAAQAAAMACDxImSAAAAABaMuDyyAAAAFliIQFf///D0UAAULfgA==', 'base64'));
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat(), target });
  const picture = new EncodedVideoPacketSource('avc');
  output.addVideoTrack(picture, { rotation: 90 });
  await output.start();
  await picture.add(new EncodedPacket(key, 'key', 0, 1), {
    decoderConfig: { codec: 'avc1.42c00a', codedWidth: 16, codedHeight: 16 },
  });
  picture.close();
  await output.finalize();
  return { file: new File([target.buffer], 'still.mp4'), offset: 0, audioStart: 0 };
}

const options = { scope: 'all', rate: 48000, channel: 'side', bitrate: 192, depth: 24 } as const;

test('full movie preserves the compressed picture and orientation and embeds one edited Side track', async () => {
  const video = await videoFixture();
  const rate = options.rate;
  const pcm = PcmAudio.fromChannels([new Float32Array(rate).fill(.5), new Float32Array(rate)], rate)
    .withPatches([{ start: rate / 2, samples: [new Float32Array(rate / 2).fill(.125), null] }]);
  const movie = await exportMovie(video, pcm, [], options, 'mov', new AbortController().signal, () => {});
  assert.equal(exportName(video.file.name, 'mov'), 'still.mov');
  const input = new Input({ source: new BlobSource(movie), formats: [QTFF] });
  try {
    const track = await input.getPrimaryVideoTrack();
    assert.equal(await track.getRotation(), 90);
    assert.equal(await track.computeDuration(), 1);
    assert.equal(await track.getCodec(), 'avc');
    assert.equal((await new EncodedPacketSink(track).getFirstPacket()).type, 'key');
    assert.equal((await input.getAudioTracks()).length, 1);
    const audio = await input.getPrimaryAudioTrack();
    assert.equal(await audio.getNumberOfChannels(), 1);
    assert.equal(await audio.getCodec(), 'pcm-s24');
    let frames = 0;
    for await (const sample of new AudioSampleSink(audio).samples()) {
      const values = new Float32Array(sample.numberOfFrames);
      sample.copyTo(values, { planeIndex: 0, format: 'f32-planar' });
      sample.close();
      for (const value of values) assert.ok(Math.abs(value - (frames++ < rate / 2 ? .25 : .0625)) < 1e-6);
    }
    assert.equal(frames, rate);
  } finally { input.dispose(); }
});

test('a cancelled movie or missing selection never falls through to a full export', async () => {
  const video = await videoFixture();
  const pcm = PcmAudio.fromChannels([new Float32Array(options.rate)], options.rate);
  const controller = new AbortController();
  await assert.rejects(exportMovie(video, pcm, [], { ...options, scope: 'time' }, 'mov', controller.signal, () => {}),
    /Draw a selection/);
  controller.abort();
  await assert.rejects(exportMovie(video, pcm, [], options, 'mov', controller.signal, () => {}), { name: 'AbortError' });
});
