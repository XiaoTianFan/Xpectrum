// Check color, level and movement on local mono or stereo WAV recordings.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { decodeAudioFile } from '../src/lib/importAudio.ts';
import { fft } from '../src/lib/fft.ts';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';
import { learnTexture } from '../src/lib/processors/roomTexture.ts';
import { defaultMatch, roomInput, matchMix } from '../src/lib/processors/ambienceMatch.ts';

const db = (x) => 10 * Math.log10(Math.max(x, 1e-16));
const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
const power = (x) => x.reduce((s, v) => s + v * v, 0) / x.length;
const median = (x) => {
  x.sort((a, b) => a - b);
  return (x[x.length >> 1] + x[(x.length - 1) >> 1]) / 2;
};
function describe(x, rate) {
  const n = 4096;
  const p = new Float64Array(18),
    r = new Float64Array(n),
    i = new Float64Array(n);
  const upper = Math.min(17000, rate / 2);
  const bins = Int32Array.from({ length: n / 2 }, (_, k) =>
    Math.floor((18 * Math.log((Math.max(1, k) * rate) / n / 35)) / Math.log(upper / 35)),
  );
  const window = Float64Array.from({ length: n }, (_, j) => 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / n));
  for (let t = 0; t + n <= x.length; t += n / 2) {
    for (let j = 0; j < n; j++) r[j] = x[t + j] * window[j];
    i.fill(0);
    fft(r, i);
    for (let k = 1; k < n / 2; k++) {
      const b = bins[k];
      if (b >= 0 && b < p.length) p[b] += r[k] ** 2 + i[k] ** 2;
    }
  }
  const levels = [],
    hop = Math.round(rate / 10);
  for (let t = 0; t + hop <= x.length; t += hop) levels.push(db(power(x.subarray(t, t + hop))));
  const center = mean(levels);
  return { p, level: db(power(x)), variation: Math.sqrt(mean(levels.map((v) => (v - center) ** 2))) };
}
function shape(ref, other) {
  const threshold = Math.max(...ref) * 0.0001;
  const x = ref.filter((x) => x > threshold),
    y = other.filter((_, i) => ref[i] > threshold);
  const a = mean(x),
    b = mean(y);
  return mean(x.map((v, i) => Math.abs(db(v / a) - db(y[i] / b))));
}
const rows = [];
for (const file of process.argv.slice(2)) {
  const pcm = await decodeAudioFile(new File([readFileSync(file)], basename(file)));
  const channel = pcm.read(0);
  const scale = 0.002 / Math.sqrt(power(channel));
  if (!Number.isFinite(scale) || pcm.duration < 0.5) throw Error('Use non-silent recordings of at least half a second');
  const x = channel.map((v) => v * scale),
    rate = pcm.sampleRate;
  const source = PcmAudio.fromChannels([x], rate);
  const bed = learnTexture(
    await roomInput(source, [{ start: 0, end: x.length }], -25, source, new AbortController().signal),
  );
  const ref = describe(x, rate);
  const row = { originalSD: ref.variation };
  for (const mode of ['static', 'dynamic']) {
    const y = matchMix(source, bed, { ...defaultMatch, mode, movement: 100, randomness: 0 })
      .preview(true)
      .read(0);
    const result = describe(y, rate);
    row[mode + 'ShapeError'] = shape(ref.p, result.p);
    row[mode + 'Gain'] = result.level - ref.level;
    row[mode + 'SD'] = result.variation;
  }
  rows.push(row);
}
if (!rows.length) throw Error('Pass WAV file paths as arguments');
console.log(rows.length, 'files, medians in dB');
console.table(
  Object.fromEntries(Object.keys(rows[0]).map((key) => [key, median(rows.map((row) => row[key])).toFixed(2)])),
);
