// Measure the shared render kernel in device-sized quanta. This does not
// predict system I/O latency or scheduling jitter on a particular browser.
import { performance } from 'node:perf_hooks';
import { Mixer } from '../src/lib/console/render.ts';
import { buildPlan } from '../src/lib/console/graph.ts';
import { newProject, newTrack, newClip } from '../src/lib/console/model.ts';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';

const rate = 48000,
  quantum = 128;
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
  const mixer = new Mixer(buildPlan(project, lib, rate), bank, quantum);
  const times = [];
  const blockTime = (quantum * 1000) / rate;
  let sum = 0;
  for (let k = 0; k < 3; k++) {
    for (let j = 0; j < 2 * rate; j += quantum) {
      const start = performance.now();
      mixer.process(j, quantum);
      if (k) times.push(performance.now() - start);
      sum += Math.abs(mixer.master.left[3]);
    }
  }
  if (!Number.isFinite(sum) || Math.abs(sum) < 0.00001) throw Error('Invalid mix');
  times.sort((a, b) => a - b);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  console.log(
    count +
      ' tracks · ' +
      (fx ? 'EQ, compression, gain automation and reverb send' : 'unity inserts') +
      ' · ' +
      edits +
      ' clips per track · ' +
      avg.toFixed(3) +
      ' ms average · p99 ' +
      times[Math.floor(times.length * 0.99)].toFixed(3) +
      ' ms · ' +
      ((avg * 100) / blockTime).toFixed(1) +
      '% of ' +
      blockTime.toFixed(3) +
      ' ms',
  );
}
measure(16, false, 1);
measure(32, false, 1);
measure(16, true, 1);
measure(32, true, 1);
measure(32, false, 512);
