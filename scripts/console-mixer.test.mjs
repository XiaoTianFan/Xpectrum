// Drive the production worklet, pointer handlers and session writer together.
// Each variant runs the same edit and checks the saved strip, not just its UI.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { distribution, wav } from './agent-fixtures.mjs';

async function mount(t, touch) {
  const { browser, url, requests } = await distribution(t);
  const viewport = touch ? { width: 390, height: 844 } : { width: 1100, height: 806 };
  const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => d.accept());
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((q) => !q.startsWith('GET ')),
      [],
    );
  });
  const press = (name, root = page) => root.getByRole('button', { name, exact: true })[touch ? 'tap' : 'click']();
  const entry = async (name, value) => {
    const field = page.getByRole('spinbutton', { name, exact: true });
    await field.fill(String(value));
    await field.press('Enter');
  };
  await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
  await press('Open');
  const pick = page.waitForEvent('filechooser');
  await press('Open files');
  const names = ['Voice', 'Drums', 'Bass', 'Guitar', 'Strings', 'Synth', 'Keys', 'Backing vocals'];
  const files = names.slice(0, touch ? 4 : 8).map((name, i) => ({
    name: name + '.wav',
    mimeType: 'audio/wav',
    buffer: wav(i ? 2 : 30),
  }));
  await (await pick).setFiles(files);
  await page.getByRole('button', { name: 'Open another', exact: true }).waitFor();
  await press('Console');
  await page
    .locator('.audio-clip')
    .nth(files.length - 1)
    .waitFor();
  const rack = page.locator('.mixer-scroll');
  const channel = page.locator('[aria-label="Voice channel"]');
  const panel = page.locator('.insert-dialog');
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  async function drag(x, y, dx, dy) {
    if (!touch) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 10 });
      await page.mouse.up();
      return;
    }
    const send = (type, x, y) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await send('touchStart', x, y);
    for (let i = 1; i <= 8; i++) await send('touchMove', x + (dx * i) / 8, y + (dy * i) / 8);
    // Release at rest so the inertial tail cannot affect the next gesture.
    await page.waitForTimeout(130);
    await send('touchEnd');
  }
  return { page, press, entry, rack, channel, panel, drag };
}

async function assertSingleAxis({ page, rack, press, drag }, touch) {
  const position = () => rack.evaluate((el) => [el.scrollLeft, el.scrollTop]);
  const [dx, dy] = await rack.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
  assert.ok(dx > 0 && dy > 0);
  await rack.evaluate((el) => el.scrollTo(0, 0));
  const box = await rack.boundingBox();
  const x = box.x + 221,
    y = box.y + 165;
  if (touch) await drag(x, y, -98, -30);
  else {
    await page.mouse.move(x, y);
    await page.mouse.wheel(110, 52);
  }
  await page.waitForFunction(() => document.querySelector('.mixer-scroll').scrollLeft > 0);
  assert.equal((await position())[1], 0);
  await rack.evaluate((el) => (el.scrollLeft = 0));
  if (touch) await drag(x, y, -36, -107);
  else {
    // Separate the two trackpad gestures.
    await page.waitForTimeout(180);
    await page.mouse.wheel(42, 104);
  }
  await page.waitForFunction(() => document.querySelector('.mixer-scroll').scrollTop > 0);
  assert.equal((await position())[0], 0);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await rack.evaluate((el) => (el.scrollTop = 0));
  await press('Jump to faders');
  assert.deepEqual(await position(), [0, dy]);
  await press('Jump to inserts');
  assert.deepEqual(await position(), [0, 0]);
}

async function savedChannel({ page, press }) {
  await press('Open another');
  await press('Save session');
  const pending = page.waitForEvent('download');
  await press('Save session');
  const bytes = await readFile(await (await pending).path());
  const end = 12 + bytes.readUInt32LE(8);
  return JSON.parse(bytes.subarray(12, end)).project.tracks.find((t) => t.name === 'Voice');
}

