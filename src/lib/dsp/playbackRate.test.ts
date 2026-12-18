import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from './pcm';
import { PlaybackLoop, type PlaybackSource } from './playbackLoop';
import { RateWindow, sourceSample, speeds, type Speed } from './playbackRate';

function tone(hz: number, rate = 48000) {
  const samples = Float32Array.from({ length: rate + 13 }, (_, i) => .75 * Math.sin(2 * Math.PI * i * hz / rate));
  return PcmAudio.fromChannels([samples, samples.map(x => -x)], rate);
}

function render(audio: PlaybackSource, speed: Speed, keepPitch: boolean, start = 0) {
  const output = new RateWindow(audio, start, speed, keepPitch);
  const count = Math.min(2 * audio.sampleRate, output.length);
  const result = new Float32Array(count);
  let pos = 0;
  let previous: Float32Array[];
  while (pos < count) {
    const chunk = output.next(previous);
    assert.equal(chunk.start, pos);
    previous = chunk.channels;
    result.set(previous[0].subarray(0, count - pos), pos);
    if (previous[1]) assert.ok(previous[0].every((sample, i) => sample === -previous[1][i]));
    pos += previous[0].length;
  }
  if (Number.isFinite(output.length)) {
    assert.equal(pos, Math.ceil((audio.length - start) / speed));
    assert.equal(sourceSample(pos, start, speed, audio.length), audio.length);
    assert.equal(output.next(previous), undefined);
  }
  return result;
}

test('all speed presets retain pitch by default, preserve stereo phase and end at the exact source length', () => {
  for (const sampleRate of [44100, 48000]) {
    const pcm = tone(440, sampleRate);
    for (const speed of speeds) {
      if (speed === 1) continue; // Direct worklet path
      for (const keep of [true, false]) {
        const result = render(pcm, speed, keep, 123);
        const interior = result.subarray(2048, -2048);
        const rising = interior.reduce((n, x, i) => n + Number(x >= 0 && interior[i - 1] < 0), 0);
        const hz = rising * sampleRate / interior.length;
        assert.ok(Math.abs(hz - 440 * (keep ? 1 : speed)) < 3);
        const power = interior.reduce((sum, x) => sum + x * x, 0) / interior.length;
        assert.ok(Math.abs(power - .75 ** 2 / 2) < .002);
      }
    }
  }
});

test('pitch-changing playback filters content above the new Nyquist limit before downsampling', () => {
  for (const speed of [1.25, 1.5, 2] as const) {
    const result = render(tone(21000), speed, false).subarray(2048, -2048);
    assert.ok(result.every(x => Math.abs(x) < 1e-4));
  }
});

test('speed rendering never reads audio in the gaps between selected ranges', () => {
  const pcm = PcmAudio.fromChannels([Float32Array.from({ length: 32000 }, (_, i) =>
    (i >= 4000 && i < 8000) || (i >= 16000 && i < 24000) ? 0 : .8)], 32000);
  const loop = new PlaybackLoop(pcm, [.125, .5].map((startX, i) => ({
    type: 'time', startX, endX: i ? .75 : .25, id: String(i), startY: 0, endY: 1,
  })));
  for (const keep of [true, false]) {
    const result = render(loop, 1.5, keep, 2110);
    assert.ok(result.every(x => x === 0));
  }
});

test('lookahead is bounded and deals with the smallest selections', () => {
  const pcm = PcmAudio.fromChannels([new Float32Array([.25])], 8000);
  const loop = new PlaybackLoop(pcm, []);
  const window = new RateWindow(loop, 0, .5, true);
  let block: ReturnType<typeof window.next>;
  for (let i = 0; i < 8; i++) {
    block = window.next();
    assert.ok(block.channels[0].every(x => x === .25));
  }
  assert.equal(window.next(), undefined);
  assert.ok(window.next(block.channels));
});

test('a running rate window keeps its frame phase when another take replaces it', () => {
  const pcm = tone(440);
  const at = 6097;
  for (const speed of speeds) {
    if (speed === 1) continue;
    const reference = render(pcm, speed, false, 321);
    const resampled = new RateWindow(pcm, 321, speed, false, at).next();
    assert.equal(resampled.start, at);
    assert.deepEqual(resampled.channels[0], reference.slice(at, at + resampled.channels[0].length));
    const steady = new RateWindow(pcm, 321, speed, true, at).next();
    assert.equal(steady.start, at);
    assert.deepEqual(steady.channels[0].slice(0, 960), pcm.read(0, sourceSample(at, 321, speed, pcm.length), 960));
  }
});
