// Real pointer input matters here. Programmatic contextmenu events don't
// exercise native sliders, accidental taps on release or touch drags.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { distribution } from './agent-fixtures.mjs';

async function start(t, mobile, sampler = false) {
  const { browser, url, requests } = await distribution(t);
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1512, height: 982 };
  const page = await browser.newPage({ viewport, hasTouch: mobile, isMobile: mobile });
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((r) => !r.startsWith('GET ')),
      [],
    );
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const menu = page.getByRole('dialog', { name: 'Parameter automation' });
  const press = async (name) => button(name)[mobile ? 'tap' : 'click']();
  const activate = async (name) => {
    await menu.getByRole('button', { name, exact: true })[mobile ? 'tap' : 'click']();
    await menu.waitFor({ state: 'hidden' });
  };
  await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
  for (const name of ['Console', 'Add tracks', 'Instrument', ...(sampler ? ['Sampler'] : []), 'Add 1 track', 'Inserts'])
    await press(name);
  const open = () => press('Edit instrument · Instrument 1');
  const select = page.getByRole('combobox', { name: 'Automation parameter · Instrument 1' });
  const session = async () => {
    await press('Open');
    await press('Save session');
    const promise = page.waitForEvent('download');
    await press('Save session');
    const file = await readFile(await (await promise).path());
    const { project } = JSON.parse(file.subarray(12, 12 + file.readUInt32LE(8)));
    return project.tracks[0];
  };
  return { page, open, select, press, menu, activate, session, button };
}

test('right-click, keyboard and disabled controls address the correct lane across dialogs and device cards', async (t) => {
  const { page: p, open, select, press, menu, activate, session } = await start(t, false);
  await open();
  const cut = p.locator('dialog.synth [data-lane-key="synth.cutoff"] .device-dial');
  const original = Number(await cut.getAttribute('aria-valuenow'));
  await cut.click({ button: 'right' });
  await activate('Automate parameter');
  assert.equal(await select.inputValue(), 'synth.cutoff');
  assert.equal(await p.locator('dialog[open]').count(), 0);
  assert.equal(await p.locator('[data-current=true][data-curve="synth.cutoff"]').count(), 1);
  await open();
  assert.ok(await cut.isDisabled());
  const label = p.locator('dialog.synth [data-lane-key="synth.cutoff"] .device-label');
  await label.click({ button: 'right' });
  await activate('Disable automation');
  assert.ok(await cut.isEnabled());
  await p.keyboard.press('Escape');
  const off = await session();
  assert.deepEqual(off.mix.bypassed['synth.cutoff'], [{ time: 0, value: original }]);
  assert.equal(off.mix.curves['synth.cutoff'], undefined);
  await press('Resume automation');
  await select.press('Shift+F10');
  await menu.getByText('Clear curve…').click();
  await activate('Delete all points');
  assert.equal((await session()).mix.curves['synth.cutoff'], undefined);
  await p.keyboard.press('Control+z');
  assert.deepEqual((await session()).mix.curves['synth.cutoff'], off.mix.bypassed['synth.cutoff']);
  const ratio = p.locator('[data-device="compressor"] [data-lane-key="fx.ratio"] input');
  await ratio.click({ button: 'right' });
  await activate('Automate parameter');
  assert.equal(await select.inputValue(), 'fx.ratio');
  await press('Mixer');
  await p.getByLabel('Pan Instrument 1', { exact: true }).press('Shift+F10');
  await activate('Automate parameter');
  assert.equal(await select.inputValue(), 'pan');
  await press('Equalizer · Instrument 1');
  await p.locator('dialog.insert-dialog canvas').click({ button: 'right' });
  const choice = menu.getByRole('combobox');
  const lane = await choice.locator('option').last().getAttribute('value');
  await choice.selectOption(lane);
  await activate('Automate parameter');
  assert.equal(await select.inputValue(), lane);
});

