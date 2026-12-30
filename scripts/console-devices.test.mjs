// Exercise horizontal devices against the production audio worklet and
// verify that the mixer, detailed editors and saved file share the chain.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { distribution, wav } from './agent-fixtures.mjs';

async function setup(t, touch) {
  const { browser, url, requests } = await distribution(t);
  const viewport = touch ? { width: 390, height: 844 } : { width: 1090, height: 850 };
  const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => d.accept());
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((r) => !r.startsWith('GET ')),
      [],
    );
  });
  const activate = (el) => el[touch ? 'tap' : 'click']();
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const press = (name, root) => activate(button(name, root));
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  async function drag(target, dx, dy) {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    if (!touch) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 10 });
      await page.mouse.up();
      return;
    }
    const send = (type, f = 0) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx * f, y: y + dy * f }],
      });
    await send('touchStart');
    for (let n = 1; n <= 10; n++) await send('touchMove', n / 10);
    await page.waitForTimeout(130);
    await send('touchEnd');
  }
  await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
  await press('Open');
  const choice = page.waitForEvent('filechooser');
  await press('Open files');
  await (await choice).setFiles([{ name: 'Voice.wav', mimeType: 'audio/wav', buffer: wav(30) }]);
  await button('Open another').waitFor();
  await press('Console');
  await page.locator('.audio-clip').first().waitFor();
  await press('Inserts');
  const lane = page.getByRole('region', { name: 'Inserts', exact: true });
  const channel = page.getByRole('combobox', { name: 'Insert channel' });
  await lane.waitFor();
  await channel.selectOption({ label: 'Voice' });
  const order = () => lane.locator('.chain-insert').evaluateAll((list) => list.map((el) => el.dataset.device));
  const knob = (name) => lane.getByRole('slider', { name, exact: true });
  const value = async (name) => +(await knob(name).getAttribute('aria-valuenow'));
  const edit = async (name, v) => {
    const input = lane.getByRole('spinbutton', { name: name + ' value', exact: true });
    await input.fill(String(v));
    await input.press('Enter');
    assert.equal(await value(name), v);
  };
  return { page, lane, press, button, drag, channel, order, knob, value, edit };
}

async function moveCards(ctx, touch) {
  const { lane, page, order, press, drag } = ctx;
  const original = ['eq', 'compressor', 'echo', 'reverb', 'resonator'];
  assert.deepEqual(await order(), original);
  assert.ok(await lane.evaluate((el) => el.scrollWidth > el.clientWidth));
  const plot = lane.locator('.device-plot').first();
  if (touch) await drag(plot, -82, 0);
  else {
    await plot.hover();
    await page.mouse.wheel(0, 123);
  }
  await page.waitForFunction(() => document.querySelector('.device-lane').scrollLeft > 0);
  await lane.press('End');
  await page.waitForFunction(() => {
    const el = document.querySelector('.device-lane');
    return el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
  });
  await lane.press('Home');
  assert.equal(await lane.evaluate((el) => el.scrollLeft), 0);
  const grip = lane.locator('[data-device="compressor"] .device-grip');
  await grip.press('ArrowLeft');
  assert.deepEqual(await order(), ['compressor', 'eq', 'echo', 'reverb', 'resonator']);
  await grip.press('ArrowRight');
  assert.deepEqual(await order(), original);
  // Begin with the entire compressor in view even on a narrow phone.
  await lane.evaluate((el) => (el.scrollLeft = el.querySelector('[data-device="compressor"]').offsetLeft - 8));
  await drag(grip, -141, 0);
  assert.deepEqual(await order(), ['compressor', 'eq', 'echo', 'reverb', 'resonator']);
  await page.locator('.desk-toolbar [aria-label^="Undo"]').click();
  assert.deepEqual(await order(), original);
  await lane.press('Home');
  await press('Move Equalizer · Position 1 of 5', lane);
  await press('Move later');
  await page.waitForFunction(() => {
    const card = document.querySelector('.device-lane [data-device="eq"]');
    return card.contains(document.activeElement) && card.getBoundingClientRect().right <= innerWidth;
  });
  assert.deepEqual(await order(), ['compressor', 'eq', 'echo', 'reverb', 'resonator']);
}

