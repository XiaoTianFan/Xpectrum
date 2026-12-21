// Exercises the actual production bundles, worklet, DOM and download path.
// The browser receives a generated stereo WAV as a virtual microphone.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { distribution, wav } from './agent-fixtures.mjs';
import { executable } from './agent-host.mjs';

const file = (name, duration = 3, rate = 48000) => ({
  name: name + '.wav',
  mimeType: 'audio/wav',
  buffer: wav(duration, 1, rate),
});
async function workspace(t, touch = false) {
  const { url, requests } = await distribution(t, false);
  const dir = await mkdtemp(join(tmpdir(), 'xpectrum-console-'));
  const mic = join(dir, 'input.wav');
  await writeFile(mic, wav(6));
  const browser = await chromium.launch({
    executablePath: executable(),
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--use-file-for-fake-audio-capture=' + mic,
    ],
  });
  const page = await browser.newPage({
    viewport: touch ? { width: 390, height: 844 } : { width: 1536, height: 1024 },
    hasTouch: touch,
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('dialog', (dialog) => dialog.accept());
  t.after(async () => {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((r) => !r.startsWith('GET ')),
      [],
    );
  });
  // Count capture requests and device releases. Leave capture on the
  // browser's real track and worklet pipeline, even on the denial retry.
  await page.addInitScript(() => {
    window.requests = [];
    window.inputs = [];
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (args) => {
      window.requests.push(args);
      if (window.access === 'deny') throw new DOMException('Denied', 'NotAllowedError');
      if (window.access === 'wait') await new Promise((resolve) => (window.grant = resolve));
      const stream = await original(args);
      window.inputs.push(stream.getAudioTracks()[0]);
      return stream;
    };
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Console').first().waitFor();
  const load = async (...files) => {
    await button('Open').click();
    const pick = page.waitForEvent('filechooser');
    await button('Open files').click();
    await (await pick).setFiles(files);
    await button('Open another').waitFor();
    await button('Console').click();
    await page
      .locator('.audio-clip')
      .nth(files.length - 1)
      .waitFor();
  };
  const download = async (name) => {
    const pending = page.waitForEvent('download');
    await button(name).click();
    return readFile(await (await pending).path());
  };
  const save = async () => {
    await button('Open another').click();
    await button('Save session').click();
    const data = await download('Save session');
    assert.equal(data.toString('ascii', 0, 8), 'XPECTR01');
    const offset = 12 + data.readUInt32LE(8);
    const { documents, project } = JSON.parse(data.subarray(12, offset));
    return { data, offset, documents, project };
  };
  const states = () => page.evaluate(() => window.inputs.map((t) => t.readyState));
  const range = async () => {
    const r = await page.locator('.time-ruler').boundingBox();
    await page.mouse.move(r.x + r.width * 0.2, r.y + 14);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width * 0.45, r.y + 14, { steps: 6 });
    await page.mouse.up();
    await page.locator('.range-edit').waitFor();
  };
  return { page, button, load, save, download, states, range };
}

test('Open, check, cancel, retry and record into Editor on a touch screen', async (t) => {
  const { page, button, states } = await workspace(t, true);
  await button('Open or record').tap();
  await button('Record audio').tap();
  assert.equal(await page.evaluate(() => window.requests.length), 0);
  await page.evaluate(() => (window.access = 'deny'));
  await button('Start recording').tap();
  await page.locator('.studio-error').waitFor();
  assert.match(await page.locator('.studio-error').innerText(), /blocked/);
  await page.evaluate(() => (window.access = 'wait'));
  await button('Check input').tap();
  await page.waitForFunction(() => !!window.grant);
  await button('Cancel').tap();
  await page.evaluate(() => window.grant());
  await page.waitForFunction(() => window.inputs[0]?.readyState === 'ended');
  await page.evaluate(() => (window.access = 'allow'));
  await page.getByLabel('Take name').fill('Vocal');
  await page.getByLabel('Channels').selectOption('0');
  await button('Check input').tap();
  await button('Release input').waitFor();
  await button('Start recording').tap();
  await button('Stop and keep').waitFor();
  await page.waitForFunction(() => document.querySelector('.take-status')?.textContent?.startsWith('0:01'));
  await button('Stop and keep').tap();
  await page.locator('button[title*="Vocal.wav"]').first().waitFor();
  assert.deepEqual(await states(), ['ended', 'ended']);
  const requests = await page.evaluate(() => window.requests);
  assert.equal(requests.length, 3);
  for (const { audio } of requests)
    for (const field of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) assert.equal(audio[field], false);
  await button('Console').tap();
  await page.locator('.audio-clip').waitFor();
  await button('Play').tap();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.15);
  await button('Stop').tap();
  assert.equal(await page.evaluate(() => window.requests.length), 3);
});