test('holding a slider, selector or button does not apply changes, dragging and double-tap still work', async (t) => {
  const { page: p, open, select, press, menu, activate, session } = await start(t, true);
  const gesture = await hold(p, menu);
  await open();
  const attack = p.locator('dialog.synth [data-lane-key="synth.attack"] input[type=range]');
  const old = await attack.inputValue();
  await gesture(attack);
  await activate('Dismiss automation menu');
  assert.equal(await attack.inputValue(), old);
  await gesture(attack, 25);
  assert.notEqual(await attack.inputValue(), old);
  await attack.tap();
  await attack.tap();
  await p.waitForFunction(
    (v) => document.querySelector('dialog.synth [data-lane-key="synth.attack"] input[type=range]').value === v,
    old,
  );
  const osc = p.locator('dialog.synth [data-lane-key="synth.a"] select');
  await gesture(osc);
  await activate('Automate parameter');
  assert.equal(await select.inputValue(), 'synth.a');
  await press('Mixer');
  await gesture(p.getByRole('button', { name: 'Mute Instrument 1', exact: true }).last());
  await activate('Point at playhead');
  const { mix, mute } = await session();
  assert.equal(mute, false);
  assert.equal(mix.curves.mute[0].value, 0);
});

async function hold(p, menu) {
  const touch = await p.context().newCDPSession(p);
  const gesture = async (target, drag = 0) => {
    await target.scrollIntoViewIfNeeded();
    const rect = await target.boundingBox();
    const x = rect.x + rect.width * 0.58,
      y = rect.y + rect.height / 2;
    const send = (type, dx = 0) =>
      touch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }] });
    await send('touchStart');
    await send('touchMove', 1);
    if (drag) await send('touchMove', drag);
    else await menu.waitFor();
    await send('touchEnd');
    if (!drag) {
      await menu.waitFor();
      const box = await menu.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 391 && box.y >= 0 && box.y + box.height <= 845);
    }
  };
  return gesture;
}

test('a touch user can automate MIDI devices, sampler switches and individual pads, then play and save', async (t) => {
  const { page, select, menu, press, button, activate, session } = await start(t, true, true);
  const gesture = await hold(page, menu);
  const picked = [];
  const add = async (key, suffix = '', reveal = true) => {
    const target = page.locator('dialog[open] [data-lane-key="' + key + '"]' + suffix).first();
    await target.waitFor({ state: 'visible' });
    await target.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }));
    await gesture(target);
    await activate(reveal ? 'Automate parameter' : 'Point at playhead');
    if (reveal) assert.equal(await select.inputValue(), key);
    picked.push(key);
  };
  for (const [name, key, part] of [
    ['Step sequencer', 'midi.sequence.mode', ' select'],
    ['Sparks', 'midi.melody.temperature', ' .device-dial'],
    ['Chord generator', 'midi.progression.strum', ' .device-dial'],
  ]) {
    await press('Add ' + name);
    await press('Open ' + name);
    if (name === 'Chord generator') await press('Progression');
    await add(key, part);
  }
  await press('Open Sampler');
  await add('sampler.reverse', '', false);
  await add('sampler.trigger', ' select', false);
  await page.locator('dialog[open]').last().getByRole('button', { name: 'Slices', exact: true }).tap();
  if (await button('Pad settings').count()) await press('Pad settings');
  await add('sampler.pad.1.gain', ' .device-dial');
  await press('Open Sampler');
  await add('sampler.filter', ' select');
  await press('Play');
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]')?.value) > 0.2);
  await press('Stop');
  const { mix } = await session();
  for (const k of picked) assert.equal(mix.curves[k]?.length, 1, k);
  assert.equal(mix.curves['sampler.reverse'][0].value, 0);
});

test('edit a captured point in place, cancel invalid choices, and replace a point with one undo step', async (t) => {
  const { page, menu, open, activate, press, session } = await start(t, false);
  await open();
  const value = menu.getByLabel('Automation point value');
  const edit = async () => {
    await page.locator('dialog.synth [data-lane-key="synth.cutoff"] .device-label').click({ button: 'right' });
    await press('Edit point value');
  };
  await edit();
  await value.fill('90000');
  await press('Set point');
  assert.equal(await value.evaluate((el) => el.validity.rangeOverflow), true);
  await value.fill('451.5');
  await activate('Set point');
  const dial = page.locator('dialog.synth [data-lane-key="synth.cutoff"] .device-dial');
  assert.equal(Number(await dial.getAttribute('aria-valuenow')), 451.5);
  await edit();
  await value.fill('810');
  await menu.getByRole('button', { name: 'Cancel' }).click();
  await activate('Dismiss automation menu');
  assert.equal(Number(await dial.getAttribute('aria-valuenow')), 451.5);
  await edit();
  await value.fill('952');
  await value.press('Enter');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(Number(await dial.getAttribute('aria-valuenow')), 952);
  await page.keyboard.press('Escape');
  assert.deepEqual((await session()).mix.curves['synth.cutoff'], [{ time: 0, value: 952 }]);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await session()).mix.curves['synth.cutoff'], [{ time: 0, value: 451.5 }]);
});

