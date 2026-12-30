// Exercise the production UI and its real AudioWorklet. Only the external
// MIDI device is virtual. No microphone or prerecorded audio is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { distribution, wav } from './agent-fixtures.mjs';
import { executable } from './agent-host.mjs';

async function instrument(t, touch = false, preset = touch ? 'studio' : 'grand') {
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
    window.sentMidi = [];
    window.parts = [];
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
        const send = this.port.postMessage.bind(this.port);
        this.port.postMessage = (msg, ...rest) => {
          if (msg.type === 'midi') {
            window.sentMidi.push(msg.event);
            window.keyProbe?.(msg.event);
          }
          if (msg.type === 'play') window.parts.push({ count: msg.prepared?.size ?? 0, rate: ctx.sampleRate });
          if (msg.type === 'load')
            window.scheduled = msg.plan.channels.flatMap((c) => c.instrument?.notes ?? []).length;
          return send(msg, ...rest);
        };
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
  await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
  await action('Console');
  await action('Add tracks');
  await action('Instrument');
  if (preset === 'sampler') await action('Sampler');
  else await page.getByLabel('Instrument preset').selectOption(preset);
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

test('keys resize, right drag moves by fractional white keys and typing follows the displayed octave', async (t) => {
  const { page, action, save } = await instrument(t);
  assert.equal(await page.getByLabel('Show playable keys').getAttribute('aria-pressed'), 'true');
  const keys = page.locator('.midi-keys');
  const grip = page.getByRole('separator', { name: 'Resize playable keys' });
  const base = await keys.boundingBox(),
    box = await grip.boundingBox();
  assert.equal(await page.locator('.midi-key-tools [aria-label="All live notes off"]').count(), 0);
  assert.equal(await page.locator('.midi-key-tools button').count(), 4);
  const sustain = await page.getByRole('button', { name: 'Sustain', exact: true }).boundingBox();
  assert.ok(Math.abs(sustain.x + sustain.width - base.x - base.width) < 1);
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 68, { steps: 8 });
  await page.mouse.up();
  const big = await keys.boundingBox();
  assert.ok(Math.abs(big.height - base.height - 68) <= 1);
  assert.ok(Math.abs(big.y + big.height - base.y - base.height) <= 1);
  await action('Show playable keys');
  await action('Show playable keys');
  assert.equal((await keys.boundingBox()).height, big.height);
  await grip.press('Enter');
  assert.equal((await keys.boundingBox()).height, base.height);
  await action('Record MIDI');
  const c5 = page.locator('[data-midi-key="72"]');
  const left = async () => (await c5.boundingBox()).x;
  const a = await left();
  const cross = base.y + 0.8 * base.height;
  await page.mouse.move(a + 30, cross);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(a + 30 - 116, cross, { steps: 7 });
  assert.ok(Math.abs((await left()) - a + 116) < 1);
  await page.mouse.move(a + 30 - 149, cross, { steps: 3 });
  await page.mouse.up({ button: 'right' });
  assert.ok(Math.abs((await left()) - a + 149) < 1);
  assert.equal(await c5.textContent(), 'A');
  assert.equal(await page.evaluate(() => window.events.length), 0);
  await page.keyboard.down('a');
  await page.waitForFunction(() => window.events.length > 0 && window.loudest > 0.001);
  await page.keyboard.up('a');
  await page.waitForFunction(() => window.events.length >= 2);
  await action('Stop MIDI recording');
  const { track } = await save();
  assert.deepEqual(
    track.instrument.notes.map((n) => n.pitch),
    [72],
  );
  await action('MIDI input and files');
  await action('All live notes off');
  await action('Close');
});

