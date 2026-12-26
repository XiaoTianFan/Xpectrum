// One held fader against dense existing curves. Exercise the same
// control, cache, incremental revisions, port clone, mixer update and 128
// frames of stereo output as playback. Times exclude browser gesture and paint.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { AutomationQueue } from '../src/lib/console/automationQueue.ts';
import { AutomationTake } from '../src/lib/console/automationTake.ts';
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
