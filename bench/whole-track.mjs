// Run "node --import tsx bench/whole-track.mjs [seconds] [repeats]" at
// either revision. Warm up each kernel and time only its computation.
// Model download and inference are separate in bench/stems.mjs.
import { readFileSync } from 'node:fs';
import * as stretch from '../dsp/stretch.mjs';
import { wasmKernel } from '../src/lib/dsp/kernel.ts';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';
import { toolsFor } from '../src/lib/processors/model.ts';
import { equalize } from '../src/lib/processors/eq.ts';
import { normalize, rotate } from '../src/lib/processors/levelPhase.ts';
import { defaultWidths } from '../src/lib/processors/stereoWidth.ts';
import { simdDetector } from '../src/lib/processors/trueCeiling.ts';
import { applyGate } from '../src/lib/processors/gate.ts';
import { measure, reachTarget } from '../src/lib/processors/target.ts';
import { clip } from '../src/lib/processors/clipper.ts';
import { declip, deess, fade, image } from '../src/lib/processors/dynamics.ts';
import * as patches from '../src/lib/processors/repair.ts';
import { denoise, dehum, declick } from '../src/lib/processors/restore.ts';
import { dewind } from '../src/lib/processors/dewind.ts';
import { deplosive } from '../src/lib/processors/deplosive.ts';
import { learnTexture } from '../src/lib/processors/roomTexture.ts';
import { matchMix, roomInput } from '../src/lib/processors/ambienceMatch.ts';
import { debreath } from '../src/lib/processors/debreath.ts';
import { Measurements } from '../src/lib/processors/measurements.ts';
import { learnRoom } from '../src/lib/processors/roomProfile.ts';
import { dereverb } from '../src/lib/processors/envelope.ts';
import { retime } from '../src/lib/processors/retime.ts';
import { colorBands, colorize } from '../src/lib/processors/coloration.ts';
import { mixChannels } from '../src/lib/processors/mixing.ts';
import { renderMix } from '../src/lib/stems/mix.ts';

import { convertDelivery } from '../src/lib/listening/convert.ts';
import { codecSpectrum } from '../src/lib/listening/spectrum.ts';
import { applyPlayback } from '../src/lib/listening/streamLevels.ts';
import { streamPreset } from '../src/lib/listening/services.ts';
import { emulate } from '../src/lib/listening/acoustics.ts';
import { systemPreset, systemPath } from '../src/lib/listening/systems.ts';
import { micSource, micPreset, micPath } from '../src/lib/listening/microphones.ts';

const rate = Number(process.env.RATE || 48000),
  seconds = Number(process.argv[2] || 6),
  repetitions = Number(process.argv[3] || 5);
if (
  !Number.isInteger(rate) ||
  rate < 8000 ||
  rate > 192000 ||
  !(seconds >= 0.5 && seconds <= 1800) ||
  !Number.isInteger(repetitions) ||
  repetitions < 1
)
  throw Error('Expected 0.5–1800 seconds, a positive repeat count and RATE=8000–192000.');
const only = process.env.ONLY && new RegExp(process.env.ONLY, 'i');
const length = Math.round(seconds * rate);
let seed = 647;
const dry = [0, 1].map((c) =>
  Float32Array.from({ length }, (_, i) => {
    const t = i / rate,
      a = 2 * Math.PI * t,
      beat = t % 0.5;
    const noise = (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32 - 0.5;
    const voice = Math.sin(a * (220 + c) + Math.sin(3 * a)) + 0.2 * Math.sin(a * 660) + 0.12 * Math.cos(a * 2300);
    return (
      (beat < 0.46 ? 0.21 : 0.001) * voice +
      0.007 * noise +
      0.85 * Math.exp(-beat * 75) * Math.sin(a * 90) +
      0.035 * Math.sin(a * 60) +
      (i % 34147 === 0 ? 0.95 : 0) +
      (beat > 0.25 && beat < 0.32 ? 0.21 * noise : 0)
    );
  }),
);
const noop = () => {},
  d = toolsFor(rate),
  span = { start: 0, end: length };
const eq = { ...d.eq, bands: d.eq.bands.map((b, i) => ({ ...b, gain: i % 2 === 0 ? 4 : -4 })) };
const module = await WebAssembly.instantiate(readFileSync(new URL('../src/lib/dsp/ceiling.wasm', import.meta.url)));
const detector = simdDetector(module.instance);
const fft = wasmKernel(
  (await WebAssembly.instantiate(readFileSync(new URL('../src/lib/dsp/kernel.wasm', import.meta.url)))).instance,
);
// The baseline revision predates the polyphase SIMD module.
const sampler = await import('../src/lib/processors/oversample.ts')
  .then(async ({ simdOversampler }) =>
    simdOversampler(
      (await WebAssembly.instantiate(readFileSync(new URL('../src/lib/dsp/oversample.wasm', import.meta.url))))
        .instance,
    ),
  )
  .catch((error) => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  });
