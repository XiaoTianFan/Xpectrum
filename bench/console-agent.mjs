// Time a warm page-local API call through to the audio MessagePort. This
// excludes the device queue, the next render quantum and the audio ramp.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { wav } from '../scripts/agent-fixtures.mjs';

const { distribution } = await import(
  pathToFileURL(resolve(process.env.XPECTRUM_BASE || '.', 'scripts/agent-fixtures.mjs'))
);
test('offline agent · edit three points in a running 50,000-point lane', async (t) => {
  const { browser, requests, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 1420, height: 940 } });
  // This test instruments the MessagePort fallback. The linked test below
  // leaves isolation enabled and exercises the shared queue.
  await page.addInitScript(() => Object.defineProperty(window, 'crossOriginIsolated', { value: false }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + '/agent/');
  assert.equal((await page.evaluate(() => xpectrum.ready)).offline, true);
  await page.context().setOffline(true);
  requests.length = 0;
  const result = await page.evaluate(async (base64) => {
    const call = (name, args) => xpectrum.call(name, args);
    await call('open', { files: [{ name: 'Probe.wav', base64 }] });
    const track = '#1';
    await call('console_view', { track, pane: 'mixer', layout: 'mixer' });
    const edit = (...operations) => call('console_edit', { mode: 'apply', operations });
    const lane = { op: 'automation', track, key: 'gain' };
    await edit(
      { op: 'project', loop: true, range: { start: 0, end: 5 } },
      { ...lane, points: Array.from({ length: 50000 }, (_, i) => ({ time: i / 10000, value: 0 })) },
    );

    let nodes = 0;
    const packets = [];
    const Node = AudioWorkletNode;
    window.AudioWorkletNode = class extends Node {
      constructor(...args) {
        super(...args);
        if (args[1] !== 'xpectrum-console') return;
        nodes++;
        const send = this.port.postMessage.bind(this.port);
        this.port.postMessage = (m, ...rest) => {
          if (m.type === 'mix') {
            const at = performance.now();
            const patch = m.plan.channels[0]?.patches?.gain;
            packets.push({ at, start: patch?.start, size: patch?.values.length });
          }
          return send(m, ...rest);
        };
      }
    };
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const reads = [];
    for (let i = 0; i < 70; i++) {
      const then = performance.now();
      await call('console_state');
      reads.push(performance.now() - then);
    }
    await call('console_transport', { action: 'play' });
    const costs = [];
    for (let i = 0; i < 42; i++) {
      await frame();
      const points = [25000, 25001, 25002].map((k) => ({ time: k / 10000, value: i % 2 ? -3 : -6 }));
      const then = performance.now();
      await edit({ ...lane, mode: 'merge', points });
      const packet = packets[i];
      if (packet?.start !== 25000 || packet.size !== 3)
        throw Error('Unexpected audio update ' + JSON.stringify(packet));
      costs.push(packet.at - then);
    }
    await call('console_transport', { action: 'stop' });
    const control = await call('console_parameters', { track, key: 'gain', at: 2.5001 });
    return {
      nodes,
      packets: packets.length,
      control: control.controls[0],
      costs: costs.slice(6),
      reads: reads.slice(10),
    };
  }, wav(6, 0.1).toString('base64'));

  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  assert.equal(result.control.count, 50000);
  assert.equal(result.control.lane, -3);
  assert.equal(result.nodes, 1);
  assert.equal(result.packets, 42);
  function stats(times) {
    times.sort((a, b) => a - b);
    const n = times.length;
    const median = (times[n / 2 - 1] + times[n / 2]) / 2;
    return { median: +median.toFixed(4), p95: +times[Math.ceil(n * 0.95) - 1].toFixed(4) };
  }
  t.diagnostic(
    JSON.stringify({ chromium: browser.version(), readMs: stats(result.reads), sendMs: stats(result.costs) }),
  );
});

