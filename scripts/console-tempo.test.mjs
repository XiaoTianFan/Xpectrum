import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution } from './agent-fixtures.mjs';

test('phone tempo track supports precise edits, a slow touch stroke, undo and hiding', async (t) => {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + '/studio/');
  const tap = (name) => page.getByRole('button', { name, exact: true }).first().tap();
  await tap('Console');
  const lane = page.locator('.tempo-row');
  const dots = lane.locator('.tempo-handle');
  assert.equal(await lane.count(), 0);
  await tap('Add tracks');
  await tap('Tempo');
  await tap('Add tempo track');
  await lane.waitFor();
  const box = await lane.locator('.tempo-viewport').boundingBox();
  assert.ok(box.width > 140);
  await page.touchscreen.tap(box.x + box.width * 0.36, box.y + 40);
  await page.touchscreen.tap(box.x + box.width * 0.81, box.y + 95);
  assert.equal(await dots.count(), 3);
  const bpm = page.getByLabel('Tempo point BPM');
  await bpm.fill('77.5');
  await bpm.press('Enter');
  assert.equal(await bpm.inputValue(), '77.5');
  await page.getByLabel('Tempo transition').selectOption('step');
  await tap('Draw tempo curve');
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i <= 35; i++) {
    const x = box.x + box.width * (0.15 + i * 0.017),
      y = box.y + 66 + 30 * Math.sin(i / 4);
    await cdp.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x, y }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const count = await dots.count();
  // A selected handle can appear even when its neighbours are too
  // close for separate touch targets. Compare the full curve on reopen.
  const path = lane.locator('.tempo-surface svg path').last();
  const trajectory=await path.getAttribute('d');
  assert.ok(count > 8, 'A continuous stroke should keep both bends');
  await page.keyboard.press('Control+z');
  assert.equal(await dots.count(), 3);
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await dots.count(), count);
  await tap('Hide tempo track');
  await lane.waitFor({ state: 'hidden' });
  await tap('Add tracks');
  await tap('Tempo');
  await tap('Show tempo track');
  assert.equal(await path.getAttribute('d'),trajectory);
  assert.deepEqual(errors, []);
});
