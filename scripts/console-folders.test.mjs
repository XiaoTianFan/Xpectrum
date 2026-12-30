import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution, workspace } from './agent-fixtures.mjs';

test('folder and bus folder creation, collapse, assignment, audio setup and ungroup on a touch screen', async (t) => {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 1000, height: 940 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const box = page.locator('dialog[open]');
  const tap = (name, base = page) => base.getByRole('button', { name, exact: true }).first().tap();
  await page.goto(url + '/studio/');
  await tap('Console');
  await tap('Add tracks');
  await box.getByLabel('Number of tracks').fill('3');
  await box.getByLabel('Track name').fill('Chamber');
  await tap('Add 3 tracks', box);
  const rows = page.locator('[data-track-id]');
  assert.equal(await rows.count(), 4);
  await tap('Add tracks');
  await tap('Bus folder', box);
  await box.getByLabel('Folder name').fill('Orchestra');
  await box.getByRole('checkbox', { name: /Chamber 1/ }).check();
  await box.getByRole('checkbox', { name: /Chamber 2/ }).check();
  await tap('Add bus folder', box);
  await tap('Collapse Orchestra');
  assert.equal(await rows.count(), 2);
  assert.equal(await page.locator('[data-strip-id]').count(), 5);
  await tap('Expand Orchestra');
  await tap('Mute folder Orchestra');
  assert.equal(await page.getByRole('button', { name: 'Mute folder Orchestra' }).getAttribute('aria-pressed'), 'true');
  await tap('Track settings · Chamber 1');
  assert.equal(
    await box.getByRole('combobox', { name: 'Folder', exact: true }).locator('option:checked').innerText(),
    'Orchestra · Bus',
  );
  await box.getByLabel('Tempo follow').selectOption('music');
  await box.getByLabel('Source BPM').fill('88');
  await box.getByLabel('Source BPM').press('Enter');
  await page.keyboard.press('Escape');
  await tap('Add tracks');
  await tap('Folder', box);
  await box.getByLabel('Folder name').fill('Dry');
  await tap('Select all', box);
  await tap('Add folder', box);
  assert.equal(await page.locator('[data-folder-id]').count(), 2);
  await tap('Collapse Dry');
  assert.equal(await rows.count(), 4);
  await tap('Edit folder Orchestra');
  await tap('Ungroup…', box);
  await box.getByLabel('Remove the summing bus').check();
  await tap('Ungroup tracks', box);
  assert.equal(await page.locator('[data-strip-id]').count(), 4);
  assert.equal(await page.locator('[data-folder-id]').count(), 1);
  assert.deepEqual(errors, []);
});

test('local agents can stage a tempo map, source conform and routed folders, then inspect without networking', async (t) => {
  const { call, file, ok } = await workspace(t);
  await file();
  const track = (await call('console_state')).tracks[0].id;
  const points = [
    { time: 0, bpm: 120, shape: 'ramp' },
    { time: 1, bpm: 174, shape: 'step' },
    { time: 1.5, bpm: 90, shape: 'step' },
  ];
  const pending = await call('console_edit', {
    operations: [
      { op: 'tempo', points },
      { op: 'audioTempo', track, mode: 'rhythm', sourceBpm: 120 },
      { op: 'add', kind: 'instrument', alias: 'synth' },
      {
        op: 'folder',
        action: 'create',
        name: 'Voices',
        summing: true,
        members: [track, '@synth'],
        alias: 'voices',
        busAlias: 'sum',
      },
      { op: 'channel', track: '@sum', gain: -4 },
      { op: 'folder', action: 'edit', folder: '@voices', collapsed: true },
    ],
  });
  const stage = await call('console_state', { previewId: pending.previewId });
  assert.equal(stage.timeline.folders[0].bus, pending.aliases.sum);
  assert.equal(stage.timeline.folders[0].collapsed, true);
  assert.deepEqual(stage.timeline.tempo, points);
  assert.equal(stage.tracks[0].followTempo.mode, 'rhythm');
  assert.equal(stage.tracks[0].output, pending.aliases.sum);
  assert.equal(stage.tracks[1].output, pending.aliases.sum);
  assert.equal(stage.clips[0].stretch.mode, 'interval');
  assert.equal((await call('console_state')).timeline.folders, undefined);
  await call('console_review', { previewId: pending.previewId, action: 'apply' });
  const after = await call('console_state');
  assert.equal(after.timeline.tempoVisible, true);
  assert.equal(after.timeline.folders[0].name, 'Voices');
  await ok();
});
