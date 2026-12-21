import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { convertDelivery } from '../listening/convert';
import {
  bitrates,
  rates,
  codecSettings,
  defaultStreaming,
  lossy,
  sameEncoding,
  type Encoding,
  type Lossy,
} from '../listening/stream';
import { codecSpectrum } from '../listening/spectrum';
import { applyPlayback, limitPlayback, playbackGain } from '../listening/streamLevels';
import { platforms, streamPreset } from '../listening/services';
import { measure } from '../processors/target';
import { scalarDetector } from '../processors/trueCeiling';
import { levelGuide, withLevel } from '../analysis/levelOverlay';
import { PAGE_SIZE } from './pcm';

const kernels = new Map<string, WebAssembly.Module>();
function kernel(name: Lossy | 'delivery') {
  if (!kernels.has(name))
    kernels.set(
      name,
      new WebAssembly.Module(
        readFileSync(
          new URL(name === 'delivery' ? './delivery.wasm' : '../listening/' + name + '.wasm', import.meta.url),
        ),
      ),
    );
  return kernels.get(name);
}
function simulate(x: Float32Array[], src: number, v: Partial<Encoding>) {
  const settings = { ...defaultStreaming, ...v };
  const output = x.map((p) => new Float32Array(p.length));
  const spectrum = codecSpectrum(x, src);
  let written = 0;
  const result = convertDelivery(
    x,
    src,
    settings,
    lossy(settings.codec) ? kernel(settings.codec) : undefined,
    kernel('delivery'),
    (planes, from) => {
      assert.equal(from, written);
      assert.equal(planes.length, x.length);
      planes.forEach((p, c) => {
        assert.equal(p.length, Math.min(x[c].length - from, PAGE_SIZE));
        assert.ok(p.every(Number.isFinite));
        output[c].set(p, from);
      });
      spectrum.push(planes, from);
      written += planes[0].length;
    },
  );
  assert.equal(written, x[0].length);
  return { ...result, output, bands: spectrum.finish() };
}
const tone = (hz: number, sr = 48000, n = sr) =>
  Float32Array.from({ length: n }, (_, i) => 0.25 * Math.sin((2 * Math.PI * i * hz) / sr));
function energy(x: Float32Array, reference?: Float32Array) {
  let ee = 0;
  for (let i = 0; i < x.length; i++) ee += (x[i] - (reference?.[i] ?? 0)) ** 2;
  return ee;
}

test('all listening scenarios have selectable codec parameters, valid resets and real stereo round trips', () => {
  const xs = [tone(701, 48000, 7241), tone(1117, 48000, 7241)];
  const original = xs.map((x) => x.slice());
  assert.deepEqual(streamPreset('Spotify'), defaultStreaming);
  assert.equal(platforms.length, new Set(platforms.map((p) => p.name)).size);
  for (const p of platforms) {
    assert.equal(p.tiers.length, new Set(p.tiers.map((t) => t.label)).size);
    for (const [i, tier] of p.tiers.entries()) {
      const v = streamPreset(p.name, i);
      assert.ok(rates(v.codec).includes(v.rate));
      if (lossy(v.codec)) assert.ok(bitrates(v.codec).includes(v.bitrate));
      else assert.ok([16, 24].includes(v.depth) || (v.codec === 'pcm' && v.depth === 32));
      assert.deepEqual({ ...v, ...codecSettings(v, v.codec) }, v);
      const r = simulate(xs, 48000, v);
      if (lossy(v.codec)) assert.ok(r.kbps > 0);
      for (const [c, y] of r.output.entries()) {
        const relative = energy(y, xs[c]) / energy(xs[c]);
        assert.ok(
          relative < (lossy(v.codec) ? 0.3 : 1e-3),
          p.name + ' ' + tier.label + ' channel ' + c + ' ' + relative,
        );
      }
    }
  }
  assert.deepEqual(xs, original);
});

