import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PcmAudio } from '../dsp/pcm';
import { MeterEngine } from './engine';
import type { Request, Response } from './analyzer.worker';

test('a delayed worker has a bounded queue without losing samples, and stale replies cannot overwrite a reset', t => {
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
  const engine = new MeterEngine();
  const count = 1920 * 75 + 17;
  const pcm = PcmAudio.fromChannels([Float32Array.from({ length: count }, (_, i) => i)], 48000);
  let last = 0;
  const remove = engine.observe(frame => { last = frame?.seconds || 0; });
  engine.configure(['levels']);
  for (let start = 0; start < count; start += 1920) engine.play(pcm, start, Math.min(count, start + 1920));
  assert.equal(pending.length, 6);

  let read = 0;
  function respond(request: Request, seconds: number) {
    const { id, samples, generation, rate } = request;
    reply({ data: { id, generation, samples, readings: { rate, seconds, mono: true } } });
  }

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
  assert.ok(terminated);
});
