// Exercise real native controls. A synthetic change event cannot test
// simultaneous fingers, input capture, final release, or modal focus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution, wav } from './agent-fixtures.mjs';

async function studio(t, touch = false) {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage({
    viewport: touch ? { width: 960, height: 784 } : { width: 1480, height: 948 },
    hasTouch: touch,
    isMobile: touch,
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(url + '/studio/');
  await page.evaluate(() => xpectrum.ready);
  const call = (name, args = {}) => page.evaluate(([n, a]) => xpectrum.call('console_' + n, a), [name, args]);
  const transport = (action, args) => call('transport', { action, ...args });
  const data = wav(45, 0.125, 16000).toString('base64');
  await page.evaluate(
    (base64) => xpectrum.call('open', { files: ['Vox.wav', 'Lead.wav'].map((name) => ({ name, base64 })) }),
    data,
  );
  await call('view', { track: '#1', layout: 'both', pane: 'mixer' });
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const click = (el) => (touch ? el.tap() : el.click());
  const heads = page.locator('.track-head .automation-mode');
  const strips = page.locator('.channel-strip .automation-mode');
  await heads.first().waitFor();
  const mode = async (i, label, scope = heads) => {
    await click(scope.nth(i));
    const menu = page.getByRole('dialog', { name: 'Track automation' });
    await click(button(label, menu));
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await heads.nth(i).getAttribute('data-automation-mode'), label.toLowerCase());
    assert.equal(await strips.nth(i).getAttribute('data-automation-mode'), label.toLowerCase());
  };
  const later = (seconds) =>
    page.waitForFunction((time) => +document.querySelector('[aria-label="Console position"]')?.value >= time, seconds);
  const position = () => page.locator('[aria-label="Console position"]').evaluate((el) => +el.value);
  const control = async (track, key, at) => (await call('parameters', { track, key, at })).controls[0];
  const writing = async (i, enabled) => {
    assert.equal(await heads.nth(i).getAttribute('data-writing'), String(enabled));
    assert.equal(await strips.nth(i).getAttribute('data-writing'), String(enabled));
  };
  return { page, button, click, call, mode, transport, heads, strips, later, position, control, writing };
}

test('Touch and Latch with the mouse, live curve, Write on master and undo/redo as a group', async (t) => {
  const { page, button, call, mode, transport, heads, strips, later, position, control, writing } = await studio(t);
  await call('edit', {
    mode: 'apply',
    operations: [
      {
        op: 'automation',
        track: 'master',
        key: 'gain',
        points: [
          { time: 0, value: 0 },
          { time: 1, value: -12 },
          { time: 20, value: -3 },
        ],
      },
    ],
  });
  await call('view', { track: '#1', lane: 'gain' });
  await mode(0, 'Latch');
  await mode(1, 'Touch');
  await mode(2, 'Write');
  await button('Play').click();
  await later(0.16);
  await writing(0, false);
  await writing(2, true);
  const slider = page.getByLabel('Fader Vox', { exact: true });
  await slider.scrollIntoViewIfNeeded();
  const b = await slider.boundingBox();
  const x = b.x + b.width / 2;
  await page.mouse.move(x, b.y + 0.2 * b.height);
  await page.mouse.down();
  await page.mouse.move(x, b.y + 0.8 * b.height, { steps: 12 });
  await page.mouse.up();
  await writing(0, true);
  await page.locator('.automation-plot path[data-recording="gain"]').first().waitFor({ state: 'attached' });
  const pan = page.getByLabel('Pan Lead', { exact: true });
  await pan.scrollIntoViewIfNeeded();
  const box = await pan.boundingBox();
  await page.mouse.move(box.x + 15, box.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x - 32, box.y + 15, { steps: 12 });
  await writing(1, true);
  const held = await position();
  await later(held + 0.14);
  await page.mouse.up();
  await later(held + 0.41);
  await writing(0, true);
  await writing(1, false);
  await button('Pause').click();
  for (let i = 0; i < 3; i++) await writing(i, false);
  assert.equal(await heads.nth(2).getAttribute('data-automation-mode'), 'read');
  assert.equal((await control('master', 'gain', 0.3)).current, 0);
  const gain = await control('#1', 'gain', held + 0.18);
  assert.ok(gain.current < -25);
  assert.ok((await control('#2', 'pan', held + 0.07)).current < -30);
  assert.equal((await control('#2', 'pan', held + 0.37)).current, 0);
  await button('Undo · Record automation').click();
  assert.equal((await control('#1', 'gain', held)).count, 0);
  assert.equal((await control('#2', 'pan', held)).count, 0);
  assert.equal((await control('master', 'gain', 1)).current, -12);
  await button('Redo · Record automation').click();
  assert.equal((await control('#1', 'gain', held)).count, gain.count);
  await mode(0, 'Read', strips);
  await transport('play', { at: held });
  await page.waitForFunction(
    () => parseFloat(document.querySelector('[aria-label="Fader Vox"]').getAttribute('aria-valuetext')) < -25,
  );
  await transport('stop');
  assert.equal((await control('#1', 'gain', held)).count, gain.count);
});

test('two fingers write separate Touch faders and pausing during a second grab cannot change the trim', async (t) => {
  const { page, call, transport, later, position, control, mode } = await studio(t, true);
  await call('view', { pane: 'mixer', layout: 'mixer' });
  // The panel is full height here. Use its mode buttons directly.
  const strips = page.locator('.channel-strip .automation-mode');
  const cdp = await page.context().newCDPSession(page);
  const hands = async (type, ...touchPoints) =>
    cdp.send('Input.dispatchTouchEvent', { type: 'touch' + type, touchPoints });
  for (let i = 0; i < 2; i++) {
    await strips.nth(i).tap();
    await page.locator('.mode-menu [data-automation-mode="touch"]').tap();
  }
  const handsAt = [];
  for (const name of ['Vox', 'Lead']) {
    const node = page.getByLabel('Fader ' + name, { exact: true });
    await node.scrollIntoViewIfNeeded();
    const r = await node.boundingBox();
    handsAt.push((fraction) => ({ x: r.x + r.width / 2, y: r.y + fraction * r.height, id: name === 'Vox' ? 1 : 2 }));
  }
  const [a, b] = handsAt;
  await transport('play');
  await later(0.15);
  await hands('Start', a(0.2));
  await hands('Start', a(0.2), b(0.2));
  for (let i = 1; i <= 9; i++) await hands('Move', a(0.2 + i * 0.064), b(0.2 + i * 0.04));
  const time = await position();
  await later(time + 0.11);
  const state = async () => strips.evaluateAll((nodes) => nodes.slice(0, 2).map((el) => el.dataset.writing));
  assert.deepEqual(await state(), ['true', 'true']);
  // Changing just one contact must not alias the other fader.
  await hands('Move', b(0.63));
  await hands('Move', b(0.72));
  await hands('End');
  await later(time + 0.42);
  assert.deepEqual(await state(), ['false', 'false']);
  await transport('pause');
  for (const track of ['#1', '#2']) {
    assert.ok((await control(track, 'gain', time + 0.05)).current < -9);
    assert.equal((await control(track, 'gain', (await position()) + 0.3)).current, 0);
  }
  const start = await position();
  await transport('play');
  await later(start + 0.2);
  await hands('Start', a(0.2));
  await hands('Move', a(0.52));
  await later(start + 0.38);
  assert.equal((await state())[0], 'true');
  await transport('pause');
  const after = await call('state');
  assert.equal(after.history.undo, 'Record automation');
  await hands('Move', a(0.8));
  await hands('End');
  assert.equal((await call('state')).revision, after.revision);

  // The compact switch stays in the title after scrolling to the faders.
  // Tap it after a resize and ensure the peak readout isn't behind it.
  await page.setViewportSize({ width: 390, height: 844 });
  await call('view', { pane: 'mixer', layout: 'both', track: '#1' });
  await page.locator('.strip-title .automation-mode').first().waitFor();
  const rack = page.getByRole('region', { name: 'Mixer', exact: true });
  await rack.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForFunction(() => {
    const bounds = (selector) => document.querySelector(selector).getBoundingClientRect();
    const title = bounds('.strip-title');
    const rack = bounds('.studio-rack');
    return (
      title.top >= rack.top - 1 &&
      title.bottom <= bounds('.strip-meters output').top &&
      bounds('.volume-fader').bottom <= rack.bottom + 1
    );
  });
  await mode(0, 'Latch', strips);
});

test('an automated insert, a send, generator, synth and sample pad record from both strips and device windows', async (t) => {
  const { page, call, transport, later, control, button } = await studio(t);
  const {
    aliases: { s, kit, room },
  } = await call('edit', {
    mode: 'apply',
    operations: [
      { op: 'add', kind: 'instrument', alias: 's', instrument: 'synth' },
      { op: 'add', kind: 'instrument', alias: 'kit', instrument: 'sampler' },
      { op: 'add', kind: 'aux', alias: 'room' },
      { op: 'sample', track: '@kit', mode: 'slices', slice: { method: 'equal', count: 4 } },
      { op: 'device', track: '@s', device: 'sequence', preset: 'pulse' },
      { op: 'device', track: '@s', device: 'sparks', sparks: { part: 'bass', seed: 233 } },
      { op: 'channel', track: '@s', sends: [{ to: '@room', gain: -8 }] },
      ...[
        ['synth.attack', 55],
        ['fx.threshold', -15],
        ['fx.room', 32],
        ['midi.melody.temperature', 87],
        ['midi.sequence.gate', 60],
      ].map(([key, value]) => ({ op: 'automation', track: '@s', key, points: [{ time: 0, value }] })),
    ],
  });
  const view = (track, panel) => call('view', { track, pane: 'inserts', keys: false, layout: 'both', panel });
  await view(s);
  const modal = page.locator('.studio-dialog[open]').last();
  const rack = page.locator('.desk-lower');
  const expected = [];
  async function move(key, root, dx = -20, track = s) {
    const handle = root
      .locator('[data-lane-key="' + key + '"]')
      .locator('.device-dial:visible,input[type=range]:visible')
      .first();
    await handle.scrollIntoViewIfNeeded();
    assert.ok(await handle.isEnabled(), key);
    const b = await handle.boundingBox();
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 7 });
    await page.mouse.up();
    const live = await control(track, key);
    assert.ok(live.writing, key);
    expected.push([track, key]);
  }
  const arm = async (scope) => {
    await scope.locator('.automation-mode').first().click();
    await page.locator('.mode-menu [data-automation-mode="latch"]').click();
  };
  await arm(page.locator('.panel-views'));
  await transport('play');
  await later(0.2);
  await move('synth.attack', rack, 22);
  await move('fx.threshold', rack, -19);
  await move('fx.room', rack, 18);
  await move('midi.melody.temperature', rack, 23);
  await move('midi.sequence.gate', rack, 21);
  await move('send.' + room + '.gain', rack, -17);
  await view(s, 'instrument');
  await move('synth.cutoff', modal, -24);
  await button('Close', modal).click();
  await view(kit, 'instrument');
  await arm(modal);
  await move('sampler.gain', modal, -22, kit);
  if (await button('Pad settings', modal).count()) await button('Pad settings', modal).click();
  await move('sampler.pad.1.pan', modal, -25, kit);
  await button('Close', modal).click();
  await transport('pause');
  assert.equal((await call('state')).history.undo, 'Record automation');
  for (const [track, key] of expected) assert.ok((await control(track, key)).count >= 3, key);
});