test('codec delay is removed at the first packet, throughout the recording and at flush', () => {
  for (const codec of ['aac', 'mp3', 'opus', 'vorbis'] as const) {
    const x = new Float32Array(67027);
    const indices = [24, 16383, 32768, 49149, 67011];
    indices.forEach((i) => (x[i] = 0.8));
    const {
      output: [y],
      kbps,
    } = simulate([x], 48000, { codec, rate: 48000, bitrate: 256 });
    assert.ok(kbps > 0);
    for (const index of indices) {
      let at = index - 12;
      for (let i = at + 1; i <= index + 12; i++) if (Math.abs(y[i]) > Math.abs(y[at])) at = i;
      assert.equal(at, index, codec + ' sample ' + index + ' was ' + at);
      assert.ok(y[at] > 0.08, codec + ' ' + index + ' ' + y[at]);
    }
  }
});
test('odd tails, tiny files, mono high tiers, and low-rate Opus flush without missing a page', () => {
  for (const codec of ['aac', 'mp3', 'opus', 'vorbis'] as const) {
    for (const rate of [rates(codec)[0], rates(codec).at(-1)]) {
      for (const length of [1, 11, 1025, 16385]) {
        const x = tone(405, 44100, length);
        const result = simulate([x], 44100, { codec, rate, bitrate: 320 });
        assert.equal(result.output[0].length, length);
        if (length > 1000) assert.ok(energy(result.output[0]) > energy(x) * 0.5);
      }
    }
  }
});
test('lossless integer rounding, saturation, 32-bit float identity and pre-gain null measurement', () => {
  const x = Float32Array.of(-2, -1, -0.3, -0.125, 0, 1 / 65536, 0.8, 1, 1.2);
  for (const codec of ['flac', 'alac', 'pcm'] as const) {
    for (const depth of [16, 24] as const) {
      const r = simulate([x], 44100, { codec, depth, rate: 0 });
      const scale = 2 ** (depth - 1);
      assert.equal(r.clipped, 3);
      assert.deepEqual(
        r.output[0],
        x.map((z) => Math.min(scale - 1, Math.max(-scale, Math.round(z * scale))) / scale),
      );
    }
  }
  const audio = tone(500);
  const clean = simulate([audio], 48000, { codec: 'pcm', depth: 32, rate: 0 });
  assert.deepEqual(clean.output[0], audio);
  assert.ok(clean.bands.difference.every((db) => db < -126));
  assert.ok(Math.abs(10 * Math.log10(clean.bands.source.reduce((sum, db) => sum + 10 ** (db / 10), 0)) + 15.05) < 0.03);
  assert.ok(clean.bands.decoded.every((v, i) => Math.abs(v - clean.bands.source[i]) < 1e-5));
  const noisy = simulate([audio], 48000, { codec: 'mp3', bitrate: 64, rate: 48000 });
  assert.ok(Math.max(...noisy.bands.difference) > -100);
});
test('two-pass resampler rejects out-of-band content and avoids seams and timing drift', () => {
  for (const [src, dst] of [
    [48000, 44100],
    [96000, 48000],
    [44100, 32000],
    [96000, 192000],
    [47891, 44100],
  ]) {
    const x = tone(Math.min(20001, 0.425 * Math.min(src, dst)), src, src * 2 + 1);
    const y = tone(dst < src ? 0.5 * dst + 0.3 * (src - dst) : 501, src, x.length);
    const {
      output: [a, b],
    } = simulate([x, y], src, { rate: dst, codec: 'pcm', depth: 32 });
    const middle = (z: Float32Array) => z.subarray(1000, z.length - 1000);
    const rel = energy(middle(a), middle(x)) / energy(middle(x));
    assert.ok(rel < 1e-9, 'passband ' + src + ' to ' + dst + ' ' + rel);
    if (src > dst) assert.ok(energy(middle(b)) / energy(middle(y)) < 1e-9, 'stopband ' + src + ' to ' + dst);
  }
});
test('headroom-limited boosts, down only, off, and metadata readings are independent of the encoded PCM cache', () => {
  const v = defaultStreaming,
    a = { peak: -5, lufs: -20 },
    b = { peak: 0.4, lufs: -9 };
  assert.equal(playbackGain(a, v), 4);
  assert.equal(playbackGain(b, v), -5);
  assert.equal(playbackGain({ ...a, peak: 0 }, v), 0);
  assert.equal(playbackGain({ ...a, lufs: -Infinity }, v), 0);
  assert.equal(playbackGain(a, { ...v, policy: 'down' }), 0);
  assert.equal(playbackGain(b, { ...v, policy: 'off' }), 0);
  assert.equal(playbackGain(a, streamPreset('Spotify', 4)), 9);
  assert.equal(levelGuide(v).unit, 'dBTP');
  assert.equal(levelGuide({ ...v, policy: 'limit' }).unit, 'dBFS');
  assert.equal(levelGuide({ ...v, policy: 'off' }), null);
  assert.deepEqual(withLevel(v, -4.5), { ...v, ceiling: -4.5 });
  assert.ok(sameEncoding(v, streamPreset('Spotify', 4)));
  assert.ok(!sameEncoding(v, streamPreset('Spotify', 1)));
  assert.ok(!sameEncoding(v, streamPreset('QQ Music', 1)));
  assert.ok(sameEncoding(streamPreset('Apple Music', 2), streamPreset('QQ Music', 2)));
  assert.ok(!sameEncoding(streamPreset('Apple Music', 2), streamPreset('Apple Music', 3)));
  const detector = scalarDetector();
  const planes = [tone(900), tone(604)];
  const input = measure(planes, 48000, detector);
  const { gain, after } = applyPlayback(planes, 48000, v, input, detector, () => {});
  assert.ok(Math.abs(input.lufs + gain - after.lufs) < 0.002);
  assert.ok(Math.abs(after.lufs + 14) < 0.002);
});
test('sample limiter looks ahead, links stereo and observes boundary peaks', () => {
  const left = new Float32Array(48000).fill(0.1);
  left[0] = left[left.length - 1] = left[16000] = 0.9;
  const right = left.map((y) => -0.5 * y);
  const reduced = limitPlayback([left, right], 48000, -3, 2);
  assert.ok(reduced > 8 && reduced < 8.2);
  assert.ok(left.every((v) => v < 0.707946));
  assert.ok(left[15900] < left[15700]);
  assert.ok(left[16100] < left[19000]);
  assert.deepEqual(
    right,
    left.map((v) => -0.5 * v),
  );
});