const { denoiseChannels } = await import('../src/lib/processors/denoise.ts').catch((e) => {
  if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e;
  return {};
});
const fir = await import('../src/lib/processors/convolution.ts')
  .then(async ({ simdConvolution }) => {
    const { instance, module } = await WebAssembly.instantiate(
      readFileSync(new URL('../src/lib/dsp/convolution.wasm', import.meta.url)),
    );
    return simdConvolution(instance, module);
  })
  .catch((error) => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  });
const init =
  stretch.createStretch ??
  (await import('data:text/javascript;base64,' + Buffer.from(stretch.stretchSource()).toString('base64'))).default;
const color = d.coloration;
color.saturation.multi = color.exciter.on = color.overdrive.on = color.formant.on = true;
color.saturation.bands = colorBands(rate, color.saturation);
const width = defaultWidths(rate);
width[0].width = 0;
width[2].width = 135;
const region = { selections: [{ type: 'time', startX: 0.46, endX: 0.54, startY: 0, endY: 1 }], inverted: false };
const patch = {
  selections: [{ type: 'rectangle', startX: 0.46, endX: 0.54, startY: 0.3, endY: 0.46 }],
  inverted: false,
};
const pcm = PcmAudio.fromChannels(dry, rate),
  stems = {
    tracks: [0.35, 0.2, 0.25].map((v) =>
      PcmAudio.fromChannels(
        dry.map((x) => x.map((s) => s * v)),
        rate,
      ),
    ),
  };
const converter = await import('../src/lib/processors/varispeed.ts')
  .then(async ({ simdRate }) =>
    simdRate(
      (await WebAssembly.instantiate(readFileSync(new URL('../src/lib/dsp/varispeed.wasm', import.meta.url)))).instance,
    ),
  )
  .catch((error) => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  });
