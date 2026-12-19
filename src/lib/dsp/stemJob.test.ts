import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { separate, type Progress } from '../stems/job';
import { PcmAudio } from './pcm';
import { preferredModel, touchDevice } from '../stems/mix';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const source = PcmAudio.fromChannels([new Float32Array(48000 * 14)], 48000);

function workers(t: TestContext, setup: (worker: MockWorker, threads: number) => void, autoListen = true) {
  const created: MockWorker[] = [];
  class Worker extends MockWorker {
    constructor() {
      super(setup);
      created.push(this);
      if (autoListen) queueMicrotask(() => this.onmessage?.({ data: { listening: true } }));
    }
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const env = {
    self: globalThis,
    window: globalThis,
    navigator: { hardwareConcurrency: 4 },
    matchMedia: () => ({ matches: true }),
    Worker,
  };
  for (const [key, value] of Object.entries(env)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return created;
}

class MockWorker {
  terminated = false;
  onmessage: ({ data }: { data: unknown }) => void;
  constructor(readonly setup: (worker: MockWorker, threads: number) => void) {}
  postMessage({ type, threads, segment }) {
    if (type === 'start') this.setup(this, threads);
    else
      this.send({
        pieces: [{ ...segment, samples: [0, 1, 2].map(() => new Float32Array(segment.to - segment.from)) }],
      });
  }
  send(data: unknown) {
    this.onmessage({ data });
  }
  terminate() {
    this.terminated = true;
  }
}

test('stalled parallel startup is retried once on one core and cannot publish stale progress', async (t) => {
  const updates: Progress[] = [];
  const group = workers(t, (w, n) => {
    if (n === 1) w.send({ ready: true });
  });
  const pending = separate(source, 'lite', [], new AbortController().signal, (p) => updates.push(p));
  await flush();
  assert.equal(group.length, 3);
  t.mock.timers.tick(14000);
  const result = await pending;
  assert.equal(group.length, 4);
  assert.equal(result.tracks.length, 3);
  assert.ok(result.tracks.every((t) => t.length === source.length));
  assert.ok(updates.some((p) => p.stage === 'Retrying on one core'));
  assert.ok(group.every((w) => w.terminated && !w.onmessage));
  const n = updates.length;
  t.mock.timers.tick(120000);
  assert.equal(updates.length, n);
});

test('worker script failure has a finite deadline, even if no worker ever sends a message', async (t) => {
  const group = workers(t, () => {}, false);
  const pending = separate(source, 'lite', [], new AbortController().signal, () => {});
  await flush();
  t.mock.timers.tick(14000);
  await flush();
  t.mock.timers.tick(40000);
  await assert.rejects(pending, /stopped responding/);
  assert.ok(group.every((w) => w.terminated && !w.onmessage));
});

test('cancel during startup terminates every worker without retrying', async (t) => {
  const group = workers(t, () => {});
  const control = new AbortController();
  const pending = separate(source, 'lite', [], control.signal, () => {});
  await flush();
  control.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(group.length, 3);
  assert.ok(group.every((w) => w.terminated && !w.onmessage));
});

test('mobile, low-bandwidth and constrained devices default to Lite, including desktop-mode iPad', (t) => {
  const desktop = { hardwareConcurrency: 8, deviceMemory: 8 };
  assert.equal(preferredModel(desktop, false), 'umx');
  assert.equal(preferredModel(desktop, true), 'lite');
  for (const hint of [
    { hardwareConcurrency: 2 },
    { deviceMemory: 2 },
    { connection: { saveData: true } },
    { connection: { effectiveType: '3g' } },
    { connection: { downlink: 3 } },
  ])
    assert.equal(preferredModel({ ...desktop, ...hint }, false), 'lite');

  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { maxTouchPoints: 5, platform: 'MacIntel' },
  });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
  assert.equal(touchDevice(), true);
});

test('a delayed worker installs its receiver before model transfer, without restarting', async (t) => {
  let starts = 0;
  const group = workers(
    t,
    (w) => {
      starts++;
      w.send({ ready: true });
    },
    false,
  );
  const pending = separate(source, 'lite', [], new AbortController().signal, () => {});
  await flush();
  assert.equal(group.length, 3);
  t.mock.timers.tick(13000);
  assert.equal(starts, 0);
  for (const w of group) w.send({ listening: true });
  assert.equal((await pending).tracks.length, 3);
  assert.equal(starts, 3);
  assert.equal(group.length, 3);
  assert.ok(group.every((w) => w.terminated));
});
