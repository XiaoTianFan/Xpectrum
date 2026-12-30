import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution } from './agent-fixtures.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const state = (page) => page.evaluate(() => xpectrum.call('console_state', {}));
const title = 'The Weather Inside Glass';
const file = '/demo/The-Weather-Inside-Glass.xpectrum';

test('listen at a shared variation without starting Studio, then follow the music back into the score', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(60000);
  await page.goto(url + '/demo/#7/variation');
  const studio = page.getByRole('link', { name: 'Open in Studio' });
  await button(page, 'Play').waitFor();
  assert.equal(await studio.getAttribute('href'), '/studio/#demo/7/variation');
  assert.equal(await page.getByRole('slider').inputValue(), '747');
  assert.equal(await page.locator('a[href$=".pdf"], #movements p').count(), 0);
  assert.ok(await button(page, 'Play Inside the break').isVisible());
  assert.equal(await page.locator('li .start[aria-current]').count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.ok(!requests.some((r) => r.endsWith('.mp3')));
  const reaches = (second) =>
    page.waitForFunction((t) => {
      const a = document.querySelector('audio');
      return !a.paused && !a.seeking && a.readyState >= 2 && a.currentTime >= t && a.currentTime < t + 10;
    }, second);
  await button(page, 'Play').tap();
  await reaches(748.1);
  assert.ok(Math.abs((await page.locator('audio').evaluate((a) => a.duration)) - 980) < 0.15);
  await button(page, 'Pause').tap();
  assert.ok(await page.locator('audio').evaluate((a) => a.paused));
  await button(page, 'Play A room for two').tap();
  await reaches(92.1);
  assert.equal(await studio.getAttribute('href'), '/studio/#demo/2');
  await button(page, 'Play A third voice').tap();
  await reaches(140.1);
  assert.equal(await studio.getAttribute('href'), '/studio/#demo/2/variation');
  await button(page, 'Pause').tap();
  await page.getByRole('slider').press('Home');
  await page.waitForFunction(() => document.querySelector('audio').currentTime < 0.1);
  assert.equal(await studio.getAttribute('href'), '/studio/#demo');
  assert.ok(!requests.some((r) => r.endsWith('.xpectrum') || r.includes('/assets/')));
  assert.deepEqual(errors, []);
});

