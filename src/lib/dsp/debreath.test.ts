import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wasmKernel, javascriptKernel } from './kernel';
import { breathScores } from '../processors/breathDetector';
import { breathRegions, debreath } from '../processors/debreath';
import { toolsFor } from '../processors/model';
import { Measurements } from '../processors/measurements';
import { trackChanges, installChanges } from '../processors/changes';
import { PcmAudio } from './pcm';
const code = new WebAssembly.Module(readFileSync(new URL('./kernel.wasm', import.meta.url)));
const kernel = wasmKernel(new WebAssembly.Instance(code));
const options = toolsFor(48000).debreath;
function example(rate: number, kind = 'inhale', at = 1) {
  let seed = 649;
  let slow = 0,
    fast = 0,
    previous = 0;
  return Float32Array.from({ length: Math.round(rate * (at + 1)) }, (_, i) => {
    const t = i / rate,
      dist = Math.abs(t - at);
    const v = (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5;
    slow += (1 - Math.exp((-2 * Math.PI * 540) / rate)) * (v - slow);
    fast += (1 - Math.exp((-2 * Math.PI * 2750) / rate)) * (v - fast);
    const s = kind === 'inhale' ? fast - slow : kind === 'hiss' ? v - previous : 0;
    previous = v;
    const a = 2 * Math.PI * t * 190;
    const voice =
      0.17 * (Math.sin(a) + 0.4 * Math.sin(2 * a) + 0.22 * Math.sin(3 * a)) * (0.8 + 0.2 * Math.sin(23 * t));
    const volume = Math.max(0, Math.min(1, (dist - 0.36) * 30));
    return voice * volume + 0.058 * s * (dist < 0.18 ? Math.cos((dist * Math.PI) / 0.36) : 0);
  });
}

test('De-breath keeps pitch, quiet gaps and bright fricatives intact across sample rates', () => {
  for (const rate of [8000, 16000, 24000, 44100, 48000, 96000, 192000]) {
    for (const kind of ['inhale', 'hiss', 'gap']) {
      const dry = example(rate, kind);
      const x = dry.slice();
      const { breaths } = debreath([x], rate, options, undefined, kernel);
      if (kind !== 'inhale') {
        assert.deepEqual(x, dry, `${kind} at ${rate}`);
        assert.deepEqual(breaths, []);
        continue;
      }
      const g = Math.pow(10, -options.reduction / 20);
      assert.equal(x[rate], Math.fround(dry[rate] * g));
      assert.equal(breaths.length, 1);
      const { start, end, fade } = breaths[0];
      assert.ok(start + fade < rate && end - fade > rate);
      assert.deepEqual(x.subarray(0, start + 1), dry.subarray(0, start + 1));
      assert.deepEqual(x.subarray(end - 1), dry.subarray(end - 1));
      for (const p of [Math.round(fade / 3), Math.round(fade * 2 / 3)]) {
        const u = p / fade;
        const scale = 1 - (1 - g) * u * u * (3 - 2 * u);
        assert.equal(x[start + p], Math.fround(dry[start + p] * scale));
        assert.equal(x[end - 1 - p], Math.fround(dry[end - 1 - p] * scale));
      }
      for (let i = 0; i < x.length; i++) {
        if (Math.abs(i - rate) > 0.23 * rate) assert.equal(x[i], dry[i]);
        assert.ok(Math.abs(x[i]) <= Math.abs(dry[i]));
      }
    }
  }
});

test('gate fades are linked, cached scores are reusable and sparse updates match a full pass', () => {
  const rate = 44100;
  const dry = example(rate);
  const source = PcmAudio.fromChannels([dry, dry.map((v) => -v)], rate);
  const cache = new Measurements().forSource(4, 'debreath');
  const read = () => [source.read(0), source.read(1)];
  const render = read();
  const tracking = trackChanges(dry.length);
  const opt = { ...options, mode: 'gate' as const, fade: 24 };
  const first = debreath(render, rate, opt, undefined, kernel, tracking.mark, cache);
  const { planes, spans } = tracking.pack(render);
  assert.equal(spans.length, 1);
  const output = installChanges(source, spans, planes);
  assert.equal(output.planes[0][0], source.planes[0][0]);
  assert.deepEqual(output.read(0), render[0]);
  assert.deepEqual(output.read(1), render[1]);
  assert.ok(first.note.includes('1 breath'));
  for (let i = 0; i < dry.length; i++) {
    assert.equal(render[0][i] + render[1][i], 0);
    if (Math.abs(i - rate) < rate * 0.08) assert.equal(render[0][i], 0);
  }
  const a = read(),
    b = read();
  const changes = { ...options, reduction: 21, fade: 45, sensitivity: 60 };
  const cached = debreath(a, rate, changes, (n) => assert.equal(n, 1), kernel, undefined, cache);
  const fresh = debreath(b, rate, changes, undefined, kernel);
  assert.deepEqual(cached, fresh);
  assert.deepEqual(a, b);
});

test('SIMD and portable scores agree on an inhale crossing the 2048-frame tile boundary', () => {
  const rate = 16000;
  const x = example(rate, 'inhale', 16.384);
  const fast = breathScores({ planes: [x], kernel }, rate);
  const slow = breathScores({ planes: [x], kernel: { ...kernel, breathLayer: undefined } }, rate);
  const fallback = breathScores({ planes: [x], kernel: javascriptKernel() }, rate);
  assert.deepEqual(breathRegions(fast, 50), breathRegions(fallback, 50));
  for (let i = 0; i < fast.scores.length; i++) assert.ok(Math.abs(fast.scores[i] - slow.scores[i]) < 0.0005);
  const spans = breathRegions(fast, 50);
  assert.equal(spans.length, 1);
  assert.ok(spans[0].start < 2040 && spans[0].end > 2056);
});

test('sensitivity admits quieter candidates while protecting decaying percussion, silence and isolated spikes', () => {
  const level = new Float32Array(250).fill(-44);
  const scores = new Float32Array(250).fill(-7);
  scores.fill(5.8, 12, 51);
  scores.fill(2.2, 68, 102);
  scores.fill(5.8, 119, 167);
  for (let i = 119; i < 167; i++) level[i] = -15 - (i - 119) * 1.36;
  scores.fill(6, 185, 220);
  level.fill(-130, 185, 220);
  scores[241] = 30;
  assert.equal(breathRegions({ level, scores }, 25).length, 1);
  assert.equal(breathRegions({ level, scores }, 70).length, 2);
});
