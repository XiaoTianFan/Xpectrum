import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { workspace, distribution, wav } from './agent-fixtures.mjs';
import { filmFixtures } from './console-film-fixture.mjs';

const ridges = () => readFile(new URL('../src/components/sonify/Ridges.png', import.meta.url));
const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const editRange = [
  { type: 'time', start: 0.2, end: 0.5 },
  { type: 'time', start: 0.6, end: 0.94 },
];

test('sonification is local, discoverable and honors the normal agent review and undo lifecycle', async (t) => {
  const { page, call, fail, ok } = await workspace(t);
  const source = { text: '雨. echo, rain. Echo.' };
  assert.ok(await page.evaluate(async () => (await xpectrum.openapi()).paths['/v1/sonify'].post['x-local-only']));
  await fail('sonify', { source: { url: 'https://external.invalid/words' } });
  await fail('sonify', { source, settings: { seconds: 301 } });
  await fail('sonify', { source: { name: '../image.jpg', base64: 'abc=' } });
  const fresh = await call('sonify', { source, settings: { seconds: 1.1, width: 0 } });
  assert.equal(fresh.frames, 52800);
  assert.equal(fresh.channels, 1);
  assert.equal(fresh.mapping, 'tones');
  assert.equal(fresh.output, 'track');
  await fail('sonify', { source, output: 'layer', ifRevision: 'wrong' }, 'STALE_REVISION');
  const image = { base64: (await ridges()).toString('base64'), name: 'Ridges.png', mime: 'image/png' };
  const sel = await call('select', { regions: editRange });
  const mask = await call('sonify', {
    source: image,
    output: 'mask',
    settings: { mapping: 'fft', tile: 32, depth: 20 },
  });
  assert.ok(mask.previewId);
  assert.equal(mask.sourceRevision, fresh.revision);
  assert.equal((await call('state')).revision, fresh.revision);
  assert.equal((await call('graph', { previewId: mask.previewId })).resource.mimeType, 'image/png');
  const edited = await call('apply', { previewId: mask.previewId });
  assert.equal(edited.revision, mask.revision);
  assert.deepEqual(edited.selection.regions, sel.regions);
  const undo = await call('history', { action: 'undo' });
  assert.equal(undo.revision, fresh.revision);
  assert.deepEqual(undo.selection.regions, sel.regions);
  const layer = await call('sonify', { source, output: 'layer', settings: { mapping: 'bits', level: -14 } });
  assert.equal((await call('audio', { previewId: layer.previewId })).resource.mimeType, 'audio/wav');
  await call('discard', { previewId: layer.previewId });
  assert.equal((await call('state')).tracks.length, 1);
  const img = await call('sonify', { source: image, settings: { seconds: 0.6, trace: true, bands: 2 } });
  assert.equal(img.frames, 28800);
  assert.equal(img.channels, 2);
  ok();
});

test('the mobile editor opens local files, queues sources, plays, scrubs, cancels, creates a track and edits a selection', async (t) => {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + '/studio/');
  const pick = (files) => page.locator('#workspace-file-input').setInputFiles(files);
  const dialog = page.getByRole('dialog', { name: 'Media to sound' });
  const tap = (name) => button(dialog, name).tap();
  const select = (label, value) => dialog.getByLabel(label, { exact: true }).selectOption(value);
  const ready = () => dialog.locator('button[aria-label="Play preview"]:enabled').waitFor();
  const closed = () => dialog.waitFor({ state: 'hidden' });
  const call = (cmd, args = {}) => page.evaluate(([name, x]) => xpectrum.call(name, x), [cmd, args]);
  await page.locator('.open-button').tap();
  await button(page.locator('.studio-menu'), 'Media to sound').tap();
  await ready();
  assert.equal(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth), true);
  await select('Mapping', 'edges');
  await ready();
  await dialog.getByLabel('Trace as tones').check();
  await ready();
  await tap('Loop preview');
  await tap('Play preview');
  await page.waitForFunction(() => +document.querySelector('.mts-transport input').value > 0.01);
  await tap('Pause preview');
  await dialog.locator('.mts-plot canvas').tap();
  const fraction = Number(await dialog.getByLabel('Seek sound preview').inputValue());
  assert.ok(fraction > 0.43 && fraction < 0.57);
  await tap('Reset mapping');
  await ready();
  assert.equal(await dialog.getByLabel('Mapping', { exact: true }).inputValue(), 'scan');
  await page.keyboard.press('Escape');
  await closed();
  assert.equal((await call('state')).tracks.length, 0);
  const picture = { name: 'Photo.PNG', mimeType: 'image/png', buffer: await ridges() };
  const text = { name: 'Poem.txt', mimeType: 'text/plain', buffer: Buffer.from('Water, 雨') };
  await pick([picture, text]);
  await ready();
  await tap('Skip');
  await dialog.getByText('Poem.txt').waitFor();
  await ready();
  await select('Mapping', 'print');
  await ready();
  await dialog.getByLabel('Duration value').fill('1.2');
  await ready();
  await tap('Create track');
  await closed();
  const original = await call('state');
  assert.equal(original.tracks.length, 1);
  assert.equal(original.tracks[0].duration, 1.2);
  const region = await call('select', { regions: editRange });
  await pick(picture);
  await ready();
  await select('Output', 'layer');
  await ready();
  await tap('Original');
  await tap('Original');
  await tap('Apply edit');
  await closed();
  const changed = await call('state');
  assert.equal(changed.tracks.length, 1);
  assert.notEqual(changed.revision, original.revision);
  assert.deepEqual(changed.selection.regions, region.regions);
  assert.equal((await call('history', { action: 'undo' })).revision, original.revision);
  await pick({ name: 'input.WAV', mimeType: 'text/plain', buffer: wav(1) });
  await page.waitForFunction(async () => (await xpectrum.call('state')).tracks.length === 2);
  assert.ok(!(await dialog.isVisible()));
  assert.deepEqual(errors, []);
  assert.ok(requests.every((item) => item.startsWith('GET ')));
});

