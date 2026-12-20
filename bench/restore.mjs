// Inject repeatable damage into a known signal. Report error reduction and
// check how much the same settings change the undamaged recording.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { wasmKernel } from '../src/lib/dsp/kernel.ts';
import { toolsFor } from '../src/lib/processors/model.ts';
import { declip, deess } from '../src/lib/processors/dynamics.ts';
import { dewind } from '../src/lib/processors/dewind.ts';
import { deplosive } from '../src/lib/processors/deplosive.ts';
import { dereverb } from '../src/lib/processors/envelope.ts';
import { denoise, dehum, declick } from '../src/lib/processors/restore.ts';
import { repair } from '../src/lib/processors/repair.ts';

const rate = 48000;
const options = toolsFor(rate);
const progress = () => {};
const fft = wasmKernel(
  (await WebAssembly.instantiate(readFileSync(new URL('../src/lib/dsp/kernel.wasm', import.meta.url)))).instance,
);

function source(file) {
  if (!file) {
    return Float32Array.from({ length: 8 * rate }, (_, i) => {
      const t = i / rate,
        beat = t % 0.4,
        phase = 2 * Math.PI * 185 * t + 2 * Math.sin(18 * t);
      return (
        Math.sin((Math.PI * beat) / 0.4) ** 2 * (Math.sin(phase) + 0.28 * Math.cos(4 * phase)) +
        1.4 * Math.sin(580 * t) * Math.exp(-40 * beat)
      );
    });
  }
  // Decode locally. Use no codec, alignment or gain compensation in the score.
  const pcm = execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-nostdin',
      '-protocol_whitelist',
      'file,pipe',
      '-i',
      resolve(file),
      '-map',
      '0:a:0',
      '-t',
      '8',
      '-ar',
      String(rate),
      '-ac',
      '1',
      '-f',
      'f32le',
      '-',
    ],
    { maxBuffer: rate * 8 * 4 + 4096 },
  );
  return new Float32Array(Uint8Array.from(pcm).buffer);
}

function energy(a, b) {
  if (b && a.length !== b.length) throw Error('Unexpected output length');
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - (b ? b[i] : 0)) ** 2;
  if (!Number.isFinite(sum)) throw Error('Non-finite audio');
  return sum;
}

function unit(x, rms) {
  const scale = rms * Math.sqrt(x.length / energy(x));
  return x.map((v) => v * scale);
}

function score(x, y, before) {
  const after = energy(x, y);
  // Cap for exact cancellations. A silent gap can contain zero error.
  return before ? Math.min(120, 10 * Math.log10(before / after)) : null;
}

