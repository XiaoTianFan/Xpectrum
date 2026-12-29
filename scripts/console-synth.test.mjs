import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { distribution } from './agent-fixtures.mjs';

async function surface(t, viewport, inserts) {
  const { url, browser } = await distribution(t);
  const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
  for (const name of ['Console', 'Add tracks', 'Instrument', 'Add 1 track']) await button(name).tap();
  if (inserts) await button('Inserts').tap();
  await button('Edit instrument · Instrument 1').tap();
  const dialog = page.locator('dialog.synth');
  await dialog.waitFor();
  const grid = dialog.locator('.synth-grid');
  const dials = grid.locator('.device-knob');
  assert.equal(await dials.count(), 40);
  assert.equal(await grid.locator('input[type=range]').count(), 12);
  assert.equal(await grid.locator('select').count(), 17);
  assert.equal(await grid.locator('[aria-label^="Automate "]').count(), 69);
  // A coarse pointer normally requests large form entries. Verify those
  // rules never let a compact input sit over its neighbour in this modal.
  const boxes = await dialog.evaluate((d) => {
    const body = d.querySelector('.studio-body');
    const visuals = [...d.querySelectorAll('.synth-visual')];
    const inputs = [...d.querySelectorAll('.synth-grid input[type=number]')];
    return {
      overflow: body.scrollWidth - body.clientWidth,
      scroll: body.scrollHeight - body.clientHeight,
      collisions: visuals.filter((v) => {
        const edge = v.nextElementSibling.getBoundingClientRect().top;
        return [...v.querySelectorAll('select,.synth-chart,.synth-trace')].some(
          (el) => el.getBoundingClientRect().bottom > edge + 0.5,
        );
      }).length,
      maxInputHeight: Math.max(...inputs.map((n) => n.getBoundingClientRect().height)),
    };
  });
  assert.equal(boxes.overflow, 0);
  assert.equal(boxes.collisions, 0);
  assert.ok(boxes.maxInputHeight <= 22);
  return { page, button, field, boxes, grid, dialog };
}

test('one synthesizer surface fits a touch laptop, edits routes and opens the matching automation lane', async (t) => {
  const { page, button, field, boxes, grid, dialog } = await surface(t, { width: 1280, height: 751 }, true);
  assert.ok(boxes.scroll <= 1);
  await field('Instrument preset').selectOption('ferry');
  assert.equal(await field('A morph value').inputValue(), '37');
  await field('Route 4 source').selectOption('lfo1');
  await field('Route 4 destination').selectOption('unison');
  await field('Route 4 depth value').fill('-67.5');
  await field('Route 4 depth value').press('Enter');
  assert.equal(await field('Route 4 depth value').inputValue(), '-67.5');
  await grid.locator('.synth-xy').tap({ position: { x: 60, y: 26 } });
  assert.ok(Number(await field('Cutoff value').inputValue()) < 500);
  await page.setViewportSize({ width: 1024, height: 768 });
  assert.ok(await dialog.locator('.studio-body').evaluate((body) => body.scrollHeight <= body.clientHeight + 1));
  assert.ok((await field('Polyphony').boundingBox()).width > 40);
  await button('Show automation shortcuts').tap();
  assert.equal(await button('Automate Route 4 depth').isVisible(), false);
  await button('Show automation shortcuts').tap();
  await button('Automate Route 4 depth').tap();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await field('Automation parameter · Instrument 1').inputValue(), 'synth.depth4');
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('narrow touch synthesizer supports knob drag, preset reset and direct navigation to the matrix', async (t) => {
  const { page, button, field, dialog } = await surface(t, { width: 320, height: 660 }, false);
  await field('Instrument preset').selectOption('ferry');
  const knob = dialog.getByRole('slider', { name: 'A morph', exact: true });
  const bounds = await knob.boundingBox();
  const x = bounds.x + bounds.width / 2,
    y = bounds.y + bounds.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, offset = 0) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + offset }] });
  await touch('touchStart');
  await touch('touchMove', -15);
  await touch('touchMove', -34);
  await touch('touchEnd');
  assert.ok(Number(await field('A morph value').inputValue()) > 48);
  await button('Reset preset').tap();
  assert.equal(await field('A morph value').inputValue(), '37');
  await field('Jump to synth section').selectOption({ label: 'Modulation matrix' });
  await dialog.getByRole('region', { name: 'Modulation matrix' }).waitFor();
  const matrix = await field('Route 4 destination').boundingBox();
  const footer = await dialog.locator('footer').boundingBox();
  assert.ok(matrix.y > 0 && matrix.y + matrix.height <= footer.y);
});