test('demo is opt-in, cancellable and recoverable without replacing a session', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 790 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(60000);
  await page.goto(url + '/studio/');
  const demo = button(page, 'Open demo');
  await button(page, 'Console').waitFor();
  assert.equal(await demo.count(), 0);
  await button(page, 'Console').tap();
  const chooser = button(page.locator('.empty-arrangement'), 'Open or record');
  await chooser.waitFor();
  assert.equal(await demo.count(), 0);
  await chooser.tap();
  assert.match(await demo.getAttribute('title'), /26 tracks · 16:20/);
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
  await chooser.tap();
  await demo.tap();
  const pending = await stalled;
  const loading = page.getByRole('dialog', { name: 'Opening demo' });
  await loading.getByText('Connecting to the demo').waitFor();
  assert.match(await loading.innerText(), /0\.0 \/ 27\.3 MB/);
  await button(loading, 'Cancel').tap();
  await pending.abort().catch(() => {});
  await loading.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[role=alert]').count(), 0);
  await button(page, 'Open').tap();
  // A cached download can finish between two Playwright round-trips.
  // Observe the actual progress DOM until the dialog goes away.
  await page.evaluate(() => {
    window.demoUpdates = [];
    const observer = new MutationObserver(() => {
      const dialog = document.querySelector('dialog[aria-label="Opening demo"]');
      if (dialog) window.demoUpdates.push({ text: dialog.innerText, value: dialog.querySelector('progress').value });
      else if (window.demoUpdates.length) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  });
  await demo.tap();
  await button(page, 'Demo guide').waitFor();
  const updates = await page.evaluate(() => window.demoUpdates);
  assert.ok(updates.some(({ text, value }) => value > 0 && /Preparing audio/.test(text) && /\d+ \/ 13/.test(text)));
  assert.ok(updates.some(({ text }) => /13 \/ 13/.test(text) && /\d \/ 7/.test(text)));
  const markers = page.locator('.time-marker');
  assert.equal(await markers.count(), 8);
  assert.ok(
    await markers.evaluateAll((items) =>
      items.every((el, i) => !i || el.getBoundingClientRect().left >= items[i - 1].getBoundingClientRect().right),
    ),
  );
  await button(page, 'Demo guide').tap();
  const guide = page.getByRole('dialog', { name: title });
  assert.equal(await guide.locator('.score-study').count(), 8);
  await button(guide, 'Play Inside the break').tap();
  await page.waitForFunction(() => /12:(2[8-9]|3[0-6]) /.test(document.querySelector('.playback-time')?.textContent));
  await button(guide, 'Pause demo').tap();
  await button(guide, 'Play V · One lung').tap();
  await page.waitForFunction(() => /7:(4[0-9]|5[0-1]) /.test(document.querySelector('.playback-time')?.textContent));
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
    assert.match(await page.locator('.playback-time').innerText(), /^16:06 /);
  }
  await page.setViewportSize({ width: 390, height: 790 });
  await button(page, 'Open another').tap();
  assert.equal(await button(page, 'Open demo').count(), 0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => xpectrum.ready);
  const current = await state(page);
  assert.equal(current.title, title);
  assert.equal(current.tracks.length, 32);
  assert.equal(current.media.length, 13);
  assert.equal(current.duration, 980);
  assert.equal(current.total, 438);
  assert.equal(current.timeline.markers[4].time, 460);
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
  await button(page, 'Hide tempo track').click();
  await button(page, 'Collapse Projector').click();
  await button(page, 'Demo guide').click();
  const guide = page.getByRole('dialog', { name: title });
  const map = guide.getByRole('link', { name: /Listening score/ });
  assert.equal(await map.getAttribute('href'), '/demo/Listening-score.pdf');
  const mix = guide.getByRole('link', { name: /Original mix/ });
  assert.equal(await mix.getAttribute('href'), '/demo/');
  assert.equal(await mix.getAttribute('target'), '_blank');
  const clock = guide.getByRole('slider', { name: 'Demo position' });
  await clock.press('End');
  assert.equal(await clock.inputValue(), '980');
  await page.waitForFunction(() => {
    const last = document.querySelector('.demo-guide li:last-child[aria-current]');
    return (
      last &&
      last.getBoundingClientRect().bottom <=
        document.querySelector('.demo-guide .studio-body').getBoundingClientRect().bottom + 1
    );
  });
  await clock.press('Home');
  const bounds = await clock.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.49, bounds.y + bounds.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height * 0.5, { steps: 6 });
  assert.equal(await page.locator('.playback-time').innerText(), '0:00 / 16:20');
  await page.mouse.up();
  assert.match(await page.locator('.playback-time').innerText(), /^11:/);
  await button(guide, 'Resonator').click();
  const wall = page.getByRole('dialog', { name: 'Resonator · Singing wall' });
  await wall.getByText('Modes · Hz').waitFor();
  assert.equal(await wall.locator('.insert-chart canvas').getAttribute('data-drag'), 'false');
  assert.ok(await wall.getByRole('slider', { name: 'Pitch', exact: true }).isDisabled());
  await button(wall, 'Close').click();
  await button(page, 'Demo guide').click();
  await button(guide, 'Tuning').click();
  await page.locator('.arrange-row[data-view=automation]').first().waitFor();
  assert.match(await page.locator('.playback-time').innerText(), /^6:27/);
  await button(page, 'Demo guide').click();
  await button(guide, 'Tempo track').click();
  await button(page, 'Hide tempo track').waitFor();
  assert.equal(await page.locator('.playback-time').innerText(), '12:04 / 16:20');
  await button(page, 'Demo guide').click();
  await button(guide, 'Stretch pins').click();
  await button(page, 'Collapse Projector').waitFor();
  await page.locator('.arrange-row[data-view=stretch]').first().waitFor();
  // Both ends and the intermediate pins are reachable, even when the
  // last viewed cue was hundreds of seconds away.
  await page.waitForFunction(() => {
    const clip = document.querySelector('.warp-map[data-active=true]')?.getBoundingClientRect();
    return clip && clip.left > 100 && clip.right < innerWidth && clip.width > innerWidth * 0.48;
  });
  await button(page, 'Demo guide').click();
  for (const [device, time] of [
    ['Sequencer', '4:24'],
    ['Sparks', '10:47'],
  ]) {
    await button(guide, device).click();
    await button(
      page.getByRole('dialog', { name: device === 'Sequencer' ? 'Step sequencer' : device }),
      'Close',
    ).click();
    assert.equal(await page.locator('.playback-time').innerText(), time + ' / 16:20');
    await button(page, 'Demo guide').click();
  }
  await button(guide, 'Cello sampler').click();
  await button(page.getByRole('dialog', { name: 'Sampler', exact: true }), 'Close').click();
  await button(page, 'Demo guide').click();
  await button(guide, 'Image').click();
  const media = page.getByRole('dialog', { name: 'Media to sound' });
  await media.getByText('Meniscus.png').waitFor();
  await button(media, 'Create track').click();
  await media.waitFor({ state: 'hidden' });
  await page.evaluate(() => xpectrum.ready);
  const updated = await state(page);
  assert.equal(updated.tracks.length, 33);
  assert.equal(updated.media.length, 14);
  assert.equal(updated.total, 439);
  assert.deepEqual(
    requests.filter((path) => path.includes('/demo/')),
    ['GET ' + file, 'GET /demo/Meniscus.png'],
  );
});

