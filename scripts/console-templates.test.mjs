import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution, wav } from './agent-fixtures.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const state = (page) => page.evaluate(() => xpectrum.call('console_state', {}));

async function checkLaneButtons(page) {
  const inside = await page.locator('.lane-open').evaluateAll((buttons) =>
    buttons.map((element) => {
      const button = element.getBoundingClientRect();
      const lane = element.closest('.arrange-lane').getBoundingClientRect();
      return { name: element.ariaLabel, above: button.top - lane.top, below: lane.bottom - button.bottom };
    }),
  );
  assert.ok(inside.length > 0);
  for (const b of inside) assert.ok(b.above >= 0 && Math.abs(b.above - b.below) <= 1, JSON.stringify(b));
}

test('an empty Console can create a custom playable session on a phone, save it and reopen it', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 360, height: 666 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(url + '/studio/');
  await button(page, 'Console').tap();
  await button(page.locator('.empty-arrangement'), 'Open or record').tap();
  await button(page, 'New from template').tap();
  const chooser = page.getByRole('dialog', { name: 'New from template' });
  const create = button(chooser, 'Create session');
  for (const name of ['Vocal production', 'Podcast', 'Band tracking', 'Film score', 'Sound design', 'Beat lab']) {
    await button(chooser, name).tap();
    assert.equal(await chooser.getByLabel('Session name').inputValue(), name);
    assert.ok((await chooser.getByRole('listitem').count()) >= 7);
    assert.ok(
      await chooser.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.querySelector('.studio-body').scrollWidth <= el.clientWidth,
      ),
    );
  }
  await chooser.getByLabel('Session name').fill('Night drive');
  const tempo = chooser.getByLabel('Tempo (BPM)');
  await tempo.fill('0');
  assert.ok(await create.isDisabled());
  await tempo.fill('120');
  await create.tap();
  await button(page, 'Open file on Chops').waitFor({ state: 'attached' });
  await checkLaneButtons(page);
  await button(page, 'Open file on Chops').scrollIntoViewIfNeeded();
  await checkLaneButtons(page);
  await page.evaluate(() => xpectrum.ready);
  const beat = await state(page);
  assert.equal(beat.title, 'Night drive');
  assert.equal(beat.timeline.bpm, 120);
  assert.equal(beat.timeline.loop, true);
  assert.deepEqual(beat.timeline.range, { start: 0, end: 8 });
  assert.equal(beat.tracks.find((t) => t.name === 'Drums').output, beat.tracks.find((t) => t.name === 'Groove').id);
  await button(page, 'Play').tap();
  await page.waitForFunction(() => /0:0[1-7] /.test(document.querySelector('.playback-time')?.textContent));
  await button(page, 'Pause').tap();
  await button(page, 'Open').tap();
  assert.equal(await button(page, 'Open demo').count(), 0);
  await button(page, 'Save session').tap();
  const save = page.getByRole('dialog', { name: 'Save session' });
  const download = page.waitForEvent('download');
  await button(save, 'Save session').tap();
  const saved = await download;
  assert.equal(saved.suggestedFilename(), 'Night drive.xpectrum');
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, 'Open').tap();
  await button(page, 'New session').tap();
  await page.locator('.empty-arrangement').waitFor();
  await page.getByLabel('Open Xpectrum session').setInputFiles(await saved.path());
  await button(page, 'Open file on Chops').waitFor({ state: 'attached' });
  const restored = await state(page);
  assert.equal(restored.title, beat.title);
  assert.deepEqual(restored.timeline, beat.timeline);
  assert.ok(restored.duration > 0);
  assert.ok(requests.every((req) => !req.includes('/demo/')));
  assert.deepEqual(errors, []);
});

test('a template accepts media on a routed lane, protects existing work and can start without patterns', async (t) => {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
  page.setDefaultTimeout(45000);
  await page.goto(url + '/studio/');
  await button(page, 'Open').click();
  await button(page, 'New from template').click();
  await button(page, 'Podcast').click();
  await button(page, 'Create session').click();
  await button(page, 'Open file on Guest').waitFor();
  await checkLaneButtons(page);
  const picker = page.waitForEvent('filechooser');
  await button(page, 'Open file on Guest').click();
  await (await picker).setFiles({ name: 'voice.wav', mimeType: 'audio/wav', buffer: wav(2) });
  await page.evaluate(() => xpectrum.ready);
  await button(page, 'Open another').waitFor();
  const original = await state(page);
  const guest = original.tracks.find((t) => t.name === 'Guest');
  assert.equal(original.clips[0].track, guest.id);
  assert.equal(guest.output, original.tracks.find((t) => t.name === 'Dialogue').id);
  assert.equal(original.tracks.length, 8);
  await button(page, 'Open another').click();
  await button(page, 'New from template').click();
  await button(page, 'Sound design').click();
  const create = button(page, 'Create session');
  await page.getByRole('checkbox', { name: 'Include editable 4-bar loop' }).uncheck();
  page.once('dialog', (dialog) => dialog.dismiss());
  await create.click();
  assert.equal((await state(page)).clips[0].track, guest.id);
  assert.ok(await create.isVisible());
  page.once('dialog', (dialog) => dialog.accept());
  await create.click();
  await button(page, 'Open file on Image').waitFor({ state: 'attached' });
  const clean = await state(page);
  assert.equal(clean.title, 'Sound design');
  assert.equal(clean.timeline.loop, false);
  assert.equal(clean.timeline.range, null);
  assert.equal(clean.duration, 0);
  assert.equal(clean.media.length, 0);
  assert.equal(clean.total, 0);
  assert.ok(clean.tracks.every((t) => !t.armed));
  assert.equal(clean.tracks[0].name, 'Glass');
});
