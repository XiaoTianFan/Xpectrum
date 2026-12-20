import { shiftFormants } from '../processors/envelope';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PcmAudio, PAGE_SIZE } from './pcm';
import { colorize, defaultColoration, colorBands } from '../processors/coloration';
import { colorLayer, colorBlend } from '../processors/colorMix';
import type { Rendered } from '../processors/model';

const rate = 44100,
  noop = () => {};
const original = Float32Array.from(
  { length: 2 * PAGE_SIZE + 197 },
  (_, i) => Math.sin(0.027 * i) * 0.67 + Math.sin(0.32 * i) * 0.26,
);
const dry = [original, original.map((s, i) => -s * 0.61 + Math.cos(i * 0.061) * 0.21)];
const source = PcmAudio.fromChannels(dry, rate);

test('a wet Coloration layer supports exact page previews and complete mix renders without compounding', async () => {
  const effect = defaultColoration(rate);
  effect.saturation.multi = effect.overdrive.on = effect.formant.on = effect.exciter.on = true;
  effect.saturation.bands = colorBands(rate, effect.saturation);
  const run = (mix: number, output: number, save?: (p: Float32Array[]) => void) =>
    colorize(
      dry.map((x) => x.slice()),
      rate,
      { ...effect, mix, output },
      noop,
      undefined,
      undefined,
      save,
    );
  let wet: PcmAudio;
  const blended = run(65, 0, (planes) => {
    wet = PcmAudio.fromChannels(planes, rate);
  });
  const saved = wet.read(0);
  assert.deepEqual(blended, run(65, 0));
  const initial: Rendered = {
    kind: 'rendered',
    buffer: PcmAudio.fromChannels(blended, rate),
    effect,
    listen: true,
    peak: 0,
    color: colorLayer(source, effect, wet),
  };
  let current = initial;
  for (const [mix, output] of [
    [98, -5],
    [0, 0],
    [100, 0],
    [3, 6],
    [65, 0],
  ]) {
    const opt = { ...effect, mix, output };
    const blend = colorBlend(source, opt, current);
    assert.ok(blend);
    const expected = run(mix, output);
    const live = blend.preview();
    const result = await blend.render(new AbortController().signal, noop);
    if (mix === 100 && output === 0) assert.equal(result.buffer, wet);
    let peak = 0,
      overs = 0;
    expected.forEach((x, c) => {
      for (const s of x) {
        peak = Math.max(peak, Math.abs(s));
        if (Math.abs(s) > 1) overs++;
      }
      assert.deepEqual(live.read(c, PAGE_SIZE - 2, 441), x.slice(PAGE_SIZE - 2, PAGE_SIZE + 439));
      assert.deepEqual(live.read(c), x);
      assert.deepEqual(result.buffer.read(c), x);
    });
    assert.equal(result.peak, peak);
    assert.equal(result.overs, overs);
    current = { ...initial, ...result, effect: opt, color: blend.layer };
  }
  assert.deepEqual(wet.read(0), saved);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(colorBlend(source, effect, initial).render(cancel.signal, noop), { name: 'AbortError' });
});

test('a different source, processing stage or unavailable large layer cannot reuse stale Coloration', () => {
  const effect = defaultColoration(rate);
  const current: Rendered = {
    kind: 'rendered',
    buffer: source,
    listen: true,
    effect,
    peak: 0,
    color: colorLayer(source, effect, source),
  };
  assert.ok(colorBlend(source, structuredClone(effect), current));
  for (const stage of ['saturation', 'exciter', 'formant', 'overdrive'] as const) {
    const changed = structuredClone(effect);
    changed[stage].on = !changed[stage].on;
    assert.equal(colorBlend(source, changed, current), undefined);
  }
  assert.equal(colorBlend(PcmAudio.fromChannels(dry, rate), effect, current), undefined);
  const large = PcmAudio.stream(rate, 2, 4500000, 4096, () => {
    throw Error('no read expected');
  });
  const layer = colorLayer(large, effect, large);
  assert.equal(layer.wet, undefined);
  assert.equal(layer.weak.deref(), large);
  assert.equal(colorBlend(large, effect, { ...current, color: { ...layer, weak: undefined } }), undefined);
});

test('full wet with trim returns a reusable untrimmed layer and safely runs Formant in place', () => {
  const effect = defaultColoration(rate);
  effect.output = -2;
  effect.mix = 100;
  effect.formant.on = true;
  effect.formant.shift = -6;
  const fresh = () => dry.map((x) => x.slice());
  const stages = colorize(
    fresh(),
    rate,
    { ...effect, mix: 100, output: 0, formant: { ...effect.formant, on: false } },
    noop,
  );
  const expected = shiftFormants(stages, rate, effect.formant.shift, effect.formant.smoothing, noop);
  let wet: Float32Array[];
  const result = colorize(fresh(), rate, effect, noop, undefined, undefined, (x) => {
    wet = x;
  });
  assert.notEqual(wet, result);
  assert.deepEqual(wet, expected);
  assert.deepEqual(
    result,
    expected.map((x) => x.map((s) => s * 10 ** (-2 / 20))),
  );
});
