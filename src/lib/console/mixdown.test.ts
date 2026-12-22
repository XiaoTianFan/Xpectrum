import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertedFrames, chunks } from '../dsp/resample';
import { PcmAudio } from '../dsp/pcm';
import { excerpt } from '../export/audition';
import { leadingPadding } from '../export/compressedAudition';
import { fileGain, measureMix } from '../export/mixLevels';
import type { ExportOptions } from '../export/pcm';
import { exportRecording } from '../exportAudio';
import { TruePeak } from '../metering/truePeak';
import { clipLength, dB, MASTER, newClip, newProject, newTrack, type Library } from './model';
import { planMixdown, selectedSpan, type MixSettings } from './mixdown';
import { Mixer, warmInserts } from './render';
import { addVideo, videoCursor } from './video';
import { samples } from './graph';

const rate = 48000;
const defaults: MixSettings = { channel: MASTER, rate, automation: true, ignoreMuteSolo: false, tail: 'auto' };
function fixture() {
  const project = newProject();
  const audio = newTrack('audio', 1),
    bus = newTrack('bus', 1),
    master = project.tracks[0];
  audio.output = bus.id;
  project.tracks.unshift(audio, bus);
  const clip = newClip(audio.id, 1);
  project.clips.push(clip);
  const raw = new Float32Array(rate * 2).fill(0.5);
  const library: Library = new Map([
    [1, { id: 1, name: 'Take', color: '#000000', version: '1', buffer: PcmAudio.fromChannels([raw], rate) }],
  ]);
  const build = (patch: Partial<MixSettings> = {}) => planMixdown(project, library, { ...defaults, ...patch });
  const mix = (patch: Partial<MixSettings> = {}) => {
    const { plan, first, end, channel } = build(patch);
    const mixer = new Mixer(plan, new Map([[1, [raw]]]));
    const out = new Float32Array(end - first);
    warmInserts(mixer, first, () => {});
    for (let pos = first; pos < end; pos += mixer.capacity) {
      const n = Math.min(end - pos, mixer.capacity);
      mixer.process(pos, n);
      out.set(mixer.nodes.get(channel).left.subarray(0, n), pos - first);
    }
    return out;
  };
  return { audio, bus, master, library, project, clip, raw, build, mix };
}

test('mix source reflects the chosen post-fader strip and leaves project mutes and automation intact', () => {
  const { audio, bus, master, project, mix, build } = fixture();
  audio.mix.gain = -3;
  bus.mix.gain = -4;
  master.mix.gain = -1;
  audio.mix.curves.gain = [{ time: 0, value: 2 }];
  master.mix.curves.mute = [{ time: 0, value: 1 }];
  project.loop = true;
  project.click = true;
  project.range = { start: 0.1, end: 1.6 };
  const before = structuredClone(project);
  assert.equal(mix()[0], 0);
  const level = (v: number) => Math.round(dB(v / 0.5));
  assert.equal(level(mix({ ignoreMuteSolo: true })[0]), -6);
  assert.equal(level(mix({ automation: false })[0]), -8);
  assert.equal(level(mix({ channel: bus.id })[0]), -5);
  assert.equal(level(mix({ channel: audio.id })[0]), -1);
  assert.equal(build().plan.click, false);
  assert.equal(build().plan.loop, false);
  assert.deepEqual(project, before);
});

test('a custom tail releases the cut without moving a pre-existing fade or admitting later audio', () => {
  const { mix, project, clip } = fixture();
  clip.fadeOut = 2;
  project.clips.push(newClip(clip.track, 1, 0.8));
  const scope = { start: 0.444444, end: 0.8 };
  const first = samples(scope.start, rate),
    stop = samples(scope.end, rate);
  const dry = mix({ tail: 0 });
  const exact = mix({ scope, tail: 0 });
  const extended = mix({ scope, tail: 0.317 });
  assert.deepEqual(exact, dry.slice(first, stop));
  assert.deepEqual(extended.slice(0, exact.length), exact);
  assert.equal(extended.length, exact.length + samples(0.317, rate));
  assert.ok(extended.subarray(exact.length).every((v) => v === 0));
  assert.equal(project.clips.length, 2);
});

