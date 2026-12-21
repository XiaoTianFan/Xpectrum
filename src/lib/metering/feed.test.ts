import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { MeterFeed, type SettingsMessage, type Snapshot } from './feed';
import { defaults } from './settings';

function pipe(t: TestContext, background = false) {
  const { port1, port2 } = new MessageChannel();
  const frames: Snapshot[] = [];
  const feed = new MeterFeed((frame) => frames.push(structuredClone(frame)));
  const config: SettingsMessage = {
    kind: 'configure',
    id: 1,
    generation: 1,
    settings: defaults,
    enabled: ['levels', 'truePeak', 'loudness', 'history', 'dynamics'],
    background,
  };
  const setup = (overrides: Partial<SettingsMessage> = {}) => feed.command({ ...config, ...overrides });
  setup({ port: port1 });
  t.after(() => {
    feed.command({ kind: 'close' });
    port2.close();
  });
  const packet = async (amplitude: number, n = 1024, end = false, outPort = port2) => {
    const samples = [0, 1].map((c) =>
      Float32Array.from({ length: n }, (_, i) => amplitude * Math.cos(((c + 1) * i * Math.PI) / 8)),
    );
    const recycled = new Promise<Float32Array[]>((resolve) => {
      outPort.onmessage = ({ data }) => resolve(data);
    });
    outPort.postMessage(
      { rate: 48000, samples, end },
      samples.map((p) => p.buffer),
    );
    assert.equal(samples[0].byteLength, 0);
    const out = await recycled;
    assert.equal(out[0].length, n);
    assert.equal(out[1][0], Math.fround(amplitude));
  };
  return {
    packet,
    frames,
    setup,
    ack: () => feed.command({ kind: 'received' }),
    detach: () => feed.command({ kind: 'close' }),
  };
}

test('reopening a device on the same session preserves integrated readings until reset', async (t) => {
  const { packet, frames, ack, setup, detach } = pipe(t, true);
  await packet(1.2);
  detach();
  assert.equal(frames.length, 1);
  ack();
  const { port1, port2 } = new MessageChannel();
  t.after(() => port2.close());
  setup({ id: 2, port: port1, background: false });
  await packet(0.05, 128, false, port2);
  assert.equal(Math.round(frames[1].readings.seconds * 48000), 1152);
  assert.ok(frames[1].readings.truePeak.left.hold > 1);
  ack();
  setup({ generation: 2, id: 3, background: false });
  await packet(0.03, 128, false, port2);
  assert.equal(Math.round(frames[2].readings.seconds * 48000), 128);
  assert.ok(frames[2].readings.truePeak.left.hold < -20);
});

test('a stalled view coalesces display updates but recycles PCM and meters every frame including the last partial block', async (t) => {
  const { packet, frames, ack } = pipe(t);
  for (let i = 0; i < 58; i++) await packet(i === 15 ? 1.2 : 0.15);
  await packet(0.1, 119, true);
  assert.equal(frames.length, 1);
  ack();
  assert.equal(frames.length, 2);
  const last = frames.at(-1).readings;
  assert.equal(Math.round(48000 * last.seconds), 58 * 1024 + 119);
  assert.ok(last.truePeak.left.hold > 1);
  assert.ok(last.dynamics.blocks > 0 && Number.isFinite(last.loudness.integrated));
  ack();
  assert.equal(frames.length, 2);
});

test('background metering retains session history and shows it on opening a paused Console or reaching the end', async (t) => {
  const { packet, frames, ack, setup } = pipe(t, true);
  for (let i = 0; i < 30; i++) await packet(0.5);
  assert.equal(frames.length, 0);
  setup({ id: 2, background: false });
  assert.equal(frames.length, 1);
  assert.equal(Math.round(frames[0].readings.seconds * 48000), 30720);
  ack();
  setup({ id: 3 });
  await packet(0.2);
  assert.equal(frames.length, 1);
  await packet(0.25, 10, true);
  assert.equal(frames.length, 2);
  assert.equal(Math.round(frames[1].readings.seconds * 48000), 31754);
});

test('two adjacent individual resets survive an intervening configuration. Replacing the source discards pending reads', async (t) => {
  const { packet, frames, ack, setup } = pipe(t);
  await packet(1.2);
  ack();
  setup({ id: 2, resets: ['levels'] });
  setup({ id: 3, resets: ['truePeak'] });
  setup({ id: 4 });
  await packet(0.001);
  assert.ok(frames[1].readings.truePeak.left.hold < -40);
  assert.ok(frames[1].readings.left.meanRms < -58);
  assert.equal(frames[1].id, 4);
  await packet(1);
  setup({ generation: 2, id: 5 });
  ack();
  assert.equal(frames.length, 2);
  await packet(0.003);
  assert.equal(frames[2].generation, 2);
  assert.equal(Math.round(frames[2].readings.seconds * 48000), 1024);
});