function evaluate(raw) {
  const n = raw.length;
  if (n < rate || !energy(raw))
    throw Error('Choose a recording with signal in the first 8 seconds, at least 1 second long.');
  const ref = unit(raw, 0.08);
  const synth = (f) => Float32Array.from({ length: n }, (_, i) => f(i / rate, i));
  const add = (a) => ref.map((v, i) => v + a[i]);
  let seed = 1223;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 31 - 1;
  const hiss = unit(synth(random), 0.01);
  function lowpass(cutoff) {
    const x = synth(random);
    const k = 1 - Math.exp((-2 * Math.PI * cutoff) / rate);
    for (let j = 0; j < 4; j++) {
      let value = 0;
      for (let i = 0; i < n; i++) x[i] = value += k * (x[i] - value);
    }
    return unit(x, 1);
  }
  const gust = lowpass(150),
    pops = lowpass(205);
  const wind = synth((t, i) => 0.11 * (0.1 + Math.sin(4.7 * t) ** 6) * gust[i]);
  const hum = synth((t) => {
    const phase = 2 * Math.PI * 50 * t + 1.5 * Math.sin(t * 1.2);
    return 0.03 * Math.sin(phase) + 0.014 * Math.sin(2 * phase) + 0.007 * Math.cos(3 * phase);
  });
  const plosive = new Float32Array(n),
    hissBurst = new Float32Array(n);
  // A narrow band of high-frequency energy built from independent noise
  // quadratures. Distinct events and envelopes for plosives and sibilance.
  const re = lowpass(2200),
    im = lowpass(2200);
  const impulses = ref.slice();
  for (let i = Math.round(0.27 * rate); i < n - rate * 0.1; i += Math.round((0.84 + 0.18 * random()) * rate)) {
    const width = 0.03 + 0.012 * random();
    for (let j = i - rate * 0.1; j < i + rate * 0.1; j++) {
      const t = (j - i) / rate,
        a = 2 * Math.PI * 6500 * t;
      plosive[j] = 0.21 * pops[j] * Math.exp(-((t / width) ** 2));
      hissBurst[j] = 0.11 * (re[j] * Math.sin(a) + im[j] * Math.cos(a)) * Math.exp(-((t / 0.052) ** 4));
    }
    // Single-sample ticks, steps, irregular bursts and damped oscillations.
    impulses[i] += 0.59 + random() * 0.17;
    for (let j = 0; j < 9; j++) impulses[i + 311 + j] -= 0.32;
    for (let j = 0; j < 13; j++) impulses[i + 622 + j] += 0.41 * random();
    for (let j = 0; j < 33; j++) impulses[i + 933 + j] += 0.55 * Math.cos(j * 1.85) * Math.exp(-j / 9);
  }
  const echo = ref.map((v, i) => v + 0.38 * (ref[i - 3611] ?? 0));
  const top = ref.map(Math.abs).sort()[Math.floor(n * 0.98)];
  const hole = ref.slice();
  const selections = [];
  for (let i = rate / 3; i < n - rate * 0.1; i += rate * 0.5) {
    const width = [2, 8, 25][selections.length % 3] * (rate / 1000);
    selections.push({ type: 'time', startX: i / n, endX: (i + width) / n, startY: 0, endY: 1 });
    hole.fill(0, i, i + width);
  }
  const cases = {};
  function test(name, damaged, process, clean = ref) {
    const result = process(damaged.slice());
    if (!(result instanceof Float32Array)) throw Error('Missing output for ' + name);
    cases[name] = [
      score(clean, result, energy(clean, damaged)),
      name === 'Spectral Repair' ? null : score(clean, process(clean.slice()), energy(clean)),
    ];
  }
  test('De-noise', add(hiss), (x) => denoise(x, options.denoise, progress, 0, rate, [], fft));
  test('De-hum', add(hum), (x) => dehum([x], rate, options.dehum, progress).planes[0]);
  test('De-click', impulses, (x) => declick(x, rate, options.declick).samples);
  if (top > 0) {
    const scaled = ref.map((v) => v / top);
    test(
      'De-clip',
      scaled.map((v) => Math.min(1, Math.max(-1, v))),
      (x) => {
        declip([x], rate, options.declip, progress, undefined, fft);
        return x;
      },
      scaled,
    );
  }
  test('De-ess', add(hissBurst), (x) => {
    deess([x], rate, options.deess);
    return x;
  });
  test('De-plosive', add(plosive), (x) => {
    deplosive([x], rate, options.deplosive, progress);
    return x;
  });
  test('De-wind', add(wind), (x) => {
    dewind([x], rate, options.dewind, progress);
    return x;
  });
  test('De-reverb', echo, (x) => dereverb([x], rate, options.dereverb, progress, fft).planes[0]);
  // Run each edit separately so early revisions can also run without a DOM.
  test('Spectral Repair', hole, (x) =>
    selections.reduce(
      (y, s) => repair(y, rate, options.repair, { selections: [s], inverted: false }, progress, fft),
      x,
    ),
  );
  return cases;
}

const files = process.argv.slice(2);
const results = [];
const display = (v) => (v === null ? '—' : v.toFixed(2));
function print(name, values) {
  console.log(name, '· error reduction / clean signal-to-change ratio (dB)');
  for (const [tool, pair] of Object.entries(values))
    console.log(tool.padEnd(16), ...pair.map((x) => display(x).padStart(8)));
}
for (const file of files.length ? files : [undefined]) {
  const v = evaluate(source(file));
  print(file ? basename(file) : 'Synthetic', v);
  results.push(v);
}
if (results.length > 1) {
  const mean = {};
  for (const tool of new Set(results.flatMap(Object.keys))) {
    mean[tool] = [0, 1].map((c) => {
      const v = results.map((r) => r[tool]?.[c]).filter(Number.isFinite);
      return v.length ? v.reduce((a, b) => a + b) / v.length : null;
    });
  }
  print('Mean', mean);
}