test('hold a choice and save a discrete point on a phone, keeping the device open', async (t) => {
  const { page, menu, open, press, activate, session } = await start(t, true);
  const gesture = await hold(page, menu);
  await open();
  const oscillator = page.locator('dialog.synth [data-lane-key="synth.a"] select');
  await gesture(oscillator);
  await press('Edit point value');
  const value = menu.getByLabel('Automation point value');
  const index = (await value.inputValue()) === '0' ? 1 : 0;
  const choice = await value.locator('option').nth(index).innerText();
  await value.selectOption(String(index));
  await activate('Set point');
  assert.equal(await oscillator.inputValue(), choice);
  await page.keyboard.press('Escape');
  assert.deepEqual((await session()).mix.curves['synth.a'], [{ time: 0, value: index }]);
});

test('numeric point entry stays in the visible viewport while a phone keyboard opens and pans', async (t) => {
  const { page, menu, open, press, activate, session } = await start(t, true);
  const gesture = await hold(page, menu);
  await open();
  const dial = page.locator('dialog.synth [data-lane-key="synth.cutoff"] .device-dial');
  await gesture(dial);
  await press('Edit point value');
  const value = menu.getByLabel('Automation point value');
  await value.fill('427.5');
  // Headless Chromium has no on-screen keyboard. Simulate the resize
  // followed by an independent pan with an unchanged layout viewport.
  const keyboard = async (offsetTop, height, event) => {
    await page.evaluate(
      ({ offsetTop, height, event }) => {
        Object.defineProperties(visualViewport, {
          offsetTop: { configurable: true, value: offsetTop },
          height: { configurable: true, value: height },
        });
        visualViewport.dispatchEvent(new Event(event));
      },
      { offsetTop, height, event },
    );
    const box = await menu.boundingBox();
    assert.ok(box.y >= offsetTop + 7 && box.y + box.height <= offsetTop + height - 7, JSON.stringify(box));
    assert.equal(await value.evaluate((el) => document.activeElement === el), true);
  };
  await keyboard(0, 307, 'resize');
  await keyboard(134, 307, 'scroll');
  await keyboard(0, 844, 'resize');
  await activate('Set point');
  await page.keyboard.press('Escape');
  assert.deepEqual((await session()).mix.curves['synth.cutoff'], [{ time: 0, value: 427.5 }]);
});

test('wheel offsets can be written by touch or opened by right-click without changing the live MIDI wheel', async (t) => {
  const { page, open, menu, press, activate, select, session } = await start(t, true);
  const gesture = await hold(page, menu);
  await open();
  const mod = page.getByRole('slider', { name: 'Modulation wheel', exact: true });
  await mod.press('PageUp');
  assert.equal(await mod.getAttribute('aria-valuenow'), '10');
  await gesture(mod);
  await press('Edit point value');
  await menu.getByLabel('Automation point value').fill('32');
  await activate('Set point');
  assert.equal(await mod.getAttribute('aria-valuenow'), '10');
  await mod.locator('.synth-wheel-rail i').waitFor({ state: 'attached' });
  await page.getByRole('slider', { name: 'Pitch wheel', exact: true }).click({ button: 'right' });
  await activate('Automate parameter');
  assert.equal(await select.inputValue(), 'synth.bendOffset');
  const { mix } = await session();
  assert.deepEqual(mix.curves['synth.bendOffset'], [{ time: 0, value: 0 }]);
  assert.deepEqual(mix.curves['synth.modOffset'], [{ time: 0, value: 32 }]);
});