test('closing the last file keeps a recording setup and its audio-free template can capture another take', async (t) => {
  const { page, button, load, download, save, states } = await workspace(t);
  await load(file('Lead'));
  await button('Bus').click();
  await button('Aux').click();
  await button('Arm Lead').click();
  await page.getByLabel('Output · Lead', { exact: true }).selectOption({ label: 'Bus 1' });
  await button('Open another').click();
  await button('Save session').click();
  await page.getByLabel('Mixer template only').check();
  const template = await download('Save template');
  assert.equal(template.length, 12 + template.readUInt32LE(8));
  assert.equal(await page.locator('.audio-clip').count(), 1);
  await button('Editor').click();
  await button('Close current recording').click();
  await button('Console').click();
  await button('Arm Lead').waitFor();
  assert.equal(await page.locator('.channel-strip').count(), 4);
  assert.equal(await page.locator('.audio-clip').count(), 0);
  await button('Open').click();
  await button('New session').click();
  assert.equal(await page.locator('.channel-strip').count(), 1);
  await page.getByLabel('Open Xpectrum session').setInputFiles({
    name: 'Tracking.xpectrum',
    mimeType: 'application/octet-stream',
    buffer: template,
  });
  await button('Arm Lead').waitFor();
  assert.equal(await button('Arm Lead').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.channel-strip').count(), 4);
  assert.equal(await page.locator('.audio-clip').count(), 0);
  assert.deepEqual(await states(), []);
  await button('Record').click();
  await button('Start recording').click();
  await button('Finish recording').waitFor();
  await page.waitForFunction(() => document.querySelector('.take-status')?.textContent?.startsWith('0:01'));
  await button('Stop and keep').click();
  await button('Record').waitFor();
  const { documents, project } = await save();
  assert.deepEqual(await states(), ['ended']);
  assert.equal(documents.length, 1);
  assert.equal(project.tracks.length, 4);
  assert.equal(project.clips.length, 1);
  assert.equal(project.clips[0].track, project.tracks[0].id);
  assert.equal(project.tracks[0].output, project.tracks[1].id);
});

test('Meters can inspect a live take without opening a second stream or turning on monitoring', async (t) => {
  const { page, button, states } = await workspace(t);
  await page.evaluate(() => {
    window.readings = [];
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (this.canvas.closest('[data-meter]') && text.endsWith?.(' Hz')) window.readings.push(text);
      return original.call(this, text, ...args);
    };
  });
  await button('Console').click();
  await button('Record').click();
  await page.getByLabel('Take name').fill('Guide');
  await button('Start recording').click();
  await button('Finish recording').waitFor();
  await button('Meters').click();
  const pick = page.getByLabel('Console meter source');
  await pick.selectOption({ label: 'Input · Guide' });
  await page.waitForFunction(() => window.readings.some((t) => Math.abs(parseFloat(t) - 440) < 1));
  assert.deepEqual(await states(), ['live']);
  assert.equal(await page.evaluate(() => window.requests.length), 1);
  await button('Stop and keep').click();
  await button('Record').waitFor();
  assert.equal(await pick.inputValue(), 'master');
  assert.deepEqual(await states(), ['ended']);
  await button('Editor').click();
  await page.locator('button[title*="Guide.wav"]').first().waitFor();
});