test('a silent film opens for sonification; the same frames with two soundtracks give identical samples', async (t) => {
  const { page, call, ok } = await workspace(t);
  const { one, silent } = await filmFixtures(page);
  await page.locator('#workspace-file-input').setInputFiles(silent);
  const modal = page.getByRole('dialog', { name: 'Media to sound' });
  await modal.locator('button[aria-label="Play preview"]:enabled').waitFor();
  for (const mapping of ['exposure', 'hue', 'slit', 'motion']) {
    await modal.getByLabel('Mapping', { exact: true }).selectOption(mapping);
    await modal.locator('button[aria-label="Play preview"]:enabled').waitFor();
    assert.equal(await button(modal, 'Create track').isEnabled(), true);
  }
  await button(modal, 'Create track').click();
  await modal.waitFor({ state: 'hidden' });
  const silentAudio = await call('audio', { depth: 32, end: 3 });
  const opened = await call('open', {
    files: [{ name: one.name, mime: one.mimeType, base64: one.buffer.toString('base64') }],
  });
  const input = opened.activeTrack;
  assert.equal(opened.tracks.find((v) => v.id === input).audioTracks.length, 2);
  const derived = await call('sonify', { source: { fromTrack: input } });
  assert.equal(derived.mapping, 'motion');
  const audio = await call('audio', { depth: 32, end: 3 });
  assert.ok(
    silentAudio.base64 && silentAudio.base64 === audio.base64,
    'picture-only samples depend on the soundtrack',
  );
  const excerpt = await call('sonify', {
    source: { fromTrack: input },
    start: 0.5,
    end: 2,
    settings: { mapping: 'hue' },
  });
  assert.equal(excerpt.duration, 1.5);
  ok();
});

test('replacing a pending render, bad image recovery, excerpt cache and Original comparison', async (t) => {
  const { page, ok } = await workspace(t);
  const { silent } = await filmFixtures(page);
  const modal = page.getByRole('dialog', { name: 'Media to sound' });
  const press = (name) => button(modal, name).click();
  const field = (name) => modal.getByLabel(name, { exact: true });
  const choose = (file) => modal.locator('input[type=file]').setInputFiles(file);
  const ready = () => modal.locator('button[aria-label="Play preview"]:enabled').waitFor();
  const chart = () => modal.locator('.mts-plot canvas').evaluate((canvas) => canvas.toDataURL());
  const waitForChart = (data) =>
    page.waitForFunction((value) => document.querySelector('.mts-plot canvas').toDataURL() === value, data);
  await page.locator('.open-button').click();
  await button(page.locator('.studio-menu'), 'Media to sound').click();
  await ready();
  const initial = await chart();
  await field('Mapping').selectOption('fft');
  await field('Duration value').fill('40');
  await field('Duration value').fill('0.6');
  await ready();
  assert.notEqual(await chart(), initial);
  await press('Reset mapping');
  await ready();
  await waitForChart(initial);

  await choose({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.of(0, 1, 2) });
  await modal.getByText(/could not open that picture/i).waitFor();
  assert.ok(await button(modal, 'Create track').isDisabled());
  await press('Text');
  await field('Text to sonify').fill('Ridges. 雨. Ridges.');
  await field('Mapping').selectOption('print');
  await ready();
  const phrase = await chart();
  await press('Video');
  await choose(silent);
  await ready();
  await field('Video in').fill('0.5');
  await field('Video out').fill('2.5');
  await field('Mapping').selectOption('slit');
  await ready();
  assert.equal(await field('Duration value').inputValue(), '2');
  const movie = await chart();
  await press('Text');
  await ready();
  await waitForChart(phrase);
  await press('Video');
  await ready();
  await waitForChart(movie);
  assert.equal(await field('Video in').inputValue(), '0.5');
  assert.equal(await field('Video out').inputValue(), '2.5');
  await press('Create track');
  await modal.waitFor({ state: 'hidden' });
  await button(page, 'Media to sound').click();
  await ready();
  assert.equal(await field('Mapping').inputValue(), 'slit');
  await waitForChart(movie);
  await field('Output').selectOption('layer');
  await ready();
  const wet = await chart();
  await press('Original');
  await page.waitForFunction((value) => document.querySelector('.mts-plot canvas').toDataURL() !== value, wet);
  await press('Original');
  await waitForChart(wet);
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  ok();
});
