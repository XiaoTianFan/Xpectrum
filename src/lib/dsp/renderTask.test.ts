import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shareRender } from '../processors/renderTask';
import { copyForWorker } from '../processors/transfer';
import { PcmAudio, PAGE_SIZE } from './pcm';
import type { JobProgress } from './pool';

function listener() {
  const controller = new AbortController(),
    progress: number[] = [];
  return {
    signal: controller.signal,
    update: (x: number) => progress.push(x),
    progress,
    abort: () => controller.abort(),
  };
}
function deferredRender() {
  const runs: { job: JobProgress; resolve: (x: Float32Array) => void; reject: (e: Error) => void }[] = [];
  type Settings = { effect: object; selections?: object; inverted?: boolean };
  const request = shareRender<object, Settings, Float32Array>(
    (a, b) => a.effect === b.effect && a.selections === b.selections && a.inverted === b.inverted,
    (_, __, job) =>
      new Promise<Float32Array>((resolve, reject) => {
        runs.push({ job, resolve, reject });
        job.signal.addEventListener('abort', () => reject(job.signal.reason), { once: true });
      }),
  );
  return { runs, request };
}

test('a same-turn handoff from preview to Apply keeps the render and replays progress', async () => {
  const { runs, request } = deferredRender();
  const source = {},
    settings = { effect: {} };
  const preview = listener(),
    apply = listener();
  const p = request(source, settings, preview);
  const check = assert.rejects(p, { name: 'AbortError' });
  await Promise.resolve();
  runs[0].job.update(0.32);
  preview.abort();
  const a = request(source, { ...settings }, apply);
  await check;
  assert.equal(runs.length, 1);
  assert.equal(runs[0].job.signal.aborted, false);
  runs[0].job.update(0.9);
  const pcm = Float32Array.of(0.25);
  runs[0].resolve(pcm);
  assert.equal(await a, pcm);
  assert.deepEqual(preview.progress, [0.32]);
  assert.deepEqual(apply.progress, [0.32, 0.9]);
  assert.equal(await request(source, settings, listener()), pcm);
  assert.equal(runs.length, 1);
});

test('parameter, audio, region and inversion changes never share samples or stale results', async () => {
  const { runs, request } = deferredRender();
  const a = {},
    b = {},
    initial = { effect: {}, selections: [], inverted: false };
  const last = { ...initial, inverted: true };
  const work = [
    request(a, initial, listener()),
    request(b, initial, listener()),
    request(a, { ...initial, effect: {} }, listener()),
    request(a, initial, listener()),
    request(a, { ...initial, selections: [] }, listener()),
    request(a, last, listener()),
  ];
  await Promise.resolve();
  assert.equal(runs.length, 6);
  for (let i = 5; i >= 0; i--) runs[i].resolve(Float32Array.of(i));
  assert.deepEqual(
    (await Promise.all(work)).map((x) => x[0]),
    [0, 1, 2, 3, 4, 5],
  );
  assert.equal((await request(a, last, listener()))[0], 5);
});

test('abandoned work stops, including before dispatch, and failure permits retry', async () => {
  const { runs, request } = deferredRender();
  const source = {},
    settings = { effect: {} };
  const a = listener();
  const p = request(source, settings, a);
  a.abort();
  await assert.rejects(p, { name: 'AbortError' });
  assert.equal(runs.length, 0);
  const b = listener(),
    c = listener();
  const one = request(source, settings, b);
  const two = request(source, settings, c);
  await Promise.resolve();
  b.abort();
  await assert.rejects(one, { name: 'AbortError' });
  assert.equal(runs[0].job.signal.aborted, false);
  c.abort();
  await assert.rejects(two, { name: 'AbortError' });
  assert.equal(runs[0].job.signal.aborted, true);
  const failed = request(source, settings, listener());
  await Promise.resolve();
  runs[1].reject(Error('decoder failed'));
  await assert.rejects(failed, /decoder failed/);
  const retry = request(source, settings, listener());
  await Promise.resolve();
  runs[2].resolve(Float32Array.of(4));
  assert.equal((await retry)[0], 4);
});

test('a large multi-page transfer can be cancelled and never detaches source or undo pages', async () => {
  const plane = Float32Array.from({ length: PAGE_SIZE * 65 + 27 }, (_, i) => i / 1024);
  const pcm = PcmAudio.fromChannels([plane, plane], 48000);
  const source = pcm.withPatches([{ start: PAGE_SIZE - 2, samples: [Float32Array.of(0.1, 0.2, 0.3), null] }]);
  const stop = listener();
  stop.abort();
  await assert.rejects(copyForWorker(source, stop.signal), { name: 'AbortError' });
  const copies = await copyForWorker(source, listener().signal);
  for (const [c, copy] of copies.entries()) {
    assert.deepEqual(copy, source.read(c));
    structuredClone(copy, { transfer: [copy.buffer] });
    assert.equal(copy.length, 0);
    assert.equal(source.read(c).length, plane.length);
  }
  assert.equal(pcm.read(0, PAGE_SIZE, 1)[0], PAGE_SIZE / 1024);
});

test('a shared encoding survives a delayed gain change but yields to a different codec', async () => {
 const signals:AbortSignal[]=[];
 const job=shareRender<object,string,object>((a,b)=>a===b,(_,__,task)=>new Promise((_,reject)=>{
   signals.push(task.signal);
   task.signal.addEventListener('abort',()=>reject(task.signal.reason),{once:true});
 }),true,100);
 const source={}, start=async (codec:string)=>{
   const controller=listener();
   const check=assert.rejects(job(source,codec,controller),{name:'AbortError'});
   await Promise.resolve();
   controller.abort();
   await check;
 };
 await start('opus');
 await new Promise(resolve=>setTimeout(resolve,10));
 await start('opus');
 assert.equal(signals.length,1);
 assert.ok(!signals[0].aborted);
 await start('aac');
 assert.equal(signals.length,2);
 assert.ok(signals[0].aborted);
 await new Promise(resolve=>setTimeout(resolve,130));
 assert.ok(signals[1].aborted);
});
