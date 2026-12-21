// Measure one fader gesture across the real control-message boundary.
// Run with XPECTRUM_BASE set to a second checkout to compare builds.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (name) => import(pathToFileURL(resolve(process.env.XPECTRUM_BASE || '.', 'src/lib', name + '.ts')));
const { sessionPlan, planChanges, mergeChanges } = await load('console/graph');
const { newProject, newTrack, newClip, changeTrack } = await load('console/model');
const { PcmAudio } = await load('dsp/pcm');
const { Mixer } = await load('console/render');
const rate = 48000;

function gesture(count, cuts, points) {
  let project = newProject();
  const library = new Map(),
    bank = new Map();
  const samples = new Float32Array(rate).fill(0.125);
  const buffer = PcmAudio.fromChannels([samples], rate);
  for (let i = 0; i < count; i++) {
    const track = newTrack('audio', i + 1);
    project.tracks.unshift(track);
    library.set(i, { id: i, buffer });
    bank.set(i, [samples]);
    track.mix.gain = -20;
    track.mix.curves.gain = Array.from({ length: points }, (_, j) => ({
      time: (j * cuts) / points,
      value: Math.sin(j / 8 + i) * 3,
    }));
    for (let j = 0; j < cuts; j++) project.clips.push({ ...newClip(track.id, i, j), length: 1 });
  }
  let plan = sessionPlan(project, library, rate);
  const mixer = new Mixer(structuredClone(plan), bank, 128);
  const times = [];
  let bytes = 0;
  for (let i = 0; i < 36; i++) {
    const start = performance.now();
    const t = project.tracks[0];
    project = changeTrack(project, t.id, { mix: { ...t.mix, gain: (i + 1) / 2 - 20 } });
    const next = sessionPlan(project, library, rate);
    const message = structuredClone(planChanges(next, plan));
    mixer.update(mergeChanges(mixer.plan, message));
    const ms = performance.now() - start;
    if (i >= 6) times.push(ms);
    if (!i) bytes = Buffer.byteLength(JSON.stringify(message));
    assert.equal(mixer.plan.channels.find((c) => c.id === t.id).strip.gain, (i + 1) / 2 - 20);
    plan = next;
  }
  times.sort((a, b) => a - b);
  console.log(
    count +
      ' tracks, ' +
      count * cuts +
      ' clips, ' +
      count * points +
      ' automation points: ' +
      bytes +
      ' JSON bytes, median ' +
      times[15].toFixed(4) +
      ' ms, p95 ' +
      times[28].toFixed(4) +
      ' ms',
  );
}
gesture(16, 1, 0);
gesture(32, 512, 0);
gesture(32, 512, 2048);