test('automatic tails include cascaded delays while preserving the mix pre-roll', () => {
  const { mix, build, raw, audio, bus } = fixture();
  raw.fill(0);
  raw[rate / 4] = 0.5;
  raw[rate / 2] = 1;
  Object.assign(audio.mix.fx, { echo: 100, feedback: 0, delayMs: 150 });
  Object.assign(bus.mix.fx, { echo: 100, feedback: 0, delayMs: 150 });
  const scope = { start: 0.4, end: 0.5 };
  const wet = mix({ scope });
  assert.equal(build({ scope, channel: audio.id }).end, samples(0.65, rate));
  assert.equal(build({ scope }).end, samples(0.8, rate));
  assert.equal(wet.length, samples(0.4, rate));
  assert.ok(wet.some((x) => Math.abs(x) > 0.2));
  assert.ok(Math.abs(wet[samples(0.15, rate)]) > 0.2);
  assert.ok(wet.slice(-500).every((x) => x === 0));
});

test('notes release at the region end without writing a MIDI edit into history', () => {
  const { project, build } = fixture();
  const synth = newTrack('instrument', 1);
  project.tracks.unshift(synth);
  synth.instrument.patch.release = 500;
  synth.instrument.notes = [
    { start: 0, duration: 1, pitch: 60, velocity: 90, id: 'A', expression: [{ at: 0.2, bend: 0.1, modulation: 0.2 }] },
    { start: 0.5, duration: 2, pitch: 64, velocity: 90, id: 'B' },
  ];
  const before = structuredClone(synth.instrument.notes);
  const { plan, end } = build({ scope: { start: 0.1, end: 0.5 }, channel: synth.id });
  const notes = plan.channels.find((c) => c.id === synth.id).instrument.notes;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].duration, 0.5);
  assert.equal(notes[0].expression[0].at, 0.4);
  assert.equal(end, rate);
  assert.deepEqual(synth.instrument.notes, before);
});

test('selected clips span their outer edges, including trims, and invalid ranges are rejected', () => {
  const { project, clip, library, build } = fixture();
  const later = newClip(clip.track, 1, 4);
  later.offset = 0.25;
  project.clips.push(later);
  assert.equal(selectedSpan(project, library, []), undefined);
  assert.deepEqual(selectedSpan(project, library, [later.id, clip.id]), {
    start: 0,
    end: 4 + clipLength(later, library),
  });
  for (const scope of [
    { start: 0.3, end: 0.3 },
    { start: 0, end: 0.0000001 },
    { start: NaN, end: 1 },
    { start: 5, end: 8 },
  ])
    assert.throws(() => build({ scope }));
  assert.throws(() => build({ channel: 'gone' }), /channel/);
  assert.throws(() => build({ tail: NaN }), /tail/);
});

test('picture span uses the same media clock as Console, respects lane trims and allows a silent picture tail', () => {
  const { library, project } = fixture();
  const video = { file: new File(['demo'], 'demo.mp4'), offset: 0.75, audioStart: 1.5, videoEnd: 12 };
  library.get(1).video = video;
  const p = addVideo(project, 1, video, 0, 0);
  const lane = { ...p.videos[0], offset: 2.3, start: 0.4, length: 4 };
  const job = planMixdown(p, library, { ...defaults, scope: { start: 0.8, end: 4.4 }, video: lane, tail: 0 });
  assert.equal(job.duration, 3.6);
  assert.ok(job.picture.trimmed);
  const original = p.videos[0],
    span = { start: 0, end: original.length };
  const restore = planMixdown(p, library, { ...defaults, scope: span, video: original, tail: 0 });
  // This file's first picture precedes the timeline, so the implicit
  // head trim is recognized even when the entire visible lane is used.
  assert.ok(restore.picture.trimmed);
  const whole = { ...original, offset: 0, length: original.duration };
  const full = planMixdown(p, library, { ...defaults, scope: { start: 0, end: whole.length }, video: whole, tail: 0 });
  assert.equal(full.picture.trimmed, false);
  const short = planMixdown(p, library, {
    ...defaults,
    scope: { start: 0, end: whole.length - 0.008 },
    video: whole,
    tail: 0,
  });
  assert.ok(short.picture.trimmed);
  const audioOnly = planMixdown(p, library, { ...defaults, scope: span, tail: 0 });
  assert.equal(audioOnly.duration, original.length);
  assert.equal(job.picture.audioStart, video.audioStart + videoCursor(lane, 0.8).time);
  assert.equal(video.audioStart, 1.5);
  assert.throws(() => planMixdown(p, library, { ...defaults, video: lane, scope: { start: 0.39, end: 2 } }), /inside/);
  assert.throws(
    () => planMixdown(p, library, { ...defaults, video: lane, scope: { start: 0.4, end: 4.4 }, tail: 1 }),
    /inside/,
  );
  delete library.get(1).video;
  assert.throws(() => planMixdown(p, library, { ...defaults, video: lane, scope: { start: 0.4, end: 4.4 } }), /Relink/);
});