test('two-finger glide retracts provisional notes, works under sustain and keeps real chords and taps', async (t) => {
  const { page, action, save } = await instrument(t, true, 'grand');
  await page.setViewportSize({ width: 889, height: 1111 });
  assert.equal(await page.getByLabel('Show playable keys').getAttribute('aria-pressed'), 'true');
  const pad = page.locator('.midi-keys');
  const handle = page.getByRole('separator', { name: 'Resize playable keys' });
  const cdp = await page.context().newCDPSession(page);
  const touchAt = (timestamp, type, ...points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type: 'touch' + type,
      timestamp,
      touchPoints: points.map(([x, y], i) => ({ id: i + 1, x, y })),
    });
  const touch = (type, ...points) => touchAt(undefined, type, ...points);
  const h = await handle.boundingBox(),
    old = await pad.boundingBox();
  const hx = h.x + h.width / 2,
    hy = h.y + h.height / 2;
  await touch('Start', [hx, hy]);
  await touch('Move', [hx, hy - 45]);
  await touch('End');
  const area = await pad.boundingBox();
  assert.ok(Math.abs(area.height - old.height - 45) < 2);
  await action('Record MIDI');
  await action('Sustain');
  const y = area.y + area.height * 0.8;
  const x = area.x + area.width * 0.52;
  const start = await page.locator('[data-midi-key="72"]').boundingBox();
  await page.waitForFunction(() => window.frame > 0);
  // A busy first key-on can split one simultaneous touch pair across
  // the provisional cut-off. Both notes must be retracted together.
  await page.evaluate(() => {
    let first = true;
    window.keyProbe = (event) => {
      if (event.type !== 'on') return;
      if (first) {
        first = false;
        const until = performance.now() + 370;
        while (performance.now() < until) {
          /* simulate a cold instrument */
        }
      } else {
        window.chordTime = performance.timeOrigin + performance.now();
        window.keyProbe = undefined;
      }
    };
  });
  await touch('Start', [x, y], [x + 82, y]);
  await page.waitForFunction(
    () => window.events.length >= 2 && performance.timeOrigin + performance.now() >= window.chordTime + 250,
  );
  // Both notes reached the worklet. Timestamp the physical swipe 250 ms
  // after the chord, independently of how long the test driver takes.
  // Also stall delivery of the move to rule out using handler wall time.
  const swipe = await page.evaluate(() => {
    window.addEventListener(
      'pointermove',
      () => {
        const until = performance.now() + 600;
        while (performance.now() < until) {
          /* simulate a stalled UI */
        }
      },
      { once: true, capture: true },
    );
    return (window.chordTime + 250) / 1000;
  });
  await touchAt(swipe, 'Move', [x - 46, y], [x + 36, y]);
  await touchAt(swipe + 0.04, 'Move', [x - 94, y], [x - 12, y]);
  await touch('End');
  const finish = await page.locator('[data-midi-key="72"]').boundingBox();
  assert.ok(Math.abs(finish.x - start.x + 94) < 1);
  assert.equal(await page.locator('.midi-key[aria-pressed=true]').count(), 0);
  await action('Sustain');
  const middle = async (pitch) => {
    const r = await page.locator('[data-midi-key="' + pitch + '"]').boundingBox();
    return [r.x + r.width / 2, y];
  };
  await touch('Start', await middle(72), await middle(76));
  await page.waitForFunction(() => document.querySelectorAll('.midi-key[aria-pressed=true]').length === 2);
  await touch('End');
  await touch('Start', await middle(79));
  await touch('End');
  await page.waitForFunction(() => window.events.length >= 10);
  await action('Stop MIDI recording');
  const { track } = await save();
  assert.deepEqual(track.instrument.notes.map((n) => n.pitch).sort(), [72, 76, 79]);
});