test('a live pass reuses a dense original and keeps the new stroke visible after canvas loss', async (t) => {
  const { page, button, mode, call, later, position } = await studio(t);
  const points = Array.from({ length: 12000 }, (_, i) => ({
    time: i * 0.003,
    value: Math.round(30 * Math.sin(i / 82)),
  }));
  await call('edit', { mode: 'apply', operations: [{ op: 'automation', track: '#1', key: 'pan', points }] });
  await call('view', { track: '#1', lane: 'pan' });
  await mode(0, 'Latch');
  const plot = page.locator('.automation-plot').first();
  const base = plot.locator('canvas[data-curve="pan"]');
  const curve = plot.locator('path[data-recording="pan"]');
  await base.waitFor();
  await base.evaluate((el) => {
    const ctx = el.getContext('2d');
    const stroke = ctx.stroke.bind(ctx);
    el.strokes = 0;
    ctx.stroke = (...args) => {
      el.strokes++;
      return stroke(...args);
    };
  });
  await button('Play').click();
  await later(0.22);
  const pan = page.getByLabel('Pan Vox', { exact: true });
  await pan.press('End');
  await curve.waitFor({ state: 'attached' });
  const counters = () => base.evaluate((el) => ({ clip: el.style.clipPath, strokes: el.strokes }));
  const first = await counters();
  assert.ok(first.clip.startsWith('polygon('));
  const at = await position();
  await pan.press('Home');
  await later(at + 0.18);
  const second = await counters();
  assert.notEqual(second.clip, first.clip);
  assert.equal(second.strokes, first.strokes);
  // A lost or evicted canvas falls back to the same SVG as a sparse curve.
  await base.dispatchEvent('contextlost');
  await base.waitFor({ state: 'detached' });
  await plot.locator('svg g[clip-path] path[data-curve="pan"]').waitFor({ state: 'attached' });
  await pan.press('End');
  const resume = await position();
  await later(resume + 0.18);
  await button('Pause').click();
  assert.equal(await curve.count(), 0);
  const saved = await call('parameters', { track: '#1', key: 'pan', at: resume + 0.12 });
  assert.equal(saved.controls[0].current, 100);
  await call('history', { action: 'undo' });
  const prior = await call('parameters', { track: '#1', key: 'pan' });
  assert.equal(prior.total, points.length);
});