test('punch onto two armed lanes is a single reversible edit with sample-aligned, independent inputs', async (t) => {
  const { page, button, load, save, range, states } = await workspace(t);
  await load(file('Left', 6), file('Right', 5));
  for (const [index, name] of ['Left', 'Right'].entries()) {
    await button('Track settings · ' + name).click();
    await page.getByLabel('Record input').selectOption(String(index));
    await button('Done').click();
    await button('Arm ' + name).click();
  }
  await range();
  await button('Record').click();
  await page.getByLabel('Sample rate').selectOption('48000');
  await page.getByLabel('Punch range').check();
  await page.getByLabel('Count-in').check();
  await page.getByLabel('Input monitoring').check();
  await page.getByLabel('Monitor path').selectOption('mix');
  await page.getByLabel('Overlap').selectOption('replace');
  await button('Start recording').click();
  await button('Finish recording').waitFor();
  await button('Mute input monitoring').click();
  await button('Resume input monitoring').click();
  await button('Mute input monitoring').waitFor();
  await page.locator('.audio-clip').nth(5).waitFor();
  assert.deepEqual(await states(), ['ended']);
  const { data, offset, project, documents } = await save();
  assert.equal(documents.length, 4);
  const first = Math.round(project.range.start * 48000),
    last = Math.round(project.range.end * 48000);
  let pos = offset;
  const levels = [];
  for (const [i, doc] of documents.entries()) {
    const end = pos + 4 * doc.frames * doc.channels;
    if (i >= 2) {
      assert.equal(doc.channels, 1);
      assert.equal(doc.rate, 48000);
      assert.equal(doc.frames, last - first);
      const clip = project.clips.find((c) => c.source === doc.id);
      assert.equal(clip.track, project.tracks[i - 2].id);
      assert.equal(clip.start, first / 48000);
      assert.equal(clip.fadeIn, 0.004);
      assert.equal(clip.fadeOut, 0.004);
      let ss = 0;
      for (let at = pos; at < end; at += 4) ss += data.readFloatLE(at) ** 2;
      levels.push(Math.sqrt(ss / doc.frames));
    }
    pos = end;
  }
  assert.equal(pos, data.length);
  assert.ok(levels[0] > 1.3 * levels[1] && levels[1] > 0.02, 'a stereo pair should retain independent channel content');
  await page.locator('.desk-toolbar [aria-label^="Undo"]').click();
  assert.equal(await page.locator('.audio-clip').count(), 2);
  await page.locator('.desk-toolbar [aria-label^="Redo"]').click();
  assert.equal(await page.locator('.audio-clip').count(), 6);
});

test('Editor return feeds a bus exactly once and the saved session can switch back to live', async (t) => {
  const { page, button, load, save, download } = await workspace(t);
  const input = file('Flute', 3.7);
  await load(input);
  await button('Bus').click();
  await button('Aux').click();
  await page.getByLabel('Output · Flute').selectOption({ label: 'Bus 1' });
  await button('Edit Bus 1 in Editor').click();
  await page.locator('.print-status').waitFor();
  const render = async (level) => {
    await button('Mixdown').click();
    await page.getByLabel('Render rate').selectOption('48000');
    await button('Render and export').click();
    const wav = await download('Export WAV');
    await button('Done').click();
    const at = wav.indexOf('data', 36) + 8;
    assert.equal(wav.readUInt16LE(20), 3);
    assert.equal(wav.readUInt32LE(24), 48000);
    assert.equal(wav.readUInt16LE(34), 32);
    assert.equal(wav.length - at, (input.buffer.length - 44) * 2);
    let error = 0;
    for (let i = 0; i < wav.length - at; i += 4) {
      const target = (level * input.buffer.readInt16LE(44 + i / 2)) / 32768;
      error = Math.max(error, Math.abs(wav.readFloatLE(i + at) - target));
    }
    assert.ok(error < 2e-8, 'unexpected gain or duplicate signal path (' + error + ')');
  };
  await button('Console').click();
  await render(1);
  await button('Editor').click();
  await page.locator('.print-status').waitFor();
  await page.evaluate(async () => {
    const api = window.xpectrum;
    const { previewId } = await api.call('gain', { gainDb: -6, scope: 'all' });
    await api.call('apply', { previewId });
  });
  await button('Use live mix').waitFor();
  await button('Console').click();
  await render(10 ** -0.3);
  const { data, project } = await save();
  assert.deepEqual(
    project.tracks.map((t) => t.kind),
    ['audio', 'bus', 'aux', 'master'],
  );
  const open = async (buffer) => {
    await page
      .getByLabel('Open Xpectrum session')
      .setInputFiles({ name: 'Take.xpectrum', mimeType: 'application/octet-stream', buffer });
    await page.locator('.import-progress').waitFor({ state: 'hidden' });
  };
  await open(data.subarray(0, data.length - 6));
  await page.getByRole('alert').waitFor();
  await button('Dismiss warning').click();
  await render(10 ** -0.3);
  await open(data);
  await render(10 ** -0.3);
  await button('Editor').click();
  await page.locator('button[title*="Bus 1.wav"]').first().click();
  await button('Use live mix').click();
  await button('Console').click();
  await render(1);
  assert.equal(await page.evaluate(() => window.requests.length), 0);
});