test('MIDI chain saves a generated performance, exports it and prints to a new editable track without doubling the sound', async (t) => {
  const { page, action, save, download } = await instrument(t);
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const modal = page.locator('dialog[open]');
  const box = (name) => modal.getByRole('spinbutton', { name, exact: true });
  const render = async () => {
    await action('Mixdown');
    await page.getByLabel('Render rate').selectOption('48000');
    const file = await download('Render and export');
    await action('Done');
    return file.subarray(file.indexOf('data', 36) + 8);
  };
  await action('Inserts');
  await action('Add Step sequencer');
  await action('Open Step sequencer');
  await page.getByLabel('Load sequence').selectOption('progression');
  await btn('Step 5 · G3').waitFor();
  await action('Step 3 · E4');
  await box('Chance (%)').fill('68');
  await box('Chance (%)').blur();
  await action('Done');
  await action('Step 3'); // Muting a polyphonic step preserves its values.
  assert.equal(await btn('Step 3').getAttribute('aria-pressed'), 'false');
  await action('Step 3');
  await action('Add Sparks');
  await action('Open Sparks');
  await modal.getByLabel('Scale').selectOption('minor');
  await action('After source');
  assert.equal(Number(await box('Start (s)').inputValue()), 4);
  await action('At cursor');
  assert.equal(Number(await box('Start (s)').inputValue()), 0);
  await box('Seed').fill('984019');
  await box('Seed').blur();
  await action('Done');
  const original = await save();
  assert.equal(original.track.midiDevices.sequence.steps[2][0].chance, 68);
  assert.equal(original.track.midiDevices.melody.seed, 984019);
  assert.equal(original.track.midiDevices.melody.prompt, 'sequence');
  assert.equal(original.track.midiDevices.melody.scale, 'minor');
  // The model must work with the connection removed after the insert
  // opens. A failed server call followed by a local fallback is a regression.
  const requests = [];
  const request = (req) => {
    if (/^https?:/.test(req.url())) requests.push(req.url());
  };
  await page.context().setOffline(true);
  page.on('request', request);
  try {
    await action('Generate variation');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(requests, []);
  } finally {
    page.off('request', request);
    await page.context().setOffline(false);
  }
  const variation = await save();
  assert.notEqual(original.track.midiDevices.melody.seed, variation.track.midiDevices.melody.seed);
  await page.keyboard.press('Control+z');
  await action('Add Chord generator');
  await page.getByLabel('Chord shape', { exact: true }).selectOption('minor7');
  await page.getByLabel('Synthesizer preset', { exact: true }).selectOption('tines');
  const { file, track } = await save();
  assert.deepEqual(track.midiDevices.melody, original.track.midiDevices.melody);
  assert.equal(track.midiDevices.chords.shape, 'minor7');
  assert.equal(track.instrument.notes.length, 0);
  assert.deepEqual(
    await page
      .locator('.device-lane > .device-card')
      .evaluateAll((els) => els.slice(0, 5).map((e) => e.dataset.device)),
    ['midi', 'sequence', 'melody', 'chords', 'synth'],
  );
  await action('Play');
  await page.waitForFunction(() => window.loudest > 0.005);
  await action('Stop');
  await action('Piano roll');
  await btn('Open MIDI chain').waitFor();
  await action('MIDI input and files');
  await modal.getByLabel('Export notes').selectOption('raw');
  assert.equal(await btn('Export .mid').isEnabled(), false);
  await modal.getByLabel('Export notes').selectOption('output');
  const performance = await download('Export .mid');
  assert.equal(performance.toString('ascii', 0, 4), 'MThd');
  await action('Close');
  const before = await render();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await action('Console');
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({ name: 'Pattern.xpectrum', mimeType: 'application/octet-stream', buffer: file });
  await page.locator('.midi-clip').waitFor();
  await action('Inserts');
  assert.ok(before.equals(await render()), 'saved phrase changed on reload');
  await action('Print MIDI to new track');
  await page.locator('.midi-keys').waitFor();
  const printed = await save();
  const manifest = JSON.parse(printed.file.subarray(12, 12 + printed.file.readUInt32LE(8)));
  const [originalTrack, destination] = manifest.project.tracks;
  assert.equal(originalTrack.mute, true);
  assert.deepEqual(originalTrack.midiDevices, track.midiDevices);
  assert.equal(destination.midiDevices, undefined);
  assert.equal(destination.instrument.patch.preset, 'tines');
  assert.ok(destination.instrument.notes.length > 16);
  assert.ok(before.equals(await render()), 'printing MIDI changed or doubled the mix');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.querySelectorAll('.midi-clip').length === 1);
});

