import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution } from './agent-fixtures.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const state = (page) => page.evaluate(() => xpectrum.call('console_state', {}));
const title = 'The Weather Inside Glass';
const file = '/demo/The-Weather-Inside-Glass.xpectrum';

test('demo is opt-in, cancellable and recoverable without replacing a session', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 790 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(60000);
  await page.goto(url + '/studio/');
  const demo = page.locator('.open-demo');
  await demo.waitFor();
  assert.match(await demo.innerText(), /15 tracks · 6:36/);
  assert.ok(!requests.some((r) => r.includes('/demo/')));

  const address = url + file;
  await page.route(address, (route) => route.fulfill({ contentType: 'application/octet-stream', body: 'incomplete' }), {
    times: 1,
  });
  await demo.tap();
  await page.getByText(/Couldn’t download the demo/).waitFor();
  await button(page, 'Dismiss warning').tap();
  let hold;
  const stalled = new Promise((resolve) => (hold = resolve));
  await page.route(address, (route) => hold(route), { times: 1 });
  await demo.tap();
  const pending = await stalled;
  await button(page, 'Cancel').tap();
  await pending.abort().catch(() => {});
  await demo.waitFor();
  assert.equal(await page.locator('[role=alert]').count(), 0);
  await button(page, 'Console').tap();
  await button(page.locator('.empty-arrangement'), 'Open demo').tap();
  await button(page, 'Demo guide').waitFor();
  const markers = page.locator('.time-marker');
  assert.equal(await markers.count(), 7);
  assert.ok(
    await markers.evaluateAll((items) =>
      items.every((el, i) => !i || el.getBoundingClientRect().left >= items[i - 1].getBoundingClientRect().right),
    ),
  );
  await button(page, 'Demo guide').tap();
  const guide = page.getByRole('dialog', { name: title });
  await button(guide, 'Play V · Cloud chamber').tap();
  await page.waitForFunction(() => /3:3[1-9] /.test(document.querySelector('.playback-time')?.textContent));
  await button(guide, 'Pause demo').tap();
  for (const [width, height] of [
    [390, 790],
    [320, 596],
    [793, 378],
  ]) {
    if (width !== 390) {
      await page.setViewportSize({ width, height });
      await button(page, 'Demo guide').tap();
    }
    await button(guide, 'Piano roll').tap();
    await page.waitForFunction(() => {
      const board = document.querySelector('canvas.midi-board');
      if (!board?.height || !board.width) return false;
      // Look for the two differently pitched note bars on a phone-sized roll.
      function noteY(x) {
        const { data } = board.getContext('2d').getImageData(Math.floor(board.width * x), 0, 1, board.height);
        for (let y = 0; y < board.height; y++) if (data[y * 4 + 1] > data[y * 4] + 35) return y;
        return -1;
      }
      const left = noteY(0.32),
        right = noteY(0.8);
      return right >= 0 && left > right;
    });
    assert.match(await page.locator('.playback-time').innerText(), /^6:25 /);
  }
  await page.setViewportSize({ width: 390, height: 790 });
  await button(page, 'Open another').tap();
  assert.equal(await button(page, 'Open demo').count(), 0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => xpectrum.ready);
  const current = await state(page);
  assert.equal(current.title, title);
  assert.equal(current.tracks.length, 19);
  assert.equal(current.media.length, 7);
  assert.equal(current.duration, 396);
  assert.equal(current.total, 259);
  assert.equal(current.timeline.markers[4].time, 210);
  await button(page, 'Editor').tap();
  assert.equal(await demo.count(), 0);
  assert.deepEqual(errors, []);
});

test('demo guide opens native devices and turns an original image into a new editable track', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(60000);
  await page.goto(url + '/studio/');
  await button(page, 'Open').click();
  await button(page.getByRole('dialog', { name: 'Open', exact: true }), 'Open demo').click();
  await button(page, 'Demo guide').click();
  const guide = page.getByRole('dialog', { name: title });
  for (const [device, time] of [
    ['Sequencer', '0:52'],
    ['Sparks', '3:40'],
  ]) {
    await button(guide, device).click();
    await button(
      page.getByRole('dialog', { name: device === 'Sequencer' ? 'Step sequencer' : device }),
      'Close',
    ).click();
    assert.equal(await page.locator('.playback-time').innerText(), time + ' / 6:36');
    await button(page, 'Demo guide').click();
  }
  await button(guide, 'Rain slices').click();
  await button(page.getByRole('dialog', { name: 'Sampler', exact: true }), 'Close').click();
  await button(page, 'Demo guide').click();
  await button(guide, 'Image').click();
  const media = page.getByRole('dialog', { name: 'Media to sound' });
  await media.getByText('Meniscus.png').waitFor();
  await button(media, 'Create track').click();
  await media.waitFor({ state: 'hidden' });
  await page.evaluate(() => xpectrum.ready);
  const updated = await state(page);
  assert.equal(updated.tracks.length, 20);
  assert.equal(updated.media.length, 8);
  assert.equal(updated.total, 260);
  assert.deepEqual(
    requests.filter((path) => path.includes('/demo/')),
    ['GET ' + file, 'GET /demo/Meniscus.png'],
  );
});

test('direct demo link opens paused, survives a save, and never reloads a working tab', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(60000);
  await page.goto(url + '/studio/#demo');
  await button(page, 'Demo guide').waitFor();
  assert.equal(await page.locator('.playback-time').innerText(), '0:00 / 6:36');
  await button(page, 'Play').waitFor();
  await button(page, 'Open another').click();
  await button(page, 'Save session').click();
  const save = page.getByRole('dialog', { name: 'Save session' });
  await save.getByLabel('Session name').fill('My weather');
  const event = page.waitForEvent('download');
  await button(save, 'Save session').click();
  const download = await event;
  assert.equal(download.suggestedFilename(), 'My weather.xpectrum');
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, 'Open another').click();
  await button(page, 'New session').click();
  await page.locator('.empty-arrangement').waitFor();
  await page.getByLabel('Open Xpectrum session').setInputFiles(await download.path());
  await button(page, 'Demo guide').waitFor();
  await page.evaluate(() => xpectrum.ready);
  const copy = await state(page);
  assert.equal(copy.title, 'My weather');
  assert.equal(copy.total, 259);
  assert.equal(copy.duration, 396);
  await page.evaluate(() => {
    history.replaceState(null, '', location.pathname);
    location.hash = 'demo';
  });
  assert.equal((await state(page)).title, 'My weather');
  assert.equal(requests.filter((path) => path === 'GET ' + file).length, 1);
});
