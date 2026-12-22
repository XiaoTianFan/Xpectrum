// Small deterministic movies built entirely in the test. Exercise the same
// import, transport, undo and save paths used by a local browser session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { distribution, wav } from './agent-fixtures.mjs';

function chunk(type, ...parts) {
  const data = Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part) : part)));
  const header = Buffer.alloc(8);
  header.write(type);
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length & 1)]);
}

function movie(name, frames) {
  const picture = Buffer.alloc(56);
  picture.write('vidsMJPG');
  picture.writeUInt32LE(1, 20);
  picture.writeUInt32LE(2, 24);
  const audio = wav(3);
  const alternate = wav(3, 0.2);
  const stream = chunk('LIST', 'strl', chunk('strh', 'auds', Buffer.alloc(52)), chunk('strf', audio.subarray(20, 36)));
  const header = chunk('LIST', 'hdrl', chunk('LIST', 'strl', chunk('strh', picture)), stream, stream);
  const images = [...frames, ...frames].map((frame) => chunk('00dc', frame));
  const body = chunk(
    'LIST',
    'movi',
    ...images,
    chunk('01wb', audio.subarray(44)),
    chunk('02wb', alternate.subarray(44)),
  );
  return { name: name + '.avi', mimeType: 'video/x-msvideo', buffer: chunk('RIFF', 'AVI ', header, body) };
}

async function workspace(t) {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 1350, height: 920 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (dialog) => dialog.accept());
  page.setDefaultTimeout(15000);
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((request) => !request.startsWith('GET ')),
      [],
    );
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const jpegs = await page.evaluate(() =>
    ['#f00', '#0f0', '#00f'].map((color) => {
      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 54;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 96, 54);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    }),
  );
  const frames = jpegs.map((frame) => Buffer.from(frame, 'base64'));
  const one = movie('Camera A', frames);
  const two = movie('Camera B', frames.slice().reverse());
  const pick = async (name, ...files) => {
    const chooser = page.waitForEvent('filechooser');
    await button(name).click();
    await (await chooser).setFiles(files);
  };
  await button('Open').click();
  await pick('Open files', one);
  await button('Open another').waitFor();
  const picture = (channel) =>
    page.waitForFunction((channel) => {
      const canvas = document.querySelector('.picture-window canvas:not([hidden])');
      return !!canvas && canvas.getContext('2d').getImageData(4, 4, 1, 1).data[channel] > 220;
    }, channel);
  await picture(0);
  return { page, button, picture, pick, one, two };
}