test('one played key can produce a chord live, with clean releases and one original note recorded', async (t) => {
  const { page, action, save } = await instrument(t);
  await action('Inserts');
  await action('Add Chord generator');
  await action('Open Chord generator');
  await page.locator('.pattern-dialog .midi-keys').waitFor();
  await page.keyboard.down('a');
  await page.waitForFunction(
    () => document.querySelectorAll('.pattern-dialog .midi-key[aria-pressed=true]').length === 3,
  );
  await page.waitForFunction(() => window.loudest > 0.005);
  await page.locator('.pattern-dialog').getByRole('button', { name: 'Enable Chord generator' }).click();
  await page.keyboard.up('a');
  await page.waitForFunction(() => !document.querySelector('.midi-key[aria-pressed=true]'));
  await action('Done');
  await action('Enable Chord generator');
  await action('Piano roll');
  await action('Record MIDI');
  await page.waitForFunction(() => window.frame > 0);
  await page.keyboard.down('a');
  await page.waitForFunction(() => window.events.length >= 1 && window.frame > window.events[0] + 1000);
  await page.keyboard.up('a');
  await page.waitForFunction(() => window.events.length >= 2);
  assert.equal(
    await page.evaluate(() => window.events.length),
    2,
    'only one physical key should enter the recorded take',
  );
  const sent = await page.evaluate(() => window.sentMidi.filter((e) => e.type === 'on' || e.type === 'off'));
  assert.equal(sent.length, 12);
  for (let i = 0; i < sent.length; i += 6) {
    assert.deepEqual(
      sent.slice(i, i + 3).map((v) => v.pitch),
      [60, 64, 67],
    );
    assert.deepEqual(
      sent.slice(i + 3, i + 6).map((v) => v.id),
      sent.slice(i, i + 3).map((v) => v.id),
    );
  }
  await action('Stop MIDI recording');
  await page.locator('.midi-clip').waitFor();
  const { track } = await save();
  assert.equal(track.instrument.notes.length, 1);
  assert.equal(track.instrument.notes[0].pitch, 60);
  assert.equal(track.midiDevices.chords.enabled, true);
  await action('Inserts');
  await action('Play recorded MIDI');
  assert.equal(await page.locator('.midi-clip').count(), 0);
  await action('Play recorded MIDI');
  await page.locator('.midi-clip').waitFor();
});