test('rapid passes keep one graph and a restart during device suspension waits for it to finish', async (t) => {
  const { page, transport, later, position } = await studio(t);
  await page.evaluate(() => {
    const Base = AudioWorkletNode;
    const timing = (window.timing = { graphs: 0, suspends: 0, overlap: false });
    window.AudioWorkletNode = class extends Base {
      constructor(...params) {
        super(...params);
        if (params[1] !== 'xpectrum-console') return;
        timing.graphs++;
        const ctx = this.context;
        const suspend = ctx.suspend.bind(ctx),
          resume = ctx.resume.bind(ctx);
        ctx.suspend = async () => {
          timing.suspends++;
          await suspend();
          await new Promise((resolve) => {
            timing.settle = () => {
              delete timing.settle;
              resolve();
            };
          });
        };
        ctx.resume = () => {
          if (timing.settle) timing.overlap = true;
          return resume();
        };
      }
    };
  });
  await transport('mode', { track: '#1', automationMode: 'latch' });
  await transport('play');
  await later(0.18);
  await transport('adjust', { track: '#1', values: [{ key: 'pan', value: 37 }] });
  const immediate = await page.evaluate(async () => {
    await xpectrum.call('console_transport', { action: 'stop' });
    await xpectrum.call('console_transport', { action: 'play' });
    return timing.suspends;
  });
  assert.equal(immediate, 0);
  await later(0.24);
  await transport('pause');
  await page.waitForFunction(() => !!timing.settle);
  const held = await position();
  await page.evaluate(() => {
    timing.play = xpectrum.call('console_transport', { action: 'play' });
  });
  await page.locator('.preparing-mix').waitFor();
  const resumed = await page.evaluate(async () => {
    timing.settle();
    const { transport } = await timing.play;
    return {
      phase: transport.phase,
      graphs: timing.graphs,
      overlap: timing.overlap,
      suspends: timing.suspends,
    };
  });
  assert.deepEqual(resumed, { phase: 'playing', graphs: 1, overlap: false, suspends: 1 });
  await later(held + 0.24);
  await transport('stop');
});