// A linked gesture over a maximum-size pad map. Only a subset of controls
// moves. Keep the test inside the page so transport IPC and client thinking
// time are never confused with dispatch cost.
test('offline agent · repeated live changes on a 64-pad sampler and master', async (t) => {
  const { browser, requests, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.goto(url + '/agent/');
  await page.evaluate(() => xpectrum.ready);
  await page.context().setOffline(true);
  requests.length = 0;
  const result = await page.evaluate(
    async (base64) => {
      const api = window.xpectrum;
      let fallback = 0,
        queue;
      const Node = AudioWorkletNode;
      window.AudioWorkletNode = class extends Node {
        constructor(...args) {
          super(...args);
          if (args[1] !== 'xpectrum-console') return;
          const post = this.port.postMessage.bind(this.port);
          this.port.postMessage = (command, ...rest) => {
            if (command.type === 'load') queue = command.controls;
            if (command.type === 'mix') fallback++;
            return post(command, ...rest);
          };
        }
      };
      await api.call('open', { files: [{ name: 'Levels.wav', base64 }] });
      const session = await api.call('console_edit', {
        mode: 'apply',
        operations: [
          { op: 'add', kind: 'instrument', instrument: 'sampler', alias: 'keys' },
          { op: 'sample', track: '@keys', mode: 'slices', slice: { method: 'equal', count: 64, snap: false } },
          { op: 'project', loop: true, range: { start: 0, end: 6 } },
        ],
      });
      const track = session.aliases.keys;
      const input = (n) => [
        {
          track,
          values: [
            { key: 'sampler.pad.64.pan', value: n },
            { key: 'sampler.pad.1.pan', value: -n },
          ],
        },
        { track: 'master', values: [{ key: 'pan', value: n }] },
      ];
      const call = (action, fields = {}) => api.call('console_transport', { action, ...fields });
      await api.call('console_view', { track, pane: 'mixer' });
      await call('mode', {
        modes: [
          { track, automationMode: 'touch' },
          { track: 'master', automationMode: 'latch' },
        ],
      });
      const { transport } = await call('play');
      const { gestureId } = await call('begin', { moves: input(5) });
      const windows = [];
      const count = 12;
      for (let i = 0; i < 45; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const start = performance.now();
        for (let j = 0; j < count; j++)
          await call('move', {
            gestureId,
            ifPlaybackId: transport.playbackId,
            moves: input(((i * count + j) % 170) - 85),
          });
        windows.push((performance.now() - start) / count);
      }
      const polls = [];
      const channels = input(0).map(({ track, values }) => ({ track, keys: values.map((v) => v.key) }));
      let monitor;
      // Time polling separately from writes. No per-point history or
      // instrument description needs to cross the agent interface.
      for (let i = 0; i < 35; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const start = performance.now();
        for (let j = 0; j < count; j++)
          monitor = await api.call('console_monitor', { channels, ifPlaybackId: transport.playbackId });
        polls.push((performance.now() - start) / count);
      }
      await call('release', { gestureId });
      await call('pause');
      const state = await api.call('console_state');
      return {
        shared: !!queue,
        fallback,
        tested: windows.slice(5).sort((a, b) => a - b),
        polls: polls.slice(5).sort((a, b) => a - b),
        effective: monitor.channels.map((c) => c.controls.map((v) => v.current)),
        active: state.tracks.find((t) => t.id === track).activeLanes,
        master: state.tracks.find((t) => t.id === 'master').activeLanes,
      };
    },
    wav(7, 0.2, 12000).toString('base64'),
  );
  assert.deepEqual(requests, []);
  assert.deepEqual(result.active.sort(), ['sampler.pad.1.pan', 'sampler.pad.64.pan']);
  assert.deepEqual(result.master, ['pan']);
  const final = ((45 * 12 - 1) % 170) - 85;
  assert.deepEqual(result.effective, [[final, -final], [final]]);
  const p = result.tested;
  t.diagnostic(
    JSON.stringify({
      units: 'ms per API move in 12-call bursts',
      shared: result.shared,
      portUpdates: result.fallback,
      p50: +p[19].toFixed(4),
      p95: +p[37].toFixed(4),
      monitorMs: { p50: +result.polls[14].toFixed(4), p95: +result.polls[28].toFixed(4) },
    }),
  );
});
