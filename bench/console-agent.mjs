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