const position = (page, label) => page.locator('input[aria-label="' + label + '"]');
async function seek(page, label, value) {
  await position(page, label).evaluate((el, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(value));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
const advance = (page, label, min) =>
  page.waitForFunction(
    ({ label, min }) => document.querySelector('input[aria-label="' + label + '"]').valueAsNumber > min,
    { label, min },
  );

test('picture follows both clocks, pause modes, loop wraps and a shared playback cue', async (t) => {
  const { page, button, picture } = await workspace(t);
  const preference = button('Playhead on pause');
  assert.equal(await preference.getAttribute('data-mode'), 'stay');
  await button('Play').click();
  await advance(page, 'Seek', 9);
  await button('Pause').click();
  assert.ok(Number(await position(page, 'Seek').inputValue()) >= 9);
  await preference.click();
  await button('Return to play start').click();
  await seek(page, 'Seek', 20);
  await picture(1);
  await button('Play').click();
  await advance(page, 'Seek', 38);
  await button('Pause').click();
  await picture(1);
  assert.ok(Math.abs(Number(await position(page, 'Seek').inputValue()) - 20) < 0.01);
  await button('Console').click();
  await page.locator('.video-clip').waitFor();
  assert.equal(await preference.getAttribute('data-mode'), 'return');
  await button('Loop').click();
  await seek(page, 'Console position', 2.7);
  await picture(2);
  await button('Play').click();
  await page.waitForFunction(() => document.querySelector('input[aria-label="Console position"]').valueAsNumber < 1);
  await button('Pause').click();
  await picture(2);
  assert.ok(Math.abs(Number(await position(page, 'Console position').inputValue()) - 2.7) < 0.001);
  await button('Loop').click();
  await seek(page, 'Console position', 1.7);
  await button('Play').click();
  // A suspended device can take a few ticks to resume. Observe playback
  // before waiting for its natural end and returned cue.
  await advance(page, 'Console position', 1.9);
  await button('Play').waitFor();
  await picture(0);
  assert.ok(Math.abs(Number(await position(page, 'Console position').inputValue()) - 1.7) < 0.001);
  await page.reload();
  assert.equal(await preference.getAttribute('data-mode'), 'return');
});

test('video lanes remain independent through adding, undo, switching soundtracks, closing and relinking', async (t) => {
  const { page, button, picture, pick, one, two } = await workspace(t);
  await button('Open another').click();
  await pick('Open files', two);
  await button('Console').click();
  const lanes = page.locator('[data-video-lane]');
  const audio = page.locator('[data-audio-lane]');
  await lanes.nth(1).waitFor();
  assert.equal(await audio.count(), 2);
  await page.waitForFunction(() => {
    const frames = [...document.querySelectorAll('.video-clip canvas')];
    return (
      frames.length === 2 &&
      frames.every((c) => c.width > 5 && c.getContext('2d').getImageData(4, 4, 1, 1).data[3] === 255)
    );
  });
  await button('Undo · Add files').click();
  assert.equal(await lanes.count(), 1);
  assert.equal(await audio.count(), 1);
  await button('Redo · Add files').click();
  await lanes.nth(1).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await lanes.nth(1).locator('.video-clip').tap();
  await picture(2);
  assert.equal(await page.locator('[data-video-enabled=true]').count(), 1);
  await button('Hide video').tap();
  assert.equal(await page.locator('.picture-window').count(), 0);
  await lanes.nth(1).locator('.video-head').tap();
  await picture(2);
  await page.setViewportSize({ width: 1350, height: 920 });
  await button('Editor').first().click();
  await page.locator('#audio-track').selectOption('1');
  await page.waitForFunction(() => document.querySelector('#audio-track')?.value === '1');
  await button('Console').click();
  await picture(2);
  assert.equal(await lanes.count(), 2);
  await audio
    .nth(1)
    .getByRole('button', { name: /^Track settings/ })
    .click();
  await button('Remove channel').click();
  assert.equal(await audio.count(), 1);
  assert.equal(await lanes.count(), 2);
  await picture(2);
  await button('Undo · Remove audio').click();
  assert.equal(await audio.count(), 2);
  // A picture can sit immediately above the matching sound, without
  // gaining its own audio strip or changing which movie is playing.
  await lanes.nth(1).locator('.video-head').press('Alt+ArrowDown');
  const layout = () =>
    page
      .locator('.arrange-row')
      .evaluateAll((ns) => ns.map((n) => (n.hasAttribute('data-video-lane') ? 'video' : 'audio')));
  assert.deepEqual(await layout(), ['video', 'audio', 'video', 'audio', 'audio']);
  await lanes.nth(1).locator('.row-edge').press('ArrowDown');
  await picture(2);
  await button('Open another').click();
  await button('Save session').click();
  const download = page.waitForEvent('download');
  await button('Save session').click();
  const data = await readFile(await (await download).path());
  const header = JSON.parse(data.subarray(12, 12 + data.readUInt32LE(8)));
  assert.deepEqual(
    header.project.videos.map((v) => v.enabled),
    [false, true],
  );
  await button('Editor').first().click();
  await button('Close current recording').click();
  await button('Console').click();
  await lanes.first().waitFor();
  assert.equal(await lanes.count(), 1);
  assert.equal(await audio.count(), 1);
  assert.equal(await page.locator('.picture-window').count(), 0);
  await button('Open another').click();
  await pick('Open session', { name: 'Video.xpectrum', mimeType: 'application/octet-stream', buffer: data });
  await lanes.nth(1).waitFor();
  assert.deepEqual(await layout(), ['video', 'audio', 'video', 'audio', 'audio']);
  assert.ok((await lanes.nth(1).boundingBox()).height > (await lanes.first().boundingBox()).height);
  assert.equal(await page.locator('.picture-window').count(), 0);
  const relink = async (file) => {
    const chooser = page.waitForEvent('filechooser');
    await lanes.nth(1).locator('.video-head').click();
    await (await chooser).setFiles(file);
  };
  await relink(one);
  await page.getByText('This file does not match', { exact: false }).waitFor();
  await button('Dismiss warning').click();
  await relink(two);
  await picture(2);
  assert.equal(await page.locator('[data-video-enabled=true]').count(), 1);
});