const opts: ExportOptions = { format: 'wav', scope: 'all', channel: 'side', rate: 44100, depth: 32, bitrate: 256 };
const signal = new AbortController().signal;
const nop = () => {};
function stereo() {
  const left = Float32Array.from({ length: rate + 231 }, (_, i) => 0.61 * Math.sin(0.47 * i) + 0.1 * Math.cos(1.7 * i));
  const right = Float32Array.from(left, (x) => -0.7 * x);
  left[32767] = 1;
  right[32768] = -0.98;
  return PcmAudio.fromChannels([left, right], rate);
}

test('output normalization measures the channel matrix after resampling and flushes its 4× detector at EOF', async () => {
  const pcm = stereo();
  const peaks = await measureMix(pcm, opts, true, signal, nop);
  const job = { ...opts, gain: fileGain({ mode: 'true', level: -3, reduceOnly: false }, peaks) };
  const data = await (await exportRecording(pcm, [], job, signal, nop)).arrayBuffer();
  const out = new Float32Array(data, 56);
  const { hold } = new TruePeak().push(out, 0, true);
  assert.ok(Math.abs(hold + 3) < 0.0005, String(hold));
  assert.ok(peaks.truePeak >= peaks.sample);
  assert.equal(fileGain({ mode: 'sample', level: 0, reduceOnly: true }, { sample: 0.1 }), 1);
  assert.equal(fileGain({ mode: 'true', level: -3, reduceOnly: false }, { sample: 0, truePeak: 0 }), 1);
  assert.equal(fileGain({ mode: 'gain', level: 6, reduceOnly: false }), 10 ** 0.3);
  assert.throws(() => fileGain({ mode: 'gain', level: NaN, reduceOnly: false }));
  const controller = new AbortController();
  await assert.rejects(
    measureMix(pcm, opts, false, controller.signal, () => controller.abort()),
    { name: 'AbortError' },
  );
});

test('file gain and dither audition match actual WAV and AIFF bytes at every supported depth', async () => {
  const pcm = stereo();
  const frozen = pcm.read(0);
  for (const format of ['wav', 'aiff'] as const)
    for (const depth of [16, 24, 32] as const) {
      const options = { ...opts, format, depth, gain: 0.41, seed: 134, dither: 'highpass' as const };
      const preview = await excerpt(pcm, [], options, 'tail', signal);
      const bytes = new DataView(await (await exportRecording(pcm, [], options, signal, nop)).arrayBuffer());
      const little = format === 'wav';
      let offset = little ? (depth === 32 ? 56 : 44) : 54;
      const wet = preview.wet[0];
      for (let i = 0; i < wet.length; i++, offset += depth / 8) {
        const x =
          depth === 32
            ? little
              ? bytes.getFloat32(offset, true)
              : bytes.getInt32(offset) / 2147483648
            : depth === 16
              ? bytes.getInt16(offset, little) / 32768
              : ((bytes.getInt16(offset + Number(little), little) << 8) | bytes.getUint8(offset + (little ? 0 : 2))) /
                8388608;
        assert.ok(Math.abs(wet[i] - x) < 1e-7);
      }
    }
  assert.deepEqual(pcm.read(0), frozen);
});

test('compressed preview aligns decoder padding even if one channel is silent', () => {
  const dry = stereo().read(0);
  const wet = new Float32Array(dry.length + 2048);
  wet.set(dry, 883);
  assert.equal(leadingPadding([new Float32Array(dry.length), dry], [new Float32Array(wet.length), wet], 1105), 883);
});

test('the file writer agrees with the mixing clock on half-sample ties and the next chunk', () => {
  const ratio = 48000 / 44100;
  for (const length of [65999, 66000, 66001]) {
    const expected = Math.round((length * 44100) / 48000);
    assert.equal(convertedFrames(length, ratio), expected);
    const blocks = [...chunks(length, ratio)];
    assert.equal(blocks.at(-1).offset + blocks.at(-1).count, expected);
  }
});

test('0 dB normalization leaves room for dither at positive integer full scale', async () => {
  const audio = PcmAudio.fromChannels([new Float32Array(2000).fill(0.5)], rate);
  const config: ExportOptions = { ...opts, channel: 'source', depth: 16, rate, dither: 'triangular', seed: 9865 };
  const gain = fileGain({ mode: 'sample', level: 0, reduceOnly: false }, { sample: 0.5 }, config);
  const stats = { saturated: 0 };
  await exportRecording(audio, [], { ...config, gain }, signal, nop, stats);
  assert.equal(stats.saturated, 0);
  assert.ok(gain * 0.5 > 0.9999);
});
