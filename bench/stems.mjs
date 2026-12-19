// Check the shipped ONNX files with the browser transforms and WASM backend.
// Optionally score an 8.5 s excerpt from a local MUSDB18 .stem.mp4 file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { env } from 'onnxruntime-web/wasm';
import { createInference } from '../src/lib/stems/inference.ts';
import { converters, joinSegment, segments, MODEL_RATE as rate } from '../src/lib/stems/segments.ts';
import { inferSegment } from '../src/lib/stems/network.ts';
import { estimated, mixReader, parts } from '../src/lib/stems/mix.ts';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';

const [file, offset = '0'] = process.argv.slice(2);
env.wasm.numThreads = 1;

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

function graph(...names) {
  return gunzipSync(
    Buffer.concat(
      names.map((name) => readFileSync(new URL('../src/lib/stems/weights/' + name + '.onnx.bin', import.meta.url))),
    ),
  );
}

const input = file ? decode(0) : fixture();
const reference = file ? parts.map((_, i) => decode(i + 1)) : null;
const length = input[0].length;
assert.ok(length > 0);
for (const model of ['umx', 'scnet']) {
  const start = performance.now();
  const graphs = model === 'umx' ? parts.map((name) => graph(name.toLowerCase() + '0')) : [graph('scnet0', 'scnet1')];
  const infer = await createInference(model, graphs, () => {});
  const convert = converters(rate);
  const output = Array.from({ length: 6 }, () => new Float32Array(length));
  for (const job of segments(length, rate, model)) {
    const src = convert.read(
      input.map((x) => x.subarray(job.start, job.end)),
      job,
    );
    const estimates = await inferSegment(src, model, infer);
    joinSegment(output, convert.write(estimates, job), job);
  }
  const source = PcmAudio.fromChannels(input, rate);
  const tracks = estimated.map((_, i) => PcmAudio.fromChannels(output.slice(2 * i, 2 * i + 2), rate));
  const sum = input.map(() => new Float64Array(length));
  const scores = parts.map((part, i) => {
    const audio = mixReader(
      source,
      { model, tracks },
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
    // The synthetic signal tests channel/source order and scale. It isn't a
    // quality benchmark. Allow for floating point variation across CPUs.
    const expected = model === 'umx' ? [-24.951, -16.032, -39.032, -19.507] : [-27.636, -15.864, -19.753, -57.168];
    for (const [i, db] of scores.entries()) {
      assert.ok(Math.abs(db - expected[i]) < 0.25, model + ' ' + parts[i] + ' fixture level ' + db);
    }
  }
  console.log(
    model,
    Math.round(performance.now() - start) + ' ms',
    reference ? 'signal/error (dB)' : 'fixture RMS (dBFS)',
    Object.fromEntries(parts.map((name, i) => [name, Number(scores[i].toFixed(3))])),
  );
}
