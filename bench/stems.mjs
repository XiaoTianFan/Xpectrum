// Check all three shipped separators with the actual browser WASM engines.
// Optionally score an 8.5 s excerpt from a local MUSDB18 .stem.mp4 file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { detail } from '../src/lib/stems/detail.ts';
import { prepareLite } from '../src/lib/stems/recurrent.ts';
import { prepareGroup } from '../src/lib/stems/unmix.ts';
import { stemOutput, transferablePieces } from '../src/lib/stems/output.ts';
import { converters, segments, MODEL_RATE as rate } from '../src/lib/stems/segments.ts';
import { inferFast } from '../src/lib/stems/network.ts';
import { mixReader, parts } from '../src/lib/stems/mix.ts';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';

const [file, offset = '0'] = process.argv.slice(2);

function fixture() {
  let seed = 1;
  const samples = Float32Array.from({ length: 2 * rate }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const t = i / rate;
    const attack = (t * 4) % 1;
    return (
      0.25 * Math.sin(2 * Math.PI * 92 * t) +
      0.17 * Math.sin(2 * Math.PI * 351 * t + Math.sin(17 * t)) +
      (seed / 2 ** 32 - 0.5) * Math.exp(-14 * attack)
    );
  });
  return [samples, samples.map((x, i) => 0.8 * x + 0.07 * Math.sin(i * 0.081))];
}

function decode(track) {
  const bytes = execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-ss',
      offset,
      '-t',
      '8.5',
      '-i',
      file,
      '-map',
      '0:a:' + track,
      '-ar',
      String(rate),
      '-ac',
      '2',
      '-f',
      'f32le',
      '-',
    ],
    { maxBuffer: 8 * 1024 ** 2 },
  );
  const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  return [0, 1].map((c) => Float32Array.from({ length: data.length / 2 }, (_, j) => data[2 * j + c]));
}

const wasm = readFileSync(new URL('../src/lib/dsp/separator.wasm', import.meta.url));
function weights(name) {
  return readFileSync(new URL('../src/lib/stems/weights/' + name + '.bin', import.meta.url));
}

// Keep the default mobile payload below one hundredth of the original
// first-use transfer (commit 5aca7b3), including compatibility mode.
for (const engine of ['separator', 'separator-scalar']) {
  const bytes = readFileSync(new URL('../src/lib/dsp/' + engine + '.wasm', import.meta.url));
  const total = weights('lite').length + gzipSync(bytes, { level: 9 }).length;
  assert.ok(total * 100 <= 26628436, 'Lite model and engine exceed the mobile download budget');
  console.log('Lite with ' + engine, total, 'bytes');
}

async function prepare(model) {
  if (model === 'lite') return { run: await prepareLite(wasm, gunzipSync(weights('lite')), rate, true) };
  if (model === 'umx') {
    const files = parts.map((name) => new Uint8Array(weights(name.toLowerCase() + '0.onnx')).buffer);
    const { predict, dsp } = await prepareGroup(wasm, 0, files, false);
    return { dsp, run: (src) => inferFast(src, predict, dsp) };
  }
  const graph = gunzipSync(Buffer.concat([weights('scnet0.onnx'), weights('scnet1.onnx')]));
  const scnet = readFileSync(new URL('../src/lib/dsp/scnet.wasm', import.meta.url));
  return detail(scnet, graph, () => {});
}

const input = file ? decode(0) : fixture();
const reference = file ? parts.map((_, i) => decode(i + 1)) : null;
const length = input[0].length;
assert.ok(length > 0);
const source = PcmAudio.fromChannels(input, rate);
for (const model of ['lite', 'umx', 'scnet']) {
  const start = performance.now();
  const { run, dsp } = await prepare(model);
  const convert = converters(rate, model, dsp);
  const output = stemOutput(source);
  for (const job of segments(length, rate, model)) {
    const src = convert.read(
      input.map((x) => x.subarray(job.start, job.end)),
      job,
    );
    const estimates = await run(src);
    for (const piece of transferablePieces(convert.write(estimates, job), job)) output.append(piece.samples, piece);
  }
  const elapsed = performance.now() - start;
  const separation = output.finish(model);
  const sum = input.map(() => new Float64Array(length));
  const scores = parts.map((part, i) => {
    const audio = mixReader(
      source,
      separation,
      parts.map((_, k) => +(k === i)),
    )(0, length);
    let power = 0,
      error = 0;
    for (const [c, x] of audio.entries())
      for (let k = 0; k < length; k++) {
        sum[c][k] += x[k];
        const target = reference ? reference[i][c][k] : x[k];
        power += target * target;
        error += (target - x[k]) ** 2;
      }
    if (!reference) assert.ok(Number.isFinite(power) && power > 1e-6, part);
    return 10 * Math.log10(power / (reference ? error : 2 * length));
  });
  for (const [c, x] of sum.entries()) assert.ok(x.every((v, i) => Math.abs(v - input[c][i]) < 1e-6));
  if (!reference) {
    // Reuse the warm engine so stale activations and non-zero biases cannot
    // fill a silent window following an active one.
    const quiet = new Float32Array(segments(length, rate, model)[0].size);
    const rest = await run([quiet, quiet]);
    assert.equal(rest.length, 6);
    for (const plane of rest) assert.ok(plane.every((v) => v === 0), model + ' silence');
    // The synthetic signal tests channel/source order and scale. It isn't a
    // quality benchmark. Allow for floating point variation across CPUs.
    const expected = {
      lite: [-23.342, -18.649, -44.084, -19.982],
      umx: [-25.013, -16.035, -38.758, -19.523],
      scnet: [-27.636, -15.864, -19.754, -57.168],
    }[model];
    for (const [i, db] of scores.entries()) {
      assert.ok(Math.abs(db - expected[i]) < 0.25, model + ' ' + parts[i] + ' fixture level ' + db);
    }
  }
  console.log(
    model,
    Math.round(elapsed) + ' ms',
    reference ? 'signal/error (dB)' : 'fixture RMS (dBFS)',
    Object.fromEntries(parts.map((name, i) => [name, Number(scores[i].toFixed(3))])),
  );
}