test('keys audition only the held chord while stopped, then Play runs the pattern', async (t) => {
  const { page, action } = await instrument(t);
  await action('Inserts');
  await action('Add Step sequencer');
  await action('Add Sparks');
  await action('Add Chord generator');
  await action('Piano roll');
  await page.keyboard.down('a');
  await page.waitForFunction(() => window.loudest > 0.005);
  assert.equal(await page.evaluate(() => window.scheduled), 0);
  assert.equal(await page.evaluate(() => window.sentMidi.filter((m) => m.type === 'on').length), 3);
  await page.keyboard.up('a');
  await action('Play');
  await page.waitForFunction(() => window.scheduled > 3 && window.frame > 500);
  await action('Stop');
  // The roll can remain on the last instrument while the Master has focus.
  await action('Inserts');
  await page.getByLabel('Insert channel').selectOption({ label: 'Master' });
  await action('Piano roll');
  await action('Open MIDI chain');
  await page.getByRole('button', { name: 'Open Sparks', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Insert channel').locator(':checked').textContent(), 'Instrument 1');
});

test('one dock plays and holds notes across Piano roll, Mixer and Inserts without reopening the roll to record', async (t) => {
  const { page, action, save } = await instrument(t);
  const bar = page.locator('.panel-views');
  const toggle = bar.getByLabel('Show playable keys');
  await toggle.waitFor();
  assert.equal(await page.locator('.midi-roll .midi-keyboard').count(), 0);
  await action('Mixer');
  await action('Record MIDI');
  await page.waitForFunction(() => window.frame > 0);
  await page.locator('.mixer-scroll').waitFor();
  await page.keyboard.down('a');
  await page.waitForFunction(
    () => window.sentMidi.filter((e) => e.type === 'on').length === 1 && window.loudest > 0.001,
  );
  const dock = await page.locator('.desk-lower .midi-keys').elementHandle();
  for (const panel of ['Inserts', 'Piano roll', 'Mixer', 'Inserts']) {
    await action(panel);
    assert.equal(await dock.evaluate((el) => el.isConnected), true);
    assert.equal(await page.locator('.midi-key[aria-pressed=true]').count(), 1);
  }
  await page.keyboard.up('a');
  await page.waitForFunction(() => window.sentMidi.some((e) => e.type === 'off'));
  await action('Stop MIDI recording');
  await page.locator('.device-lane').waitFor();
  assert.equal((await save()).track.instrument.notes.length, 1);
  await action('Show playable keys');
  await action('Mixer');
  assert.equal(await page.locator('.midi-keyboard').count(), 0);
  await action('Show playable keys');
  await page.locator('[data-midi-key="60"]').click();
  await page.waitForFunction(() => window.sentMidi.filter((e) => e.type === 'on').length >= 2);
});

test('step preset stays selected and New seed varies even an all-certain forward pattern', async (t) => {
  const { page, action, save } = await instrument(t, true, 'grand');
  await action('Inserts');
  await action('Add Step sequencer');
  await action('Open Step sequencer');
  const selector = page.getByLabel('Load sequence');
  await selector.selectOption('pulse');
  assert.equal(await selector.inputValue(), 'pulse');
  const cells = () =>
    page
      .locator('.draw-sequence button[aria-pressed=true]')
      .evaluateAll((list) => list.map((el) => el.getAttribute('aria-label')));
  const base = await cells();
  await action('New seed');
  assert.equal(await selector.inputValue(), 'pulse');
  const seed = await page.getByLabel('Seed', { exact: true }).inputValue();
  await action('Done');
  const { track } = await save();
  const s = track.midiDevices.sequence;
  assert.equal(s.seed, +seed);
  assert.notDeepEqual(s.steps, s.origin.steps);
  await action('Open Step sequencer');
  assert.equal(await selector.inputValue(), 'pulse');
  await action('Original');
  assert.deepEqual(await cells(), base);
  await selector.selectOption('kit');
  let grid = await cells();
  for (let i = 0; i < 3; i++) {
    await action('New seed');
    assert.equal(await selector.inputValue(), 'kit');
    const next = await cells();
    assert.notDeepEqual(next, grid);
    grid = next;
  }
  await selector.selectOption('bass');
  assert.equal(await selector.inputValue(), 'bass');
  await action('Done');
  assert.equal((await save()).track.midiDevices.sequence.preset, 'bass');
});

test('clocked chords keep their locks across regeneration and print the heard sevenths', async (t) => {
  const { page, action, save } = await instrument(t);
  await action('Inserts');
  await action('Add Chord generator');
  await action('Open Chord generator');
  await action('Progression');
  const dialog = page.locator('.pattern-dialog');
  const select = (name, value) => dialog.getByRole('combobox', { name, exact: true }).selectOption(value);
  await select('Scale', 'minor');
  await select('Voicing', 'seventh');
  await select('Ending', 'home');
  await dialog.getByRole('spinbutton', { name: 'Chords', exact: true }).fill('8');
  await select('Degree of chord 1', '5');
  await dialog.getByRole('button', { name: 'Generate progression', exact: true }).click();
  assert.equal(await page.getByLabel('Degree of chord 1').inputValue(), '5');
  await dialog.getByRole('button', { name: 'Play', exact: true }).click();
  await page.locator('.chord-slots [data-current=true]').first().waitFor();
  await page.waitForFunction(() => window.loudest > 0.001);
  await dialog.getByRole('button', { name: 'Stop', exact: true }).click();
  await action('Done');
  const { track } = await save();
  assert.equal(track.midiDevices.chords.progression.degrees[0], 5);
  await action('Print MIDI to new track');
  await page.locator('.midi-board').waitFor();
  const { file } = await save();
  const { project } = JSON.parse(file.subarray(12, 12 + file.readUInt32LE(8)));
  assert.equal(project.tracks[1].instrument.notes.length, 64);
});

test('Sparks borrows chords, writes a bass part and prints the full drum performance', async (t) => {
  const { page, action, save } = await instrument(t, true, 'grand');
  await action('Inserts');
  await action('Add Chord generator');
  await action('Open Chord generator');
  await action('Progression');
  await action('Done');
  const { track } = await save();
  await action('Add Sparks');
  await action('Open Sparks');
  await action('Bass');
  const dialog = page.locator('.pattern-dialog');
  await dialog.getByLabel('Borrow chords').selectOption(track.id);
  await dialog.getByLabel('Style').selectOption('walk');
  await action('Use Finger bass');
  await action('Done');
  const { track: b } = await save();
  assert.equal(b.midiDevices.melody.part, 'bass');
  assert.deepEqual(b.midiDevices.melody.guide.degrees, track.midiDevices.chords.progression.degrees);
  assert.ok(b.midiDevices.melody.tokens.some((x) => x > 1));
  await action('Open Chord generator');
  await action('Remove Chord generator');
  await action('Open Sparks');
  await action('Percussion');
  await action('Use Studio kit');
  await dialog.getByLabel('Groove').selectOption('funk');
  await dialog.getByLabel('Timekeeper').selectOption('ride');
  await dialog.getByLabel('Ghost notes').selectOption('light');
  await dialog.getByRole('combobox', { name: 'Rate', exact: true }).selectOption('6');
  await action('Done');
  const { track: drum } = await save();
  const m = drum.midiDevices.melody;
  assert.equal(drum.instrument.patch.preset, 'studio');
  assert.equal(m.part, 'percussion');
  assert.equal(m.division, 6);
  assert.equal(m.ghosts, 'light');
  assert.equal(m.cymbal, 'ride');
  assert.ok(m.groove.flat().every((h) => h.voice !== 2 && h.voice !== 3));
  assert.ok(m.groove.some((hits) => hits.length > 1));
  await action('Print MIDI to new track');
  await page.locator('.midi-board').waitFor();
  const { file } = await save();
  const { project } = JSON.parse(file.subarray(12, 12 + file.readUInt32LE(8)));
  assert.equal(project.tracks[1].instrument.notes.length, m.groove.flat().length * m.repeats);
});

test('Sampler pads play live, keep a local WAV on reload and render the identical stereo mix', async (t) => {
  const { page, action, save, download } = await instrument(t, true, 'sampler');
  await action('Inserts');
  await action('Open Sampler');
  const dialog = page.locator('dialog.sampler');
  const inside = (name) => dialog.getByRole('button', { name, exact: true }).tap();
  await dialog
    .getByLabel('Choose local sample')
    .setInputFiles({ name: 'Found.wav', mimeType: 'audio/wav', buffer: wav(3.8) });
  await dialog.getByText('Found.wav', { exact: true }).waitFor({ state: 'attached' });
  await inside('Slices');
  await dialog.getByLabel('Slice by').selectOption('equal');
  assert.equal(await dialog.locator('.sample-suggestion').count(), 15);
  // Preview the entire one-shot. Key-up alone must not cancel it.
  await inside('Audition');
  const playing = '.sample-heads path[d^=M]';
  await dialog.locator(playing).waitFor({ state: 'attached' });
  const initial = await dialog.locator(playing).getAttribute('d');
  await page.waitForFunction((value) => {
    const d = document.querySelector('.sample-heads path')?.getAttribute('d');
    return d && d !== value;
  }, initial);
  await inside('Silence keys');
  await dialog.locator(playing).waitFor({ state: 'detached' });
  await inside('Create 16 slices');
  assert.equal(await dialog.locator('.sample-suggestion').count(), 0);
  await inside('Next slice');
  await inside('Pad settings');
  await inside('Reverse pad');
  await dialog.getByLabel('Choke group').selectOption('1');
  await inside('Close');
  await page.waitForFunction(() => window.loudest > 0.001);
  await action('Record MIDI');
  await page.waitForFunction(() => window.frame > 0);
  await page.keyboard.down('w');
  await page.waitForFunction(() => window.sentMidi.some((e) => e.type === 'on' && e.pitch === 37));
  await page.keyboard.up('w');
  await action('Stop MIDI recording');
  await action('Open Sampler');
  await inside('Make pattern');
  await dialog.getByRole('combobox', { name: 'Order', exact: true }).selectOption('pulse');
  await inside('Send to step sequencer');
  await inside('Close');
  const { track, file } = await save();
  assert.equal(track.instrument.notes[0].pitch, 37);
  assert.equal(track.instrument.sample.name, 'Found.wav');
  assert.equal(track.instrument.sample.planes, undefined);
  assert.equal(track.instrument.sampler.slices[1].group, 1);
  assert.equal(track.instrument.sampler.slices[1].reverse, true);
  assert.equal(track.midiDevices.sequence.steps.flat().length, 9);
  const render = async () => {
    await action('Mixdown');
    await page.getByLabel('Render rate').selectOption('48000');
    const bytes = await download('Render and export');
    await action('Done');
    return bytes.subarray(bytes.indexOf('data', 36) + 8);
  };
  const before = await render();
  assert.ok(before.some((v) => v > 1));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await action('Console');
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({ name: 'Drums.xpectrum', mimeType: 'application/octet-stream', buffer: file });
  await page.locator('.midi-clip').waitFor();
  assert.deepEqual((await save()).track.instrument, track.instrument);
  assert.ok(before.equals(await render()));
});

test('Sampler zones learn five pitched roots with two layers each, audition and print the map', async (t) => {
  const { page, action, save } = await instrument(t, false, 'sampler');
  await action('Inserts');
  await action('Open Sampler');
  const panel = page.locator('dialog.sampler');
  const choose = (name, value) => panel.getByRole('combobox', { name, exact: true }).selectOption(value);
  const hit = (name) => panel.getByRole('button', { name, exact: true }).click();
  await choose('Sample source', 'factory:tines');
  const zones = panel.locator('.zone-root');
  await zones.first().waitFor();
  assert.equal(await zones.count(), 5);
  await hit('Next slice');
  await choose('Slice root', '51');
  assert.equal(await zones.count(), 6);
  await choose('Same key', 'cycle');
  await hit('Learn roots');
  await panel.getByText('Tuned 10 of 10').waitFor();
  assert.equal(await zones.count(), 5);
  await zones.locator('button').nth(5).click();
  await panel.locator('.sample-heads path[d^=M]').waitFor({ state: 'attached' });
  await page.waitForFunction(() => window.loudest > 0.001);
  assert.equal(await panel.getByLabel('Slice root').inputValue(), '54');
  await hit('Make pattern');
  await hit('Place original timing in piano roll');
  await hit('Close');
  const { track, file } = await save();
  assert.equal(track.instrument.sampler.layers, 'cycle');
  assert.equal(track.instrument.sample.name, 'Layered tines');
  assert.equal(track.instrument.notes.length, 10);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await action('Console');
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({ name: 'Layers.xpectrum', mimeType: 'application/octet-stream', buffer: file });
  await page.locator('.midi-clip').waitFor();
  assert.deepEqual((await save()).track.instrument, track.instrument);
});

test('combining several local samples keeps root names, layer order and undo across rates', async (t) => {
  const { page, action, save } = await instrument(t, true, 'sampler');
  await action('Inserts');
  await action('Open Sampler');
  const panel = page.locator('dialog.sampler');
  const hit = (name) => panel.getByRole('button', { name, exact: true }).tap();
  const choose = (name, value) => panel.getByRole('combobox', { name, exact: true }).selectOption(value);
  const local = (name, rate) => ({ name, mimeType: 'audio/wav', buffer: wav(0.25, 0.8, rate) });
  await panel
    .getByLabel('Choose local sample')
    .setInputFiles([local('C4 soft.wav', 22050), local('D4.wav', 48000), local('C4 hard.wav', 44100)]);
  await choose('Map to', 'zones');
  await choose('Root assignment', 'label');
  await hit('Move sound 3 up');
  await panel.getByLabel('Bank name').fill('Mini keys');
  await hit('Build instrument');
  await panel.locator('.zone-root').first().waitFor();
  assert.equal(await panel.locator('.zone-root').count(), 2);
  await hit('Next slice');
  await panel.getByText('C4 hard.wav', { exact: true }).waitFor();
  await hit('Combine sounds');
  await choose('Add from session', 'here');
  await panel.getByLabel('Add sample files').setInputFiles(local('A3.wav', 48000));
  await choose('Map to', 'slices');
  await hit('Build instrument');
  await panel.locator('.sample-cut-label').first().waitFor();
  await hit('Undo');
  await panel.locator('.zone-root').first().waitFor();
  await hit('Close');
  const { track } = await save();
  const { sample, sampler } = track.instrument;
  assert.equal(sample.name, 'Mini keys');
  assert.equal(sample.rate, 48000);
  assert.deepEqual(
    sampler.slices.map((s) => s.root),
    [60, 60, 62],
  );
  assert.deepEqual(
    sampler.slices.map((s) => s.label),
    ['C4 soft.wav', 'C4 hard.wav', 'D4.wav'],
  );
});

test('a dense synth project plays prepared parts on first play without opening a device early', async (t) => {
  const { page, action, save } = await instrument(t);
  const { file } = await save();
  const header = JSON.parse(file.subarray(12, 12 + file.readUInt32LE(8)));
  const project = header.project,
    source = project.tracks.shift();
  for (let i = 0; i < 9; i++) {
    const track = structuredClone(source);
    track.name = 'Piano ' + (i + 1);
    track.id = crypto.randomUUID();
    track.mix.gain = -22;
    track.instrument.patch.release = 150;
    track.instrument.notes = Array.from({ length: 4 }, (_, j) => ({
      id: crypto.randomUUID(),
      pitch: 40 + i + j * 4,
      start: 0,
      duration: 0.72,
      velocity: 80,
    }));
    project.tracks.unshift(track);
  }
  delete project.trackOrder;
  const metadata = Buffer.from(JSON.stringify(header));
  const buffer = Buffer.concat([file.subarray(0, 12), metadata]);
  buffer.writeUInt32LE(metadata.length, 8);
  await page.addInitScript(() => {
    window.built = 0;
    window.routes = 0;
    const W = Worker,
      A = AudioContext;
    window.Worker = class extends W {
      constructor(url, ...args) {
        super(url, ...args);
        if (String(url).includes('synthPart.worker')) this.addEventListener('message', () => window.built++);
      }
    };
    window.AudioContext = class extends A {
      constructor(...args) {
        super(...args);
        window.routes++;
      }
    };
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await action('Console');
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({ name: 'Chords.xpectrum', mimeType: 'application/octet-stream', buffer });
  await page.waitForFunction(() => window.built >= 6);
  assert.equal(await page.evaluate(() => window.routes), 0);
  await action('Play');
  await page.waitForFunction(() => window.loudest > 0.002);
  const first = await page.evaluate(() => window.parts[0]);
  if ([44100, 48000].includes(first.rate)) assert.ok(first.count >= 3);
  await action('Stop');
  assert.deepEqual(await page.evaluate(() => window.inputs), []);
});
