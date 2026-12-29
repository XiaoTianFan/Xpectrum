// Verify what actually downloads from a production build. No mocked encoder,
// input permissions or uploaded media are needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Input, BufferSource, ALL_FORMATS } from 'mediabunny';
import { distribution, wav } from './agent-fixtures.mjs';
import { filmFixtures } from './console-film-fixture.mjs';

async function workspace(t, phone = false) {
  const { browser, url, requests } = await distribution(t);
  const page = await browser.newPage({
    viewport: phone ? { width: 390, height: 802 } : { width: 1380, height: 890 },
    hasTouch: phone,
  });
  const errors = [];
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('dialog', (dialog) => dialog.accept());
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((path) => !path.startsWith('GET ')),
      [],
    );
  });
  await page.addInitScript(() => {
    // Count real offline renders to catch accidentally repeated DSP work.
    window.mixRenders = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.type === 'render' && message.plan?.channels) window.mixRenders++;
      return post.call(this, message, ...args);
    };
  });
  await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: 'Mixdown' });
  const select = (name) => dialog.getByRole('combobox', { name, exact: true });
  const set = (name, text) => dialog.getByRole('spinbutton', { name, exact: true }).fill(String(text));
  const load = async (...clips) => {
    await button('Open').click();
    const pending = page.waitForEvent('filechooser');
    await button('Open files').click();
    await (await pending).setFiles(clips);
    await button('Open another').waitFor();
    await button('Console').click();
    await page
      .locator('.audio-clip')
      .nth(clips.length - 1)
      .waitFor();
  };
  const download = async (target = button('Render and export')) => {
    const pending = page.waitForEvent('download');
    await target.click();
    const file = await pending;
    const bytes = await readFile(await file.path());
    await button('Done').waitFor();
    return { name: file.suggestedFilename(), bytes };
  };
  const play = async () => {
    await button('Play audition').click();
    await button('Stop audition').waitFor();
  };
  return { page, button, dialog, select, set, load, download, play };
}

const file = (name, duration = 4, level = 1) => ({
  name: name + '.wav',
  mimeType: 'audio/wav',
  buffer: wav(duration, level),
});

test('Mixdown renders once for PCM audition, an exact left-channel range, AIFF and MP3', async (t) => {
  const { page, button, dialog, select, set, load, download, play } = await workspace(t);
  const take = file('Voice');
  await load(take, file('Guitar', 4, 0.5));
  const clip = await page.locator('.audio-clip').first().boundingBox();
  await button('Select region').click();
  const y = clip.y + clip.height / 2;
  await page.mouse.move(clip.x + clip.width / 4, y);
  await page.mouse.down();
  await page.mouse.move(clip.x + clip.width / 2, y, { steps: 5 });
  await page.mouse.up();
  const region = page.locator('.edit-region').first();
  await region.waitFor();
  const initial = await region.getAttribute('style');
  await button('Mixdown').click();
  await select('Channel').selectOption({ label: 'Voice' });
  await select('Range').selectOption('region');
  assert.match(await dialog.locator('footer').innerText(), /1\.0\d s/);
  await select('Range').selectOption('custom');
  await set('Start (s)', 1.125);
  await set('End (s)', 2.375);
  await select('Effect tails').selectOption('custom');
  await set('Tail length (s)', 0.125);
  await select('Render rate').selectOption('48000');
  await select('Sample rate').selectOption('48000');
  await select('Channels').selectOption('left');
  await select('Bit depth').selectOption('16');
  await select('Dither').selectOption('off');
  await dialog.getByLabel('File name').fill('Verse / L.wav');
  await play();
  await button('Audition Difference').click();
  assert.equal(await button('Audition Difference').getAttribute('aria-pressed'), 'true');
  await button('Stop audition').click();
  const { bytes, name } = await download();
  assert.equal(name, 'Verse - L.wav');
  assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt32LE(24), 48000);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.length, 44 + 1.375 * 48000 * 2);
  let mismatch = 0;
  for (let i = 0; i < 1.25 * 48000; i++)
    mismatch += Number(bytes.readInt16LE(44 + i * 2) !== take.buffer.readInt16LE(44 + (1.125 * 48000 + i) * 4));
  assert.equal(mismatch, 0, 'exact channel samples');
  assert.ok(
    bytes.subarray(44 + 1.25 * 48000 * 2).every((v) => !v),
    'tail contains no later clip audio',
  );
  const again = await download(page.getByRole('link', { name: 'Download again' }));
  assert.deepEqual(again.bytes, bytes);
  await select('Format').selectOption('aiff');
  await select('Sample rate').selectOption('44100');
  await select('Bit depth').selectOption('24');
  await select('Dither').selectOption('highpass');
  await select('Channels').selectOption('side');
  await select('Output level').selectOption('true');
  await set('Target (dBTP)', -3);
  await play();
  await button('Stop audition').click();
  const aiff = await download();
  assert.equal(aiff.name, 'Verse - L.aiff');
  assert.equal(aiff.bytes.toString('ascii', 8, 12), 'AIFF');
  assert.equal(aiff.bytes.readUInt16BE(20), 1);
  assert.equal(aiff.bytes.readUInt16BE(26), 24);
  assert.equal(aiff.bytes.readUInt32BE(22), Math.round(1.375 * 44100));
  let peak = 0;
  for (let i = 54; i + 2 < aiff.bytes.length; i += 3)
    peak = Math.max(peak, Math.abs(aiff.bytes.readIntBE(i, 3)) / 8388608);
  assert.ok(peak > 0.65 && peak < 0.709, 'normalized 24-bit side channel');
  assert.match(await dialog.getByRole('status').innerText(), /−?-?3\.00 dBTP/);
  await select('Format').selectOption('mp3');
  await select('Bit rate').selectOption('192');
  assert.equal(await select('Dither').count(), 0);
  assert.equal(await select('Bit depth').count(), 0);
  await play();
  assert.equal(await button('Audition Difference').count(), 0);
  await button('Stop audition').click();
  const mp3 = await download();
  assert.equal(mp3.name, 'Verse - L.mp3');
  assert.equal(mp3.bytes.readUInt16BE(0) & 0xfffe, 0xfffa);
  assert.equal(mp3.bytes[2] >> 4, 11, 'MPEG-1 Layer III, 192 kbps');
  assert.equal(await page.evaluate(() => window.mixRenders), 1);
  await button('Done').click();
  assert.equal(await page.locator('.audio-clip').count(), 2);
  assert.equal(await region.getAttribute('style'), initial);
});

