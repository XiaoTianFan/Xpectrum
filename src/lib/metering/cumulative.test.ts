import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Analyzer, type Readings } from './analyzer';
import { defaults } from './settings';
import { MeterEngine } from './engine';
import type { MeterId } from './catalog';

const rate = 48000;
const close = (actual: number, expected: number, tolerance = 1e-5) =>
  assert.ok(Math.abs(actual - expected) < tolerance, actual + ' vs ' + expected);
const block = (length: number, value: number) => new Float32Array(length).fill(value);

test('session RMS, VU, balance and correlation integrate unequal blocks before converting to dB or ratios', () => {
  const analyzer = new Analyzer(rate);
  const ids: MeterId[] = ['levels', 'vu', 'balance', 'correlation', 'image'];
  analyzer.process([block(100, .5), block(100, -.5)], ids);
  const f = analyzer.process([block(300, .5), block(300, 0)], ids);
  close(f.meanCorrelation, -.5);
  close(f.meanBalance, -.6);
  close(f.right.meanRms, 20 * Math.log10(.25));
  close(f.right.meanVu, 18 + 20 * Math.log10(.125 * Math.PI / 2));
  assert.equal(f.meanRays.filter(v => v > 0).length, 2);
  analyzer.resetMeter('levels');
  analyzer.resetMeter('image');
  const next = analyzer.process([block(400, .25), block(400, .25)], ids);
  close(next.left.meanRms, 20 * Math.log10(.25));
  close(next.left.meanVu, 18 + 20 * Math.log10(.375 * Math.PI / 2));
  assert.equal(next.meanRays.filter(v => v > 0).length, 1);
  close(next.meanCorrelation, 0);
});

test('spectrum mean power, average side energy and band correlation are independent of peak hold and decay', () => {
  const s = structuredClone(defaults);
  s.correlation.mode = 'bands';
  s.spectrum.hold = 'off';
  const a = new Analyzer(rate, s);
  const ids: MeterId[] = ['spectrum','spread','correlation'];
  const strong = Float32Array.from({ length: 8192 }, (_, i) => Math.sin(2 * Math.PI * 750 * i / rate));
  const first = a.process([strong, strong], ids);
  const k = first.spectrum.indexOf(Math.max(...first.spectrum));
  const band = first.bandCorrelation.findIndex(Number.isFinite);
  const weak = strong.map(v => v / 2);
  const second = a.process([weak, weak.map(v => -v)], ids);
  close(second.spectrum[k], 10 * Math.log10(.25), .01);
  close(second.meanSpectrum[k], 10 * Math.log10(.625), .01);
  assert.equal(second.hold, undefined);
  close(Math.max(...second.meanSpread), .2);
  close(second.meanBands[band], .6);
  s.spectrum.hold = 'max';
  a.process([strong, strong], ids);
  const next = a.process([weak, weak], ids);
  close(next.hold[k], 0, .01);
  close(next.meanSpectrum[k], 10 * Math.log10(.625), .01);
  a.resetMeter('spectrum');
  const reset = a.process([weak, weak], ids);
  close(reset.meanSpectrum[k], reset.spectrum[k]);
  assert.ok(reset.meanBands[band] < 1);
});

test('a freeze snapshots reused typed arrays while analysis and audio buffer returns continue', () => {
  const engine = new MeterEngine();
  engine.configure(['levels', 'waveform']);
  const values: Readings[] = [];
  let releases = 0;
  const feed = (value: number) => engine.accept([block(1920, value)], rate, () => releases++);
  engine.observe(frame => values.push(frame), 'waveform');
  feed(.25);
  engine.setFrozen(true);
  const frozen = structuredClone(values.at(-1));
  feed(.8);
  feed(.7);
  assert.deepEqual(values.at(-1), frozen);
  engine.observe(frame => assert.deepEqual(frame, frozen), 'waveform')();
  assert.equal(releases, 3);
  engine.setFrozen(false);
  close(values.at(-1).seconds, .12);
  assert.ok(Math.max(...values.at(-1).wave.values) > .7);
  engine.setFrozen(true);
  engine.resetMeter('waveform');
  feed(.5);
  assert.equal(values.at(-1), null);
  engine.setFrozen(false);
  close(Math.max(...values.at(-1).wave.values), .5);
  engine.dispose();
});