async function audition(ctx, touch) {
  const { lane, page, press, drag, knob, value, edit } = ctx;
  const mid = 'Equalizer mid gain';
  const gain = knob(mid);
  await drag(gain, 0, -36);
  assert.ok((await value(mid)) > 7 && (await value(mid)) < 11);
  if (touch) {
    await gain.tap();
    await gain.tap();
  } else await gain.dblclick();
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Equalizer mid gain"]').getAttribute('aria-valuenow') === '0',
  );
  await gain.press('ArrowUp');
  assert.equal(await value(mid), 0.1);
  await edit('Equalizer mid frequency', 440);
  await edit(mid, 8);
  await press('Open Equalizer graph', lane);
  const panel = page.getByRole('dialog', { name: 'Equalizer · Voice' });
  assert.equal(await panel.getByRole('spinbutton', { name: 'Gain value', exact: true }).inputValue(), '8');
  await press('Play mix', panel);
  await page.waitForFunction(() => {
    const { peakIn, peakOut } = document.querySelector('.insert-chart canvas').dataset;
    return Number(peakIn) > 0.08 && Number(peakOut) > Number(peakIn) * 1.5;
  });
  await press('Done', panel);
  await press('Enable Equalizer', lane);
  await press('Open Equalizer', lane);
  await page.waitForFunction(() => {
    const { active, peakIn, peakOut } = document.querySelector('.insert-chart canvas').dataset;
    return active === 'false' && Number(peakIn) > 0.08 && peakIn === peakOut;
  });
  await press('Done', panel);
  await press('Enable Equalizer', lane);
  await lane.locator('.device-peak').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => Number.isFinite(Number(document.querySelector('.device-peak output').value)));
  await press('Pause');
  await press('Enable all inserts', lane);
  assert.equal(await lane.getAttribute('data-bypass'), 'true');
  await press('Enable all inserts', lane);
  for (const [name, preset] of [
    ['Compressor', 'Vocal'],
    ['Delay', 'Ping-pong'],
    ['Reverb', 'Hall'],
  ]) {
    await lane.getByLabel(name + ' preset').selectOption({ label: preset });
    await press('Open ' + name, lane);
    await press('Done', page.getByRole('dialog', { name: name + ' · Voice' }));
  }
  await press('Automate Compressor threshold', lane);
  const curve = page.locator('[aria-label="fx.threshold automation for Voice"]');
  await curve.waitFor();
  await curve.scrollIntoViewIfNeeded();
  const box = await curve.boundingBox();
  const x = box.x + box.width * 0.43,
    y = box.y + box.height * 0.72;
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await curve.locator('[data-point]').first().waitFor();
  assert.ok(await knob('Compressor threshold').isDisabled());
  const reading = await value('Compressor threshold');
  await lane.getByLabel('Compressor preset').selectOption({ label: 'Drums' });
  assert.equal(await value('Compressor threshold'), reading);
}