test('small-screen Mixdown validates ranges and cancelling a render keeps its settings', async (t) => {
  const { page, button, dialog, select, set, load, download } = await workspace(t, true);
  await load(file('Small', 3));
  await button('Mixdown').tap();
  await select('Range').selectOption('custom');
  await set('Start (s)', 1.5);
  await set('End (s)', 1);
  assert.equal(await button('Render and export').isDisabled(), true);
  await dialog.getByRole('alert').waitFor();
  await set('End (s)', 2.25);
  await select('Output level').selectOption('sample');
  await set('Target (dBFS)', -4);
  await select('Sample rate').selectOption('96000');
  await select('Bit depth').selectOption('24');
  for (const viewport of [
    { width: 390, height: 802 },
    { width: 320, height: 562 },
    { width: 812, height: 340 },
  ]) {
    await page.setViewportSize(viewport);
    await page.waitForFunction(() => {
      const el = document.querySelector('.mix-dialog'),
        main = el.querySelector('.export-scroll');
      const footer = el.querySelector('footer').getBoundingClientRect();
      return (
        footer.bottom <= innerHeight &&
        footer.right <= innerWidth &&
        main.scrollWidth <= main.clientWidth + 1 &&
        main.clientHeight > 48
      );
    });
  }
  await page.setViewportSize({ width: 390, height: 802 });
  await dialog.evaluate((el) => {
    const watch = new MutationObserver(() => {
      const cancel = Array.from(el.querySelectorAll('footer button')).find((b) => b.textContent === 'Cancel');
      if (!cancel) return;
      watch.disconnect();
      cancel.click();
      window.mixCancelled = true;
    });
    watch.observe(el, { childList: true, subtree: true });
  });
  await button('Render and export').tap();
  await page.waitForFunction(() => window.mixCancelled);
  await button('Render and export').waitFor();
  assert.equal(await dialog.getByRole('alert').count(), 0);
  assert.equal(await select('Output level').inputValue(), 'sample');
  const { bytes } = await download();
  assert.equal(bytes.readUInt16LE(34), 24);
  assert.equal(bytes.readUInt32LE(24), 96000);
  assert.equal(bytes.length - 44, 0.75 * 96000 * 6);
  await button('Done').tap();
});

