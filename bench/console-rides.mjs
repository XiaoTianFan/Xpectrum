// One held fader against dense existing curves. Exercise the same
// control, cache, incremental revisions, port clone, mixer update and 128
// frames of stereo output as playback. Times exclude browser gesture and paint.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { AutomationQueue } from '../src/lib/console/automationQueue.ts';
import { AutomationTake } from '../src/lib/console/automationTake.ts';
import { AutomationStroke } from '../src/lib/console/automationStroke.ts';
import { automationParameters } from '../src/lib/console/automation.ts';
import { visibleCurve } from '../src/lib/console/curveEdit.ts';
import { newProject, newTrack, newClip } from '../src/lib/console/model.ts';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';
import { sessionPlan, planChanges, transferChanges, mergeChanges, AudioEditBuffers } from '../src/lib/console/graph.ts';
import { Mixer } from '../src/lib/console/render.ts';

const rate = 48000;
const count = 960;
const pcm = Float32Array.from({ length: 4 * rate }, (_, i) => Math.sin(i / 13) * 0.014);
const clock = (i) => ({ time: (i * 128) / rate, lap: 0, start: 0, end: pcm.length / rate });
function report(samples) {
  const sorted = samples.slice(80).sort((a, b) => a - b);
  return [0.5, 0.95].map((q) => +sorted[Math.floor(sorted.length * q)].toFixed(4)).join(' / ');
}

for (const path of ['port', 'shared'])
  for (const lanes of [0, 250, 50000]) {
    const project = newProject();
    const library = new Map([[0, { id: 0, buffer: PcmAudio.fromChannels([pcm, pcm], rate) }]]);
    const tracks = Array.from({ length: 24 }, (_, i) => newTrack('audio', i + 1));
    for (const [i, t] of tracks.entries()) {
      project.clips.push(newClip(t.id, 0, 0));
      // Four dense envelopes, 20 channels with static controls.
      if (i < 4)
        t.mix.curves.gain = Array.from({ length: lanes }, (_, j) => ({
          time: (j * 4) / lanes,
          value: -3 + 2 * Math.sin(j / 40),
        }));
    }
    project.tracks.unshift(...tracks);
    let plan = sessionPlan(project, library, rate);
    const mixer = new Mixer(structuredClone(plan), new Map([[0, [pcm, pcm]]]), 128);
    const buffers = new AudioEditBuffers();
    const sender = path === 'shared' && new AutomationQueue();
    const receive = sender && new AutomationQueue(sender.buffer);
    let shared = 0;
    const take = new AutomationTake(project, library);
    const token = Symbol();
    const updates = [],
      render = [],
      overall = [];
    let largest = 0;
    const pump = (before, i) => {
      const next = sessionPlan(take.view, library, rate);
      const message = planChanges(next, plan);
      if (sender && sender.send(plan, message)) {
        shared++;
        receive.drain(mixer, buffers);
      } else {
        const serialized = structuredClone(message, { transfer: transferChanges(message) });
        mixer.update(mergeChanges(mixer.plan, serialized, buffers));
      }
      const applied = performance.now();
      mixer.process(i * 128, 128);
      const done = performance.now();
      plan = next;
      assert.ok(Number.isFinite(mixer.master.left[127]));
      if (i < count) {
        updates.push(applied - before);
        render.push(done - applied);
        overall.push(done - before);
        largest = Math.max(largest, JSON.stringify(message).length);
      }
    };
    for (let i = 0; i < count; i++) {
      const time = clock(i);
      const value = -15 + Math.sin(i * 0.013) * 8;
      const start = performance.now();
      take.input(tracks[0].id, 'touch', time, { gain: value }, token);
      pump(start, i);
    }
    const start = performance.now();
    take.release(clock(count), token);
    pump(start, count);
    const releaseMs = performance.now() - start;
    assert.deepEqual(mixer.plan, plan);
    const view = take.view;
    assert.equal(view.tracks[1], tracks[1]);
    for (let i = 1; i < 10000; i++) {
      take.advance(clock(count + i));
      assert.equal(take.view, view);
    }
    assert.ok(largest < 1500);
    if (sender) assert.equal(shared, count);
    const edited = view.tracks[0].mix.curves.gain;
    console.log(
      JSON.stringify({
        path,
        tracks: tracks.length,
        pointsPerLane: lanes,
        events: count,
        'update + transfer p50 / p95 ms': report(updates),
        'render p50 / p95 ms': report(render),
        'combined p50 / p95 ms': report(overall),
        largestControlJSON: largest,
        releaseMs: +releaseMs.toFixed(4),
        savedPoints: edited.length,
      }),
    );
  }

// A deliberately irregular seven-minute gesture at 100 Hz. Alternating
// values defeat simplification. Compare repeated full trail snapshots with
// drawing just the unfinished columns, separately from the audio timing.
const track = newTrack('audio', 1);
const level = automationParameters(track, track.mix).find((p) => p.key === 'gain');
const ride = new AutomationStroke(level, [], 1, -23, 0);
const source = [{ time: 1, value: -23 }];
const guard = [{ time: 0.997, value: 0 }];
const previous = [],
  incremental = [];
for (let i = 1; i <= 42400; i++) {
  const time = 1 + i / 100,
    value = i % 2 ? -24 : -23;
  ride.move(time, value);
  source.push({ time, value });
  if (i <= 42000) continue;
  const before = performance.now();
  const old = visibleCurve([...guard, ...source], 0, 463, 2.6, false).plot;
  const middle = performance.now();
  const active = ride.trace().plot(0, 463, 2.6);
  const done = performance.now();
  previous.push(middle - before);
  incremental.push(done - middle);
  assert.equal(active.at(-1).value, old.at(-1).value);
  assert.equal(active.at(-1).time, old.at(-1).time);
}
console.log(
  JSON.stringify({
    vertices: source.length,
    redraws: previous.length,
    'full snapshot + plot p50 / p95 ms': report(previous),
    'incremental plot p50 / p95 ms': report(incremental),
  }),
);
