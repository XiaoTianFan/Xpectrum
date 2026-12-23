// Measure the shared render kernel in device-sized quanta. This does not
// predict system I/O latency or scheduling jitter on a particular browser.
import { performance } from 'node:perf_hooks';
import { planParts } from '../src/lib/console/instrumentAhead.ts';
import { renderPart } from '../src/lib/console/synthPart.ts';
import { Mixer } from '../src/lib/console/render.ts';
import { buildPlan } from '../src/lib/console/graph.ts';
import { newProject, newTrack, newClip } from '../src/lib/console/model.ts';
import { instrumentPresets, newInstrument } from '../src/lib/console/instrument.ts';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';

const rate = 48000,
  quantum = 128;
const studio = process.argv.includes('--studio');
const prepared = process.argv.includes('--prepared');
const loops = process.argv.includes('--loops');
function measure(count, fx, edits) {
  const project = newProject(),
    bank = new Map(),
    lib = new Map();
  const bus = newTrack('bus', 1),
    aux = newTrack('aux', 1);
  project.tracks.unshift(bus, aux);
  if (fx) Object.assign(aux.mix.fx, { room: 100, decay: 1.7 });
  for (let i = 0; i < count; i++) {
    const t = newTrack('audio', i + 1);
    t.output = bus.id;
    t.mix.pan = ((i * 23) % 160) - 80;
    t.mix.gain = -15;
    if (fx) {
      Object.assign(t.mix.fx, { highpass: 42, bass: 2, mid: -3, treble: 3, ratio: 3, threshold: -25 });
      t.sends.push({ to: aux.id, gain: -16, pre: false });
      if (studio) {
        Object.assign(t.mix.fx, {
          body: -3,
          presence: 4,
          lowpass: 16400,
          delayMs: 125,
          echo: 13,
          feedback: 30,
          room: 10,
          decay: 1.8,
        });
        Object.assign(t.mix.curves, {
          'fx.midHz': [
            { time: 0, value: 180 },
            { time: 1, value: 1800 },
            { time: 2, value: 180 },
          ],
          'fx.threshold': [
            { time: 0, value: -8 },
            { time: 2, value: -20 },
          ],
          'fx.room': [
            { time: 0, value: 2 },
            { time: 1, value: 20 },
            { time: 2, value: 8 },
          ],
          'fx.delayMs': [
            { time: 0, value: 80 },
            { time: 2, value: 125 },
          ],
        });
      }
      t.mix.curves.gain = [
        { time: 0, value: 0 },
        { time: 1, value: -6 },
        { time: 2, value: 0 },
      ];
    }
    project.tracks.unshift(t);
    const data = Float32Array.from(
      { length: rate * 2 },
      (_, n) => 0.25 * Math.sin((2 * Math.PI * (220 + i * 83) * n) / rate),
    );
    const buffer = PcmAudio.fromChannels([data, data.slice()], rate);
    lib.set(i, { id: i, buffer });
    bank.set(i, [data, data.slice()]);
    for (let j = 0; j < edits; j++)
      project.clips.push({ ...newClip(t.id, i, (j * 2) / edits), offset: (j * 2) / edits, length: 2 / edits });
  }
  const load = studio
    ? '7-band EQ, compressor, delay, room, 5 curves/track and reverb send'
    : fx
      ? 'EQ, compression, gain automation and reverb send'
      : 'unity inserts';
  const label = count + ' tracks · ' + load + ' · ' + edits + (edits === 1 ? ' clip per track' : ' clips per track');
  run(project, lib, bank, label, studio ? 10 : 3);
}

function instruments(count) {
  const project = newProject();
  for (let i = 0; i < count; i++) {
    const track = newTrack('instrument', i + 1);
    track.instrument = newInstrument(instrumentPresets[i].id);
    track.mix.gain = -18;
    track.mix.curves['synth.cutoff'] = [
      { time: 0, value: 200 },
      { time: 1, value: 4800 },
      { time: 2, value: 780 },
    ];
    Object.assign(track.mix.fx, { mid: 3, midHz: 680, ratio: 3, threshold: -25 });
    // Successive four-note chords with overlapping release tails.
    for (let k = 0; k < 4; k++) {
      for (const interval of [0, 4, 7, 11])
        track.instrument.notes.push({
          id: crypto.randomUUID(),
          pitch: interval + (i % 3) * 12 + 36 + k * 2,
          start: k * 0.5,
          duration: 0.45,
          velocity: 84,
        });
    }
    project.tracks.unshift(track);
  }
  run(
    project,
    new Map(),
    new Map(),
    count + ' instruments · ' + count * 4 + ' held notes · filter automation, EQ and compressor',
    5,
  );
}

function run(project, lib, bank, label, passes) {
  if (loops) {
    project.loop = true;
    project.range = { start: 0, end: 2 };
  }
  const mixer = new Mixer(buildPlan(project, lib, rate), bank, quantum);
  if (prepared) {
    const t = performance.now();
    const ready = new Map(planParts(mixer.plan).map(({ id, job }) => [id, renderPart(job, false)]));
    mixer.loops(loops, ready);
    label += ' · ' + ready.size + ' prepared in ' + (performance.now() - t).toFixed(0) + ' ms';
  }
  if (loops) {
    mixer.loops(true);
    label += ' · two-second loop after first pass';
  }
  const times = [];
  const blockTime = (quantum * 1000) / rate;
  let sum = 0;
  for (let k = 0; k < passes; k++) {
    for (let j = 0; j < 2 * rate; j += quantum) {
      const start = performance.now();
      mixer.process(j, quantum);
      if (k) times.push(performance.now() - start);
      sum += Math.abs(mixer.master.left[20]);
    }
  }
  if (!Number.isFinite(sum) || Math.abs(sum) < 0.00001) throw Error('Invalid mix');
  times.sort((a, b) => a - b);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const p99 = times[Math.floor(times.length * 0.99)];
  const late = times.filter((ms) => ms > blockTime).length;
  console.log(
    label +
      ' · ' +
      avg.toFixed(3) +
      ' ms average · p99 ' +
      p99.toFixed(3) +
      ' ms · ' +
      ((avg * 100) / blockTime).toFixed(1) +
      '% of ' +
      blockTime.toFixed(3) +
      ' ms · ' +
      late +
      '/' +
      times.length +
      ' over budget',
  );
}
if (loops || process.argv.includes('--synth')) {
  for (const count of [4, 8, 16, 32]) instruments(count);
} else if (studio) {
  for (const count of [8, 16, 32]) measure(count, true, 1);
} else {
  measure(16, false, 1);
  measure(32, false, 1);
  measure(16, true, 1);
  measure(32, true, 1);
  measure(32, false, 512);
}