for (const touch of [false, true]) {
  test(
    'Console insert order, live meters, sends and scrolling · ' + (touch ? 'phone touch' : 'desktop mouse'),
    async (t) => {
      const ctx = await mount(t, touch);
      const { page, rack, channel, panel, entry, press, drag } = ctx;
      await assertSingleAxis(ctx, touch);
      const slots = channel.locator('.slot-open');
      const grip = await channel.locator('.slot-grip').first().boundingBox();
      await drag(grip.x + grip.width / 2, grip.y + grip.height / 2, 0, grip.height * 2);
      assert.deepEqual(await slots.allTextContents(), ['Compressor', 'Delay', 'Equalizer', 'Reverb', 'Resonator']);
      await press('Inserts · Voice');
      await press('Move Equalizer earlier');
      // Drag the lowest mode up one octave on the log axis. The preset
      // loaded during playback below should replace this pitch on save.
      await press('Ring', panel);
      const modes = panel.locator('.insert-chart canvas');
      await modes.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.querySelector('.insert-chart canvas')?.width > 64);
      const base = await modes.boundingBox();
      const dx = ((base.width - 64) * Math.log(2)) / Math.log(1000);
      await drag(base.x + 32 + dx * Math.log2(220 / 20), base.y + base.height / 2, dx, 0);
      const pitch = +(await panel.getByRole('spinbutton', { name: 'Pitch value' }).inputValue());
      assert.ok(Math.abs(pitch - 440) < 18, 'Resonator drag landed at ' + pitch + ' Hz');
      await press('EQ', panel);
      await entry('Low cut value', 245);
      const low = panel.getByRole('slider', { name: 'Low cut', exact: true });
      assert.equal(await low.inputValue(), '245');
      if (touch) {
        await low.tap();
        await low.tap();
      } else await low.dblclick();
      await page.waitForFunction(() => document.querySelector('[aria-label="Low cut value"]').value === '0');
      await press('Mid', panel);
      const graph = await panel.locator('canvas').boundingBox();
      const hz = (freq) => 32 + ((graph.width - 64) * Math.log(freq / 20)) / Math.log(1000);
      const center = 14 + (graph.height - 39) / 2;
      await drag(graph.x + hz(1200), graph.y + center, hz(440) - hz(1200), -(graph.height - 39) / 4);
      const gain = +(await panel.getByRole('spinbutton', { name: 'Gain value' }).inputValue());
      assert.ok(gain > 7 && gain < 11);
      await press('Play mix');
      await page.waitForFunction(() => {
        const { peakIn, peakOut } = document.querySelector('.insert-chart canvas').dataset;
        return Number(peakIn) > 0.08 && Number(peakOut) > Number(peakIn) * 1.5;
      });
      // Bypass should make pre and post equal at the actual EQ slot.
      await press('Bypass', panel);
      await page.waitForFunction(() => {
        const { active, peakIn, peakOut } = document.querySelector('.insert-chart canvas').dataset;
        return active === 'false' && Number(peakIn) > 0.08 && peakIn === peakOut;
      });
      await press('Bypassed', panel);
      await press('Comp', panel);
      await press('Vocal', panel);
      await page.waitForFunction(() => Number(document.querySelector('.reduction b')?.textContent) > 1);
      for (const [slot, preset] of [
        ['Reverb', 'Hall'],
        ['Delay', 'Slap'],
        ['Ring', 'Hollow wood'],
      ]) {
        await press(slot, panel);
        await press(preset, panel);
        await page.waitForFunction(() => Number(document.querySelector('.insert-chart canvas').dataset.peakOut) > 0.01);
        assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      }
      await press('Done', panel);
      assert.deepEqual(await slots.allTextContents(), ['Compressor', 'Equalizer', 'Delay', 'Reverb', 'Resonator']);
      await press('Jump to faders');
      await page.waitForFunction(() => Number.isFinite(Number(document.querySelector('.strip-meters output').value)));
      await press('Pause');
      await press('Jump to inserts');
      await channel.getByRole('combobox', { name: 'Add send · Voice' }).selectOption('new');
      assert.equal(await page.locator('dialog[open]').count(), 0);
      await press('Sends · Voice');
      await entry('Send level value', -17.5);
      await press('Done');
      await press('Pre-fader send 1 · Voice');
      await channel.getByRole('slider', { name: /Send to/ }).press('ArrowRight');
      assert.equal(await channel.locator('.send-value').innerText(), '-17.4');
      await press('Channel settings · Voice');
      assert.equal(await page.locator('.channel-sections').getByText('Inserts').count(), 0);
      await press('Done');
      assert.equal(await page.getByRole('button', { name: /Compact mixer|Wide mixer/ }).count(), 0);
      assert.ok(await channel.evaluate((el) => el.offsetWidth <= 140));
      await press('Expand mixer');
      await page.setViewportSize(touch ? { width: 360, height: 600 } : { width: 925, height: 516 });
      await page.waitForFunction(() => document.querySelector('.mixer-scroll.studio-rack')?.clientHeight < 450);
      const bounds = await rack.locator('.channel-strip').evaluateAll((list) =>
        list.map((el) => ({
          height: el.clientHeight,
          width: el.offsetWidth,
          overflow: el.scrollHeight - el.clientHeight,
          fader: el.querySelector('.fader-area').offsetHeight,
          clipped: [...el.querySelectorAll('.slot-open')].some((b) => b.scrollWidth > b.clientWidth + 1),
        })),
      );
      assert.equal(new Set(bounds.map((m) => m.height)).size, 1);
      for (const m of bounds)
        assert.ok(m.width <= 140 && m.overflow <= 1 && m.fader >= 120 && !m.clipped, JSON.stringify(m));
      const source = await savedChannel(ctx);
      assert.deepEqual(source.mix.fx.order, ['compressor', 'eq', 'echo', 'reverb', 'resonator']);
      assert.equal(source.mix.fx.mid, gain);
      assert.equal(source.mix.fx.ratio, 3);
      assert.equal(source.mix.fx.room, 24);
      assert.equal(source.mix.fx.tuneHz, 146.8);
      assert.equal(source.mix.fx.resonance, 43);
      assert.equal(source.mix.fx.delayMs, 93);
      assert.equal(source.sends[0].gain, -17.4);
      assert.equal(source.sends[0].pre, true);
    },
  );
}