test('local pitch and modulation follow played notes through recording without affecting Web MIDI', async (t) => {
  const { page, button, field, dialog } = await surface(t, { width: 1024, height: 768 }, false);
  await button('Close').tap();
  await page.evaluate(() => {
    const input = { id: 'external', name: 'Keys', state: 'connected', open: async () => {}, close: async () => {} };
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      value: async () => ({ inputs: new Map([[input.id, input]]) }),
    });
    window.externalNote = (velocity) => input.onmidimessage({ data: Uint8Array.of(144, 67, velocity) });
    // Wait for the real worklet clock between gestures to avoid combining
    // two changes into the same controller frame on a slow host.
    window.keys = [];
    const AudioNode = AudioWorkletNode;
    window.AudioWorkletNode = class extends AudioNode {
      constructor(ctx, name, ...rest) {
        super(ctx, name, ...rest);
        if (name !== 'xpectrum-console') return;
        this.port.addEventListener('message', ({ data }) => {
          if (data.type === 'midi') window.keys.push(data.frame);
          if (data.type === 'clock') window.clock = data.position;
        });
        this.port.start();
      }
    };
  });
  const heard = (count) =>
    page.waitForFunction((n) => window.keys.length >= n && window.clock > window.keys[n - 1] + 1024, count);
  const pitch = field('Pitch wheel');
  const mod = field('Modulation wheel');
  const amount = async (wheel) => Number(await wheel.getAttribute('aria-valuenow'));
  await button('MIDI input and files').tap();
  await button('Connect MIDI input').tap();
  await field('MIDI input device').waitFor();
  await button('Close').tap();
  await button('Record MIDI').tap();
  await button('Edit instrument · Instrument 1').tap();
  await mod.press('End');
  assert.equal(await amount(mod), 127);
  await page.keyboard.down('a');
  await heard(1);
  await page.evaluate(() => window.externalNote(101));
  await heard(2);
  await pitch.focus();
  await page.keyboard.down('End');
  await heard(3);
  assert.equal(await amount(pitch), 2);
  await page.keyboard.up('End');
  await heard(4);
  assert.equal(await amount(pitch), 0);
  await mod.press('Enter');
  await heard(5);
  await page.keyboard.up('a');
  await page.evaluate(() => window.externalNote(0));
  await heard(7);

  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await page.context().newCDPSession(page);
  const center = async (el, f = 0.5) => {
    const box = await el.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height * f };
  };
  const note = await center(dialog.locator('[data-midi-key="62"]'), 0.85);
  const wheel = await center(pitch);
  const touch = (type, ...points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type: 'touch' + type,
      touchPoints: points.map((point, i) => ({ id: i + 1, ...point })),
    });
  await touch('Start', note);
  await heard(8);
  await touch('Start', note, wheel);
  await touch('Move', note, { ...wheel, y: wheel.y - 66 });
  await heard(9);
  assert.equal(await amount(pitch), 2);
  await touch('Cancel');
  assert.equal(await amount(pitch), 0);
  await page.waitForFunction(() => !document.querySelector('dialog.synth .midi-key[aria-pressed=true]'));
  const latch = await center(mod);
  await touch('Start', latch);
  await touch('Move', { ...latch, y: latch.y - 92 });
  await touch('End');
  assert.equal(await amount(mod), 127);
  await page.mouse.move(wheel.x, wheel.y);
  await page.mouse.down();
  await page.mouse.move(wheel.x, wheel.y - 60);
  assert.equal(await amount(pitch), 2);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await dialog.waitFor({ state: 'detached' });
  await button('Edit instrument · Instrument 1').tap();
  assert.equal(await amount(mod), 0);
  assert.equal(await amount(pitch), 0);
  await button('Close').tap();
  await button('Stop MIDI recording').tap();
  await page.locator('.midi-clip').waitFor();
  await button((await button('Open another').count()) ? 'Open another' : 'Open').tap();
  await button('Save session').tap();
  const [item] = await Promise.all([page.waitForEvent('download'), button('Save session').tap()]);
  const file = await readFile(await item.path());
  const { project } = JSON.parse(file.subarray(12, 12 + file.readUInt32LE(8)));
  const notes = project.tracks[0].instrument.notes;
  assert.deepEqual(
    notes.map((n) => n.pitch),
    [60, 67, 62],
  );
  assert.deepEqual(
    notes[0].expression.map(({ bend, modulation }) => [bend, modulation]),
    [
      [0, 127],
      [2, 127],
      [0, 127],
      [0, 0],
    ],
  );
  assert.equal(notes[1].expression, undefined);
  assert.ok(notes[2].expression.some((e) => e.bend === 2 && !e.modulation));
});