test('editing and live metering follow the active transport without microphone capture', async (t) => {
  const { page, button, load, range } = await workspace(t);
  await load(file('Voice', 8, 44100), file('Guide', 6));
  const clips = page.locator('.audio-clip');
  await clips.first().dblclick({ position: { x: 120, y: 25 } });
  await page.getByLabel('Timeline start').fill('.1');
  await page.keyboard.press('Tab');
  await button('Done').click();
  await clips.nth(1).click({ position: { x: 280, y: 27 } });
  await button('Split at playhead (S)').click();
  await button('Duplicate clip').click();
  assert.equal(await clips.count(), 4);
  await button('Delete clip').click();
  assert.equal(await clips.count(), 3);
  await range();
  await button('Loop').click();
  await button('Aux').click();
  await button('Sends · Voice').click();
  await button('Add send').click();
  await button('Done').click();
  await button('Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 1.9);
  await button('Meters').click();
  await page.getByLabel('Console meter source').selectOption({ label: 'Console · Aux 1' });
  await button('Pause').first().waitFor();
  await button('Console').click();
  await button('Stop').click();
  assert.equal(await page.evaluate(() => window.requests.length), 0);
});

test('group touch edits keep timing and automation values survive session save', async (t) => {
  const { page, button, load, save } = await workspace(t, true);
  await load(file('Voice', 6), file('Guitar', 5));
  // The first imported clip is selected on entry.
  await page.keyboard.press('Escape');
  await button('Select multiple clips').tap();
  for (const name of ['Voice', 'Guitar']) await button('Clip ' + name + '.wav').tap({ position: { x: 44, y: 23 } });
  await button('Select multiple clips').tap();
  assert.equal(await page.locator('.audio-clip[aria-pressed=true]').count(), 2);
  await page.keyboard.press('Control+d');
  assert.equal(await page.locator('.audio-clip').count(), 4);
  await page.keyboard.press('Control+z');
  assert.equal(await page.locator('.audio-clip').count(), 2);
  await page.keyboard.press('Control+y');
  assert.equal(await page.locator('.audio-clip').count(), 4);
  await button('Inserts · Voice').tap();
  const field = page.getByRole('spinbutton', { name: 'Low cut value' });
  const control = page.getByRole('slider', { name: 'Low cut' });
  await field.fill('245');
  await field.press('Enter');
  assert.equal(await control.inputValue(), '245');
  await control.tap();
  await control.tap();
  await page.waitForFunction(() => document.querySelector('[aria-label="Low cut value"]').value === '0');
  await button('Automation').tap();
  await button('Draw gain').tap();
  await page.locator('.automation-lane').tap({ position: { x: 56, y: 26 } });
  await button('Track settings · Voice').tap();
  await button('Automation').tap();
  for (const [label, value] of [
    ['Time of gain point 1', '2.125'],
    ['Value of gain point 1', '-4.5'],
  ]) {
    const entry = page.getByRole('spinbutton', { name: label });
    await entry.fill(value);
    await entry.press('Enter');
  }
  await button('Done').tap();
  const { project } = await save();
  assert.deepEqual(
    project.clips.map((c) => c.start),
    [0, 0, 6, 6],
  );
  assert.deepEqual(project.tracks[0].mix.curves.gain, [{ time: 2.125, value: -4.5 }]);
});