async function route(ctx) {
  const { lane, page, press, channel, order, edit, value } = ctx;
  await edit('Output gain', -6);
  await edit('Output pan', 23);
  await lane.getByLabel('Add send · Voice').selectOption('new');
  await press('Pre-fader send 1 · Voice', lane);
  await lane.getByRole('slider', { name: /Send to Aux/ }).press('ArrowRight');
  await channel.selectOption({ label: 'Aux 1' });
  assert.deepEqual(await order(), ['eq', 'compressor', 'echo', 'reverb', 'resonator']);
  await edit('Reverb mix', 75);
  await channel.selectOption({ label: 'Master' });
  assert.equal(await value('Reverb mix'), 0);
  assert.equal(await lane.locator('.strip-send').count(), 0);
  for (const kind of ['Bus', 'Instrument']) {
    await press('Add tracks');
    const dialog = page.getByRole('dialog', { name: 'Add tracks' });
    await press(kind, dialog);
    await dialog.getByLabel('Track name').fill('Test ' + kind);
    await press('Add 1 track', dialog);
    await press('Inserts');
    await channel.selectOption({ label: 'Test ' + kind });
    assert.equal((await order()).length, 5);
    await edit('Compressor ratio', 4);
  }
  assert.deepEqual(
    await lane.locator(':scope > [data-device]').evaluateAll((cards) => cards.slice(0, 3).map((c) => c.dataset.device)),
    ['midi', 'synth', 'eq'],
  );
  for (const [id, title] of [
    ['sequence', 'Step sequencer'],
    ['melody', 'Sparks'],
    ['chords', 'Chord generator'],
  ]) {
    await lane.press('Home');
    await press('Add ' + title, lane);
    await page.waitForFunction((device) => {
      const card = document.querySelector('.device-lane [data-device="' + device + '"]')?.getBoundingClientRect();
      return card && card.left >= 0 && card.right <= innerWidth;
    }, id);
  }
  assert.deepEqual(
    await lane.locator(':scope > [data-device]').evaluateAll((cards) => cards.map((c) => c.dataset.device)),
    ['midi', 'sequence', 'melody', 'chords', 'synth', 'eq', 'compressor', 'echo', 'reverb', 'resonator', 'output'],
  );
  await press('Expand inserts');
  assert.ok(
    await lane
      .locator('.device-card')
      .evaluateAll((cards) => cards.every((card) => card.scrollHeight <= card.clientHeight + 1)),
  );
  assert.ok(
    await lane
      .locator('.device-title span,.device-label')
      .evaluateAll((labels) => labels.every((el) => el.scrollWidth <= el.clientWidth + 1)),
  );
  await press('Show timeline');
  await channel.selectOption({ label: 'Voice' });
  await lane.getByLabel('Output · Voice').selectOption({ label: 'Test Bus' });
  await press('Mixer');
  const strip = page.locator('[aria-label="Voice channel"]');
  assert.deepEqual(await strip.locator('.slot-open').allTextContents(), [
    'Compressor',
    'Equalizer',
    'Delay',
    'Reverb',
    'Resonator',
  ]);
  await press('Open another');
  await press('Save session');
  const pending = page.waitForEvent('download');
  await press('Save session');
  const bytes = await readFile(await (await pending).path());
  const tracks = JSON.parse(bytes.subarray(12, 12 + bytes.readUInt32LE(8))).project.tracks;
  const voice = tracks.find((t) => t.name === 'Voice');
  assert.deepEqual(voice.mix.fx.order, ['compressor', 'eq', 'echo', 'reverb', 'resonator']);
  assert.equal(voice.mix.fx.mid, 8);
  assert.equal(voice.mix.fx.threshold, -21);
  assert.ok(voice.mix.curves['fx.threshold'].length);
  assert.equal(voice.mix.fx.ratio, 5);
  assert.equal(voice.mix.fx.pingPong, 100);
  assert.equal(voice.mix.fx.room, 24);
  assert.equal(voice.mix.gain, -6);
  assert.equal(voice.mix.pan, 23);
  assert.equal(voice.sends[0].gain, -11.9);
  assert.equal(voice.sends[0].pre, true);
  assert.equal(voice.output, tracks.find((t) => t.name === 'Test Bus').id);
  assert.equal(tracks.find((t) => t.kind === 'aux').mix.fx.room, 75);
}

for (const touch of [false, true]) {
  test(
    'Horizontal inserts share playback, automation and session edits · ' + (touch ? 'touch' : 'desktop'),
    async (t) => {
      const ctx = await setup(t, touch);
      await moveCards(ctx, touch);
      await audition(ctx, touch);
      await route(ctx);
    },
  );
}
