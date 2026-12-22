// Exercise the production UI and its real AudioWorklet. Only the external
// MIDI device is virtual. No microphone or prerecorded audio is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { distribution } from './agent-fixtures.mjs';
import { executable } from './agent-host.mjs';

async function instrument(t, touch = false) {
  const { url, requests } = await distribution(t, false);
  const browser = await chromium.launch({ executablePath: executable() });
  const page = await browser.newPage({
    viewport: touch ? { width: 390, height: 844 } : { width: 1340, height: 850 },
    hasTouch: touch,
    isMobile: touch,
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('dialog', (d) => d.accept());
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((s) => !s.startsWith('GET ')),
      [],
    );
  });
  await page.addInitScript((mobile) => {
    window.inputs = [];
    window.events = [];
    window.frame = 0;
    window.loudest = 0;
    const input = {
      id: 'virtual-keys',
      name: 'Virtual keys',
      state: 'connected',
      open: async () => {},
      close: async () => {},
    };
    const access = { inputs: new Map([[input.id, input]]) };
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      value: mobile
        ? undefined
        : async (options) => {
            window.inputs.push(options);
            return access;
          },
    });
    window.sendMidi = (...data) => input.onmidimessage({ data: Uint8Array.from(data) });
    navigator.mediaDevices.getUserMedia = async () => {
      throw new Error('Instrument must not request a microphone.');
    };
    const Node = AudioWorkletNode;
    window.AudioWorkletNode = class extends Node {
      constructor(ctx, name, ...rest) {
        super(ctx, name, ...rest);
        if (name !== 'xpectrum-console') return;
        this.port.addEventListener('message', ({ data }) => {
          if (data.type === 'midi') window.events.push(data.frame);
          if (data.type === 'clock') window.frame = data.position;
        });
        this.port.start();
        const peak = ctx.createAnalyser();
        peak.fftSize = 4096;
        this.connect(peak);
        const values = new Float32Array(peak.fftSize);
        const timer = setInterval(() => {
          if (ctx.state === 'closed') {
            clearInterval(timer);
            return;
          }
          peak.getFloatTimeDomainData(values);
          for (const x of values) window.loudest = Math.max(window.loudest, Math.abs(x));
        }, 20);
      }
    };
  }, touch);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const action = async (name) => (touch ? button(name).tap() : button(name).click());
  const download = async (name) => {
    const [item] = await Promise.all([page.waitForEvent('download'), action(name)]);
    return readFile(await item.path());
  };
  const save = async () => {
    await action((await button('Open another').count()) ? 'Open another' : 'Open');
    await action('Save session');
    const file = await download('Save session');
    assert.equal(file.toString('ascii', 0, 8), 'XPECTR01');
    const manifest = JSON.parse(file.subarray(12, 12 + file.readUInt32LE(8)));
    assert.deepEqual(manifest.documents, []);
    return { file, track: manifest.project.tracks[0] };
  };
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await action('Console');
  await action('Add tracks');
  await action('Instrument');
  await page.getByLabel('Instrument preset').selectOption(touch ? 'studio' : 'grand');
  await action('Add 1 track');
  await page.locator('.midi-board').waitFor();
  assert.deepEqual(await page.evaluate(() => window.inputs), []);
  return { page, action, download, save };
}

test('MIDI record, sustain, expression, SMF, undo and sound from a reopened instrument-only session', async (t) => {
  const { page, action, download, save } = await instrument(t);
  await action('Edit instrument · Instrument 1');
  await page.getByLabel('Instrument preset').selectOption('tines');
  await action('Close');
  await action('MIDI input and files');
  await action('Connect MIDI input');
  await page.getByLabel('MIDI input device').waitFor();
  assert.deepEqual(await page.evaluate(() => window.inputs), [{ sysex: false }]);
  await action('Close');
  await action('Record MIDI');
  await page.keyboard.down('a');
  await page.evaluate(() => window.sendMidi(0x90, 67, 113));
  await page.waitForFunction(() => window.events.length >= 2 && window.loudest > 0.005);
  await page.evaluate(() => {
    window.sendMidi(0xb0, 64, 127);
    window.sendMidi(0xe0, 127, 127);
    window.sendMidi(0xb0, 1, 84);
    window.sendMidi(0x90, 67, 0);
  });
  await page.waitForFunction(() => window.events.length >= 4 && window.frame > window.events[3] + 4000);
  await page.evaluate(() => window.sendMidi(0xb0, 64, 0));
  await page.keyboard.up('a');
  await page.waitForFunction(() => window.events.length >= 6);
  await action('Stop MIDI recording');
  await page.locator('button[data-midi-clip].midi-clip').waitFor();
  const count = page.locator('.midi-note-count');
  assert.equal(await count.innerText(), '2 notes');
  await page.keyboard.press('Control+z');
  await page.locator('.midi-empty').waitFor();
  assert.equal(await count.innerText(), '0 notes');
  await page.keyboard.press('Control+Shift+z');
  await page.locator('.midi-clip').waitFor();
  await action('MIDI input and files');
  const midi = await download('Export .mid');
  assert.equal(midi.toString('ascii', 0, 4), 'MThd');
  assert.equal(midi.toString('ascii', 14, 18), 'MTrk');
  await page
    .getByLabel('Import MIDI file')
    .setInputFiles({ name: 'roundtrip.mid', mimeType: 'audio/midi', buffer: midi });
  await page.waitForFunction(() => document.querySelector('.midi-note-count')?.textContent.includes('4 notes'));
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.querySelector('.midi-note-count')?.textContent === '2 notes');
  const { file, track } = await save();
  assert.equal(track.kind, 'instrument');
  assert.equal(track.instrument.patch.preset, 'tines');
  const notes = track.instrument.notes;
  assert.deepEqual(
    notes.map((n) => n.pitch),
    [60, 67],
  );
  assert.equal(notes[1].velocity, 113);
  assert.ok(notes[1].duration > 0.015);
  assert.ok(notes[1].expression.some((e) => e.bend === 2 && e.modulation === 84));
  assert.doesNotMatch(file.toString(), /virtual-keys/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await action('Console');
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({ name: 'Piano.xpectrum', mimeType: 'application/octet-stream', buffer: file });
  await page.locator('.midi-clip').waitFor();
  await action('Return to start');
  await action('Play');
  await page.waitForFunction(() => window.loudest > 0.005);
  assert.deepEqual(await page.evaluate(() => window.inputs), []);
});

test('touch instrument can play and record a drum pad without external MIDI support', async (t) => {
  const { page, action } = await instrument(t, true);
  await action('MIDI input and files');
  await action('Open playable keys');
  await action('Record MIDI');
  await page.locator('[data-midi-key="36"]').tap();
  await page.waitForFunction(() => window.events.length >= 2 && window.loudest > 0.001);
  await action('Stop MIDI recording');
  await page.locator('.midi-clip').waitFor();
  assert.equal(await page.locator('.midi-note-count').innerText(), '1 note');
  assert.deepEqual(await page.evaluate(() => window.inputs), []);
});
