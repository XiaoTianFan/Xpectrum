import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { PlaybackLoop } from '../dsp/playbackLoop';
import { PcmAudio } from '../dsp/pcm';
import { MeterEngine } from './engine';
import type { Request, Response } from './analyzer.worker';
import { defaults } from './settings';

function delayed(t: TestContext) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });

  const pending: Request[] = [];
  let reply: (message: { data: Response }) => void;
  let terminated = false;
  class FakeWorker {
    set onmessage(callback: typeof reply) { reply = callback; }
    terminate() { terminated = true; }
    postMessage(data: Request, transfer: ArrayBuffer[]) {
      pending.push(structuredClone(data, { transfer }));
    }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker });
  function respond(request: Request, seconds: number) {
    const { id, samples, generation, rate } = request;
    reply({ data: { id, generation, samples, readings: { rate, seconds, mono: true } } });
  }
  return { pending, respond, terminated: () => terminated };
}

test('a delayed worker has a bounded queue without losing samples, and stale replies cannot overwrite a reset', t => {
  const { pending, respond, terminated } = delayed(t);
  const engine = new MeterEngine();
  const count = 1920 * 75 + 17;
  const pcm = PcmAudio.fromChannels([Float32Array.from({ length: count }, (_, i) => i)], 48000);
  let last = 0;
  const remove = engine.observe(frame => { last = frame?.seconds || 0; });
  engine.configure(['levels']);
  for (let start = 0; start < count; start += 1920) engine.play(pcm, start, Math.min(count, start + 1920));
  assert.equal(pending.length, 6);

  let read = 0;
  while (pending.length) {
    const request = pending.shift()!;
    const samples = request.samples[0];
    assert.equal(samples[0], read);
    read += samples.length;
    assert.equal(samples.at(-1), read - 1);
    assert.equal(request.end, read === count);
    respond(request, read / 48000);
    assert.ok(pending.length <= 6);
  }
  assert.equal(read, count);
  assert.equal(last, count / 48000);
  engine.play(pcm, 0, 1920);
  assert.equal(last, 0);
  engine.reset();
  respond(pending.shift()!, 0.04);
  assert.equal(last, 0);
  engine.configure([]);
  engine.play(pcm, 0, 1920);
  assert.equal(pending.length, 0);
  remove();
  engine.dispose();
  assert.ok(terminated());
});

test('a local reset splits the backlog on the exact sample, without dropping replies for other meters', t => {
  const { pending, respond } = delayed(t);
  const engine = new MeterEngine();
  const pcm = PcmAudio.fromChannels([Float32Array.from({ length: 24000 }, (_, i) => i)], 48000);
  const levels: number[] = [], vu: number[] = [];
  engine.observe(frame => levels.push(frame?.seconds ?? -1), 'levels');
  engine.observe(frame => vu.push(frame?.seconds ?? -1), 'vu');
  engine.configure(['levels', 'vu']);
  engine.play(pcm, 0, 19001);
  assert.equal(pending.length, 6);
  const settings = structuredClone(defaults);
  settings.levels.channels = 'ms';
  engine.setSettings('levels', settings);
  engine.play(pcm, 19001, 21003);
  engine.resetMeter('vu');
  engine.play(pcm, 21003, pcm.length);

  const updates: number[] = [];
  let count = 0;
  while (pending.length) {
    const request = pending.shift()!;
    const from = request.samples[0][0];
    if (request.settings) updates.push(from);
    if (from === 19001) assert.deepEqual(request.resets, ['levels']);
    else if (from === 21003) assert.deepEqual(request.resets, ['vu']);
    else assert.equal(request.resets, undefined);
    count += request.samples[0].length;
    respond(request, from);
  }
  assert.equal(count, pcm.length);
  assert.deepEqual(levels, [-1, -1, 19001, 20921, 21003, 22923]);
  assert.deepEqual(vu, [-1, -1, 21003, 22923]);
  assert.deepEqual(updates, [0, 6 * 1920]);
  engine.dispose();
});

test('paused remounts and late replies respect only the selected meter reset', t => {
  const { pending, respond } = delayed(t);
  const engine = new MeterEngine();
  engine.configure(['history', 'loudness']);
  let recycled = 0;
  engine.accept([new Float32Array(128)], 48000, () => recycled++);
  engine.resetMeter('history');
  respond(pending.shift()!, 1);
  let history = 0, loudness = 0;
  engine.observe(frame => { history = frame?.seconds ?? -1; }, 'history');
  engine.observe(frame => { loudness = frame?.seconds ?? -1; }, 'loudness');
  assert.equal(history, -1);
  assert.equal(loudness, 1);
  engine.accept([new Float32Array(128)], 48000, () => recycled++);
  assert.deepEqual(pending[0].resets, ['history']);
  respond(pending.shift()!, 2);
  assert.equal(history, 2);
  assert.equal(loudness, 2);
  assert.equal(recycled, 2);
  engine.dispose();
});

test('looping and resuming measure the exact sequence played without resetting on a wrap', t => {
  const { pending, respond } = delayed(t);
  const engine = new MeterEngine();
  const pcm = PcmAudio.fromChannels([Float32Array.from([1, 2, 3, 4, 5])], 48000);
  const loop = new PlaybackLoop(pcm, [
    { id: 'a', type: 'time', startX: 0, endX: .4, startY: 0, endY: 1 },
    { id: 'b', type: 'time', startX: .8, endX: 1, startY: 0, endY: 1 },
  ]);
  engine.configure(['levels']);
  engine.play(loop, 0, 7);
  const before = pending.shift()!;
  assert.deepEqual([...before.samples[0]], [1, 2, 5, 1, 2, 5, 1]);
  respond(before, 7 / 48000);
  engine.play(loop, 1, 5);
  const resumed = pending.shift()!;
  assert.equal(resumed.generation, before.generation);
  assert.deepEqual([...resumed.samples[0]], [2, 5, 1, 2]);
  engine.play(loop, 0, 4);
  assert.notEqual(pending.shift()!.generation, before.generation);
  engine.dispose();
});