test('a trimmed Console movie receives one mixed soundtrack and the same picture cut', async (t) => {
  const { page, button, load, select, set, download } = await workspace(t);
  const { one } = await filmFixtures(page);
  await load(one);
  await button('Mixdown').click();
  await button('Video + audio').click();
  assert.equal(await select('Range').inputValue(), 'video');
  // VP9 is available in Chromium builds that omit AVC.
  const avc = await page.evaluate(
    async () =>
      !!window.VideoEncoder &&
      (
        await VideoEncoder.isConfigSupported({
          codec: 'avc1.42001f',
          width: 96,
          height: 54,
          bitrate: 300000,
          framerate: 2,
        })
      ).supported,
  );
  await select('Format').selectOption(avc ? 'mov' : 'webm');
  await select('Range').selectOption('custom');
  await set('Start (s)', 0.5);
  await set('End (s)', 2.5);
  await select('Effect tails').selectOption('1');
  assert.ok(await button('Render and export').isDisabled(), 'tail cannot extend beyond the linked picture');
  await select('Effect tails').selectOption('0');
  await select('Channels').selectOption('right');
  if (avc) await select('Bit depth').selectOption('24');
  const { bytes } = await download();
  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes) });
  try {
    const [audio] = await input.getAudioTracks();
    assert.equal((await input.getTracks()).length, 2);
    assert.equal(await audio.getNumberOfChannels(), 1);
    assert.equal(await audio.getSampleRate(), 48000);
    assert.equal(await audio.getCodec(), avc ? 'pcm-s24' : 'opus');
    const picture = await input.getPrimaryVideoTrack();
    assert.ok(Math.abs((await picture.computeDuration()) - 2) < 1e-4);
    assert.ok(Math.abs((await audio.computeDuration()) - 2) < (avc ? 1e-4 : 0.03));
  } finally {
    input.dispose();
  }
});

test('the shared file settings keep Editor export usable after Mixdown', async (t) => {
  const { page, button, load, download } = await workspace(t);
  await load(file('Verse', 1.75));
  await button('Mixdown').click();
  await button('Close mixdown').click();
  await button('Editor').click();
  await button('Export').click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('combobox', { name: 'Bit depth', exact: true }).selectOption('16');
  await dialog.getByRole('combobox', { name: 'Channels', exact: true }).selectOption('right');
  const { bytes } = await download(button('Export WAV'));
  assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.length, 44 + 1.75 * 48000 * 2);
});

test('Mixdown and Edit Master both close an active automation pass before taking the render snapshot', async (t) => {
  const { page, button, select, load, download } = await workspace(t);
  const media = file('Reference', 16, 0);
  // A fixed input makes stale gain or pan instantly apparent in the PCM.
  for (let i = 44; i < media.buffer.length; i += 2) media.buffer.writeInt16LE(4096, i);
  await load(media);
  await page.evaluate(() => xpectrum.ready);
  const call = (name, args = {}) => page.evaluate(([n, a]) => xpectrum.call(n, a), [name, args]);
  const control = (action, args) => call('console_transport', { action, ...args });
  const later = (at) =>
    page.waitForFunction((t) => +document.querySelector('[aria-label="Console position"]')?.value >= t, at);
  const latch = async (track, at, key, value) => {
    await control('mode', { track, automationMode: 'latch' });
    await control('play', { at });
    await later(at + 0.22);
    const moving = await control('adjust', { track, values: [{ key, value }] });
    assert.equal(moving.transport.automationPending, true);
    await later(moving.transport.seconds + 0.45);
  };
  const middle = async (track, key) => {
    const state = await call('console_state');
    assert.equal(state.transport.automationPending, false);
    assert.equal(state.history.undo, 'Record automation');
    const { points } = await call('console_parameters', { track, key });
    return (points[1].time + points.at(-2).time) * 0.5;
  };
  await latch('#1', 5, 'gain', -6.020599913);
  await button('Mixdown').click();
  const half = await middle('#1', 'gain');
  await select('Render rate').selectOption('48000');
  await select('Sample rate').selectOption('48000');
  await select('Bit depth').selectOption('16');
  await select('Dither').selectOption('off');
  const { bytes } = await download();
  const pcm = bytes.indexOf('data') + 8;
  assert.equal(bytes.readUInt16LE(22), 2);
  const at = (t) => bytes.readInt16LE(pcm + 4 * Math.round(t * 48000));
  assert.ok(Math.abs(at(1) - 4096) <= 1);
  assert.ok(Math.abs(at(half) - 2048) <= 1);
  assert.ok(Math.abs(at(14) - 4096) <= 1);
  await button('Done').click();

  await latch('master', 0.1, 'pan', 100);
  const print = button('Edit Master in Editor');
  await print.click();
  await print.waitFor({ state: 'hidden' });
  const pan = await middle('master', 'pan');
  const state = await call('console_state');
  assert.equal(state.focus.view, 'editor');
  assert.equal(state.media.at(-1).printOf, 'master');
  const { base64 } = await call('audio', { start: pan, end: pan + 0.05 });
  const excerpt = Buffer.from(base64, 'base64');
  const frame100 = excerpt.indexOf('data') + 8 + 100 * 4;
  assert.ok(Math.abs(excerpt.readInt16LE(frame100)) <= 1);
  assert.ok(Math.abs(excerpt.readInt16LE(frame100 + 2) - 4096) <= 1);
});