test('the fitted score shares waveform layers without losing individual clips, fades or trims', async (t) => {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 1650, height: 850 } });
  page.setDefaultTimeout(60000);
  await page.goto(url + '/studio/#demo');
  await button(page, 'Demo guide').waitFor();
  const lane = page.locator('.arrange-lane').first();
  await lane.locator('.shared-clip').first().waitFor();
  assert.equal(await lane.locator('.audio-clip').count(), 41);
  assert.ok((await lane.locator('canvas').count()) <= 2);
  const clip = lane.locator('.audio-clip').nth(1);
  assert.match(await clip.getAttribute('class'), /shared-clip/);
  // The second cut is under 16 px when all sixteen minutes fit on the screen.
  // Zoom once to expose the handles, keeping the lane on shared overview tiles.
  await button(page, 'Zoom in').click();
  await clip.locator('[data-trim="right"]').waitFor();
  assert.match(await clip.getAttribute('class'), /shared-clip/);
  assert.equal(await clip.locator('[data-trim]').count(), 2);
  assert.ok(await clip.locator('.fade-out').count());
  // Look for blue peaks within the second cut, away from its DOM border.
  await page.waitForFunction(() => {
    const lane = document.querySelector('.arrange-lane');
    const canvas = lane.querySelector('.clip-overview');
    if (!canvas?.width || !canvas.height) return false;
    const { left, width } = lane.querySelectorAll('.audio-clip')[1].getBoundingClientRect();
    const box = canvas.getBoundingClientRect();
    const x = Math.ceil(((left + 2 - box.left) * canvas.width) / box.width);
    const w = Math.floor(((width - 4) * canvas.width) / box.width);
    const data = canvas.getContext('2d').getImageData(x, 0, w, canvas.height).data;
    return data.some((v, i) => i % 4 === 0 && data[i + 2] > v + 60 && data[i + 3] > 120);
  });
  await clip.click();
  await clip.locator('canvas[data-channels]').waitFor();
  assert.equal(await clip.getAttribute('aria-pressed'), 'true');
  const before = await clip.boundingBox();
  const edge = await clip.locator('[data-trim="right"]').boundingBox();
  await page.mouse.move(edge.x + 1, edge.y + 10);
  await page.mouse.down();
  await page.mouse.move(edge.x - 5, edge.y + 10, { steps: 4 });
  await page.mouse.up();
  assert.ok((await clip.boundingBox()).width < before.width - 3);
  await button(page, 'Undo · Edit clip').click();
  assert.ok(Math.abs((await clip.boundingBox()).width - before.width) < 0.1);
});

test('a listening score link opens a variation paused and leaves a working tab untouched', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(60000);
  await page.goto(url + '/studio/#demo/7/variation');
  await button(page, 'Demo guide').waitFor();
  await button(page, 'Play').waitFor();
  assert.equal(await page.locator('.playback-time').innerText(), '12:27 / 16:20');
  await button(page, 'Demo guide').tap();
  const guide = page.getByRole('dialog', { name: title });
  await guide.locator('[aria-current=step]').getByText('VII · Cloudburst').waitFor();
  assert.equal(await guide.getByRole('link', { name: /Original mix/ }).getAttribute('href'), '/demo/#7/variation');
  const cue = button(guide, 'Play Inside the break');
  assert.ok(
    await cue.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }),
  );
  await button(guide, 'Close').tap();
  await page.evaluate(() => {
    location.hash = 'demo/2';
  });
  assert.equal(await page.locator('.playback-time').innerText(), '12:27 / 16:20');
  assert.equal(requests.filter((path) => path === 'GET ' + file).length, 1);
  assert.deepEqual(errors, []);
});

test('direct demo link opens paused, survives a save, and never reloads a working tab', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(60000);
  await page.goto(url + '/studio/#demo');
  await button(page, 'Demo guide').waitFor();
  assert.equal(await page.locator('.playback-time').innerText(), '0:00 / 16:20');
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
  assert.equal(copy.total, 438);
  assert.equal(copy.duration, 980);
  await page.evaluate(() => {
    history.replaceState(null, '', location.pathname);
    location.hash = 'demo';
  });
  assert.equal((await state(page)).title, 'My weather');
  assert.equal(requests.filter((path) => path === 'GET ' + file).length, 1);
});