const edit = (x, v) => retime(x, rate, v, span, noop, init, converter);
const repairChannels = patches.repairChannels ?? ((xs, ...args) => xs.map((x) => patches.repair(x, ...args)));
let room;
const fits = new Measurements().forSource(1, 'dereverb');
// The listening cases include metering, codec and resampling passes.
// Compile each module once, outside the timed DSP path.
const binary = (file) => new WebAssembly.Module(readFileSync(new URL('../src/lib/' + file + '.wasm', import.meta.url)));
const listening = { convolution: fir, oversampler: sampler, converter: binary('dsp/delivery') };
const playbackCases = {};
for (const name of ['Spotify', 'Apple Music', 'YouTube', 'QQ Music', 'Qobuz']) {
  const v = streamPreset(name);
  const codec = ['aac', 'vorbis', 'opus', 'mp3'].includes(v.codec) ? binary('listening/' + v.codec) : undefined;
  playbackCases['Streaming ' + v.codec] = (x) => {
    const before = measure(x, rate, detector);
    const spectrum = codecSpectrum(x, rate);
    const decoded = x.map((p) => new Float32Array(p.length));
    convertDelivery(x, rate, v, codec, listening.converter, (page, from) => {
      spectrum.push(page, from);
      page.forEach((p, ch) => decoded[ch].set(p, from));
    });
    spectrum.finish();
    applyPlayback(decoded, rate, v, before, detector, noop);
    return decoded;
  };
}
for (const name of ['i-Fone 15 Pro Max', 'Senn HD-600', 'Concert hall', 'Worn cassette']) {
  const preset = systemPreset(name);
  playbackCases['System ' + name] = (x) => emulate(x, rate, preset, systemPath(preset), listening, noop);
}
const mic = { ...micSource('Shur SM-58', micPreset('Neu M-49 V')), sourceDistance: 12, angle: 22 };
const cases = {
  'EQ low latency': (x) => equalize(x, rate, eq),
  'EQ linear phase': (x) => equalize(x, rate, { ...eq, phase: 'linear' }, fir),
  Loudness: (x) => reachTarget(x, rate, d.loudness, noop, detector),
  'Normalize sample': (x) => normalize(x, d.normalize, detector, noop),
  'Normalize true': (x) => normalize(x, { ...d.normalize, truePeak: true }, detector, noop),
  'Clipper sample': (x) => clip(x, rate, { ...d.clipper, ceiling: -4 }, detector, noop, sampler),
  'Clipper true': (x) => clip(x, rate, { ...d.clipper, ceiling: -4, truePeak: true }, detector, noop, sampler),
  'Noise gate': (x) => applyGate(x, rate, { ...d.gate, threshold: -17 }),
  Fade: (x) => fade(x, [span], { ...d.fade, curve: 'power', bend: -42 }),
  Mixing: (x) => mixChannels(x, rate, { ...d.mixing, match: 'adaptive', side: 2 }),
  'De-noise': (x) =>
    denoiseChannels
      ? denoiseChannels(x, d.denoise, noop, rate, [], fft)
      : x.map((a, c) => denoise(a, d.denoise, noop, c, rate, [])),
  'De-hum': (x) => dehum(x, rate, { ...d.dehum, hz: 60 }, noop),
  'De-click': (x) => x.map((a) => declick(a, rate, d.declick)),
  'De-clip': (x) => declip(x, rate, d.declip, noop, undefined, fft),
  'De-ess': (x) => deess(x, rate, d.deess),
  'De-breath': (x) => debreath(x, rate, d.debreath, noop, fft),
  'De-plosive': (x) => deplosive(x, rate, d.deplosive, noop),
  'De-wind': (x) => dewind(x, rate, d.dewind, noop),
  'De-reverb manual': (x) => dereverb(x, rate, d.dereverb, noop, fft),
  'De-reverb learn': (x) => learnRoom(x, rate, fft),
  'De-reverb auto': (x) => dereverb(x, rate, d.dereverb, noop, fft, learnRoom(x, rate, fft)),
  'De-reverb cached': (x) => {
    room ??= learnRoom(x, rate, fft);
    return dereverb(x, rate, d.dereverb, noop, fft, room, fits);
  },
  'Ambience Match': async (x) => {
    const signal = new AbortController().signal;
    const bed = learnTexture(await roomInput(PcmAudio.fromChannels(x, rate), [span], -10, pcm, signal));
    return matchMix(pcm, bed, { ...d.ambience, mode: 'dynamic' }).render({ signal, update: noop });
  },
  'Spectral Repair': (x) => repairChannels(x, rate, d.repair, region, noop, fft),
  'Spectral patch': (x) => repairChannels(x, rate, d.repair, patch, noop, fft),
  'Pitch shift': (x) => edit(x, { ...d.pitch, semitones: 3 }),
  'Stretch music': (x) => edit(x, { ...d.stretch, percent: 120 }),
  'Stretch rhythm': (x) => edit(x, { ...d.stretch, percent: 120, algorithm: 'rhythm' }),
  'Stretch varispeed': (x) => edit(x, { ...d.stretch, percent: 80, preserve: false }),
  Saturation: (x) => colorize(x, rate, toolsFor(rate).coloration, noop, sampler, fft),
  Coloration: (x) => colorize(x, rate, color, noop, sampler, fft),
  'Stereo image': (x) => image(x, rate, { ...d.image, advanced: true, bands: width }),
  Phase: (x) => rotate(x, rate, d.phase, noop, fir),
  ...playbackCases,
  'Mic Emulator': (x) => emulate(x, rate, mic, micPath(mic), listening, noop),
  'Stem remix': () => renderMix(pcm, stems, [0.6, 0.4, 0.9, 1.2], new AbortController().signal, noop),
};
console.log({ rate, seconds, repetitions, version: process.version });
for (const [label, processAudio] of Object.entries(cases)) {
  if (only && !only.test(label)) continue;
  const times = [];
  for (let trial = -1; trial < repetitions; trial++) {
    const data = dry.map((x) => x.slice());
    if (label === 'De-clip')
      for (const x of data) for (let i = 0; i < x.length; i++) x[i] = Math.min(1, Math.max(-1, x[i] * 3.5));
    const start = performance.now();
    const result = await processAudio(data);
    const ms = performance.now() - start;
    if (trial >= 0) times.push(ms);
    // Validate the returned samples as well as tools that modify in place.
    const out =
      result?.buffer instanceof PcmAudio
        ? result.buffer.planes.map((_, c) => result.buffer.read(c))
        : (result?.planes ?? (Array.isArray(result) ? result.map((x) => x.samples ?? x) : data));
    const factor = label === 'Stretch varispeed' ? 0.8 : label.startsWith('Stretch') ? 1.2 : 1;
    if (out.length !== 2) throw Error('Unexpected channel count in ' + label);
    for (const x of out) {
      if (!(x instanceof Float32Array) || Math.abs(x.length - Math.round(length * factor)) > 1)
        throw Error('Unexpected output length in ' + label);
      for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i])) throw Error('Non-finite result in ' + label);
    }
  }
  times.sort((a, b) => a - b);
  const median = (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2;
  console.log(label.padEnd(20), median.toFixed(2).padStart(10), 'ms', times.map((n) => n.toFixed(1)).join(' / '));
}
