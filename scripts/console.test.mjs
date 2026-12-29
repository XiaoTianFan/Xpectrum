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
async function addTrack(button, kind) {
  await button('Add tracks').click();
  await button(kind).click();
  await button('Add 1 track').click();
}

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
  await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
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
  await addTrack(button, 'Bus');
  await addTrack(button, 'Aux');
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
  await addTrack(button, 'Bus');
  await addTrack(button, 'Aux');
  await page.getByLabel('Output · Flute').selectOption({ label: 'Bus 1' });
  await button('Edit Bus 1 in Editor').click();
  await page.locator('.print-status').waitFor();
  const render = async (level) => {
    await button('Mixdown').click();
    await page.getByLabel('Render rate').selectOption('48000');
    const wav = await download('Render and export');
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

test('a monitored overdub uses running device timing and preserves every input sample through a page stall', async (t) => {
  const { page, button, load, save, states } = await workspace(t);
  await load(...Array.from({ length: 12 }, (_, i) => file('Backing ' + i, 4, 44100)));
  await button('Record').click();
  await page.getByLabel('Sample rate').selectOption('48000');
  await page.getByLabel('Input monitoring').check();
  await page.evaluate(() => {
    // Deterministically reproduce devices that report zero until running.
    Object.defineProperty(AudioContext.prototype, 'outputLatency', {
      get() {
        return this.state === 'running' && this.currentTime > 0 ? 0.03 : 0;
      },
    });
    // An independent, silent tap on the same graph gives us the actual
    // input samples after the browser's hardware and resampling path.
    window.observed = [];
    const url = URL.createObjectURL(
      new Blob(
        [
          `
      class Tap extends AudioWorkletProcessor {
        process([channels]) {
          if (channels.length) this.port.postMessage(channels)
          return true
        }
      }
      registerProcessor('independent-input', Tap)
    `,
        ],
        { type: 'text/javascript' },
      ),
    );
    const register = Worklet.prototype.addModule;
    Worklet.prototype.addModule = function (...args) {
      return Promise.all([register.apply(this, args), register.call(this, url)]);
    };
    const source = AudioContext.prototype.createMediaStreamSource;
    const Node = AudioWorkletNode;
    AudioContext.prototype.createMediaStreamSource = function (...args) {
      const mic = source.apply(this, args);
      const tap = new Node(this, 'independent-input', { channelInterpretation: 'discrete' });
      tap.port.onmessage = ({ data }) => window.observed.push(data);
      mic.connect(tap).connect(this.destination);
      return mic;
    };
    window.AudioWorkletNode = class extends Node {
      constructor(...args) {
        super(...args);
        if (args[1] !== 'xpectrum-console') return;
        const send = this.port.postMessage.bind(this.port);
        this.port.postMessage = (m, ...rest) => {
          if (m.type === 'take') {
            const { baseLatency, outputLatency, sampleRate } = this.context;
            const input = window.inputs[0].getSettings().latency || 0;
            window.timing = {
              outputLatency,
              expected: Math.round((baseLatency + outputLatency + input) * sampleRate),
              actual: m.take.correction,
            };
          }
          return send(m, ...rest);
        };
      }
    };
  });
  await button('Start recording').click();
  await button('Finish recording').waitFor();
  const canvas = page.locator('.live-clip canvas').last();
  await canvas.locator('../..').scrollIntoViewIfNeeded();
  await canvas.waitFor();
  await page.waitForTimeout(360);
  await page.evaluate(() => {
    const until = performance.now() + 1100;
    while (performance.now() < until) {}
  });
  await page.waitForTimeout(400);
  const timing = await page.evaluate(() => window.timing);
  assert.equal(timing.outputLatency, 0.03);
  assert.equal(timing.actual, timing.expected);
  assert.ok(
    await canvas.evaluate((el) => {
      const { data } = el.getContext('2d').getImageData(0, 0, el.width, el.height);
      // Each input has a separate center. A mono preview with a combined
      // peak would have no paint at the quarter or three-quarter line.
      const drawn = (y) => data.subarray(y * el.width * 4, (y + 1) * el.width * 4).some((n) => n > 0);
      return (
        el.offsetWidth === el.width && el.dataset.channels === '2' && drawn(el.height / 4) && drawn((el.height * 3) / 4)
      );
    }),
  );
  await button('Stop and keep').click();
  await button('Record').waitFor();
  assert.deepEqual(await states(), ['ended']);
  const { data, offset, documents } = await save();
  const take = documents.at(-1);
  assert.equal(take.channels, 2);
  assert.ok(take.frames > 1.6 * take.rate);
  let pos = documents.slice(0, -1).reduce((sum, d) => sum + d.frames * d.channels * 4, offset);
  let alignment;
  for (let c = 0; c < take.channels; c++) {
    const blocks = await page.evaluate(
      (channel) => window.observed.map((block) => btoa(String.fromCharCode(...new Uint8Array(block[channel].buffer)))),
      c,
    );
    const input = Buffer.concat(blocks.map((b) => Buffer.from(b, 'base64')));
    const saved = data.subarray(pos, pos + take.frames * 4);
    const anchor = take.rate * 4;
    const start = input.indexOf(saved.subarray(anchor, anchor + 1024)) - anchor;
    assert.ok(start >= 0 && start % 4 === 0);
    if (c === 0) alignment = start;
    assert.equal(start, alignment);
    assert.ok(saved.equals(input.subarray(start, start + saved.length)));
    pos += saved.length;
  }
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
  await addTrack(button, 'Aux');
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
  await page.getByRole('dialog').getByRole('button', { name: 'Automation', exact: true }).tap();
  await button('Draw gain').tap();
  await page
    .locator('.automation-lane')
    .first()
    .tap({ position: { x: 56, y: 26 } });
  await button('Channel settings · Voice').tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Automation', exact: true }).tap();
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

for (const direct of [true, false]) {
  test(
    'Console measures the last sample through a UI stall and a view switch via ' +
      (direct ? 'direct worker' : 'transfer fallback'),
    async (t) => {
      const { page, button, load } = await workspace(t);
      await page.evaluate((usePorts) => {
        const status = (window.measurement = { received: 0, ports: 0, transfers: 0, graphs: [], end: 0 });
        window.AudioWorkletNode = class extends AudioWorkletNode {
          constructor(...args) {
            super(...args);
            if (args[1] !== 'xpectrum-console') return;
            status.graphs.push(this.context);
            this.port.addEventListener('message', ({ data }) => {
              if (data.type === 'end') status.end = data.position;
              if (data.type === 'tap') status.transfers += data.block[0].length;
            });
            this.port.start();
          }
        };
        window.Worker = class extends Worker {
          constructor(...args) {
            super(...args);
            this.addEventListener('message', ({ data }) => {
              if (status.graphs.length && data.readings?.seconds) {
                const { seconds, rate } = data.readings;
                status.received = Math.max(status.received, Math.round(seconds * rate));
              }
            });
          }
          postMessage(message, ...rest) {
            if (message.kind === 'configure' && message.port) {
              if (!usePorts) throw new DOMException('MessagePort unavailable', 'DataCloneError');
              status.ports++;
            }
            return super.postMessage(message, ...rest);
          }
        };
      }, direct);
      await load(file('Four seconds', 4));
      await button('Meters').click();
      await page.getByLabel('Console meter source').waitFor();
      await button('Console').click();
      await button('Play').click();
      await button('Pause').waitFor();
      await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.28);
      await button('Meters').click();
      await page.getByLabel('Console meter source').waitFor();
      await page.evaluate(() => {
        const end = performance.now() + 900;
        while (performance.now() < end) {
          /* model a stalled main thread */
        }
      });
      await page.waitForFunction(() => measurement.end > 0 && measurement.received === measurement.end);
      const info = await page.evaluate(() => ({
        transferred: measurement.transfers,
        received: measurement.received,
        ports: measurement.ports,
        rate: measurement.graphs[0].sampleRate,
      }));
      assert.equal(info.received, 4 * info.rate);
      assert.equal(info.transferred, direct ? 0 : info.received);
      assert.equal(info.ports, direct ? 1 : 0);
      await button('Console').click();
      await button('Stop').click();
      await page.waitForFunction(() => measurement.graphs[0].state === 'suspended');
      await button('Play').click();
      await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.1);
      assert.equal(await page.evaluate(() => measurement.graphs.length), 1);
      await button('Stop').click();
      await button('Editor').click();
      await page.waitForFunction(() => measurement.graphs[0].state === 'closed');
      if (await page.evaluate(() => !!measurement.graphs[0].playbackStats)) {
        await button('Open another').click();
        await button('Audio I/O').click();
        await button('Routing and timing').click();
        const report = await page.getByLabel('Console output report').innerText();
        assert.match(report, /Last Console playback/);
        assert.match(report, /\d+ output underrun/);
      }
      assert.equal(await page.evaluate(() => window.requests.length), 0);
    },
  );
}

test('large sessions start with a clean graph and fader changes reach audio before repaint', async (t) => {
  const { page, button, load } = await workspace(t);
  await page.evaluate(() => {
    window.events = [];
    window.AudioWorkletNode = class extends AudioWorkletNode {
      constructor(...args) {
        super(...args);
        if (args[1] !== 'xpectrum-console') return;
        const send = this.port.postMessage.bind(this.port);
        this.port.postMessage = (m, ...rest) => {
          if (['mix', 'load', 'play'].includes(m.type))
            window.events.push({ op: m.type, prime: m.prime, channels: m.plan?.channels.length });
          return send(m, ...rest);
        };
      }
    };
  });
  await load(...Array.from({ length: 12 }, (_, i) => file('Voice ' + i, 3, 44100)));
  await button('Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.2);
  const changes = await page.evaluate(() => {
    const slider = document.querySelector('.volume-fader input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const value = Number(slider.value);
    for (let i = 0; i < 5; i++) {
      setter.call(slider, value - i - 1);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return window.events;
  });
  assert.deepEqual(
    changes.map((c) => c.op),
    ['load', 'play', ...Array(5).fill('mix')],
  );
  assert.equal(changes[0].prime, 0);
  assert.ok(changes.slice(2).every((c) => c.channels === 1));
  await button('Stop').click();
  // Coalesce adjustments while stopped. Replay should not register
  // another worklet or resend the original audio, even with new routing.
  await button('Mute Voice 0').first().click();
  await button('Mute Voice 1').first().click();
  await button('Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.2);
  const replay = await page.evaluate(() => window.events);
  assert.deepEqual(
    replay.slice(changes.length).map((c) => [c.op, c.channels]),
    [
      ['mix', 2],
      ['play', undefined],
    ],
  );
  await button('Stop').click();
  assert.equal(await page.evaluate(() => window.requests.length), 0);
});

test('digital loopback calibration places a later stereo overdub exactly on the source timeline', async (t) => {
  const { page, button, load, save, states } = await workspace(t);
  await load(file('Backing', 7));
  await page.evaluate(() => {
    // Close a feedback path through a DelayNode instead of speakers.
    // Chromium's feedback quantum is in addition to the programmed delay.
    const inputs = new WeakMap();
    AudioContext.prototype.createMediaStreamSource = function () {
      const input = this.createDelay(1);
      input.delayTime.value = 786 / this.sampleRate;
      inputs.set(this, input);
      return input;
    };
    window.AudioWorkletNode = class extends AudioWorkletNode {
      connect(target, ...args) {
        const ctx = this.context;
        if (target !== ctx.destination || !inputs.has(ctx)) return super.connect(target, ...args);
        super.connect(inputs.get(ctx));
        const silent = ctx.createGain();
        silent.gain.value = 0;
        silent.connect(target);
        return super.connect(silent, ...args);
      }
    };
  });
  await button('Audio I/O').first().click();
  await page.getByLabel('Sample rate').selectOption('48000');
  await button('Routing and timing').click();
  await page.locator('.loop-check summary').click();
  await button('Check input').click();
  await button('Release input').waitFor();
  await button('Measure round trip').click();
  await page.getByText(/Measured .* (786|914) samples/).waitFor();
  await button('Release input').click();
  await button('Apply settings').click();
  await button('Record').click();
  assert.equal(await button('Start recording').count(), 0);
  await button('Finish recording').waitFor();
  await page.waitForTimeout(1100);
  await button('Stop and keep').click();
  await button('Record').waitFor();
  assert.deepEqual(await states(), ['ended', 'ended']);
  const {
    data,
    offset,
    documents: [source, take],
  } = await save();
  assert.equal(take.channels, 2);
  assert.equal(take.rate, source.rate);
  assert.ok(take.frames > 0.8 * source.rate && take.frames <= source.frames);
  const base = offset + source.frames * 8;
  for (let c = 0; c < 2; c++) {
    const ref = offset + c * source.frames * 4;
    const start = base + c * take.frames * 4;
    const expected = data.subarray(ref, ref + take.frames * 4);
    assert.ok(expected.equals(data.subarray(start, start + take.frames * 4)), 'misaligned waveform on channel ' + c);
  }
});

test('mixed-rate playback matches the float mixdown even if the conversion helper stops', async (t) => {
  const { page, button, load, download } = await workspace(t);
  await button('Open').click();
  await button('Audio I/O').click();
  await page.getByLabel('Sample rate').selectOption('48000');
  await button('Apply settings').click();
  await load(...[44100, 44100, 44100, 44100, 96000, 48000].map((rate, i) => file('Rate ' + i, 2, rate)));
  await button('Mixdown').click();
  await page.getByLabel('Render rate').selectOption('48000');
  const rendered = await download('Render and export');
  await button('Done').click();
  const pcm = rendered.subarray(rendered.indexOf('data', 36) + 8);
  assert.equal(rendered.readUInt16LE(20), 3);
  assert.equal(pcm.length, 48000 * 2 * 2 * 4);
  assert.ok(pcm.readFloatLE(0) !== 0);
  // A separate silent node observes the real output. Use an integral
  // number of render quanta so the last page is complete before teardown.
  await page.evaluate(() => {
    const module = URL.createObjectURL(
      new Blob(
        [
          `
      class Output extends AudioWorkletProcessor {
        constructor() {
          super();
          this.data = new Float32Array(sampleRate * 4);
          this.offset = 0;
        }
        process([[left, right]]) {
          if (!left || !right || (!this.offset && !left[0])) return true;
          for (let i = 0; i < left.length; i++) {
            this.data[this.offset++] = left[i];
            this.data[this.offset++] = right[i];
          }
          if (this.offset < this.data.length) return true;
          this.port.postMessage(this.data, [this.data.buffer]);
          return false;
        }
      }
      registerProcessor('sample-check', Output);
    `,
        ],
        { type: 'text/javascript' },
      ),
    );
    const add = Worklet.prototype.addModule;
    Worklet.prototype.addModule = function (...args) {
      return Promise.all([add.apply(this, args), add.call(this, module)]);
    };
    const Native = AudioWorkletNode;
    window.AudioWorkletNode = class extends Native {
      constructor(...args) {
        super(...args);
        if (args[1] !== 'xpectrum-console') return;
        const probe = new Native(this.context, 'sample-check');
        this.connect(probe).connect(this.context.destination);
        probe.port.onmessage = (e) => {
          window.captured = e.data;
        };
      }
    };
    window.Worker = class extends Worker {
      postMessage(payload, ...args) {
        if (Array.isArray(payload) && payload[0]?.ahead) window.helper = this;
        super.postMessage(payload, ...args);
      }
    };
  });
  await button('Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.3);
  await page.evaluate(() => window.helper.terminate());
  await page.waitForFunction(() => window.captured);
  const pending = page.waitForEvent('download');
  await page.evaluate(() => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([window.captured]));
    a.download = 'heard.pcm';
    a.click();
  });
  const heard = await readFile(await (await pending).path());
  assert.equal(heard.length, pcm.length);
  let peak = 0;
  for (let offset = 0; offset < heard.length; offset += 4)
    peak = Math.max(peak, Math.abs(heard.readFloatLE(offset) - pcm.readFloatLE(offset)));
  assert.ok(peak < 1e-6, 'Live and offline paths differed by ' + peak);
});

test('batch tracks, output lanes and per-parameter automation edits share one history and survive reload', async (t) => {
  const { page, button, load, save } = await workspace(t);
  await load(file('Voice', 6));
  await button('Add mixer tracks').click();
  const form = page.getByRole('dialog', { name: 'Add tracks' });
  await form.getByRole('button', { name: 'Audio', exact: true }).click();
  await form.getByLabel('Number of tracks').fill('3');
  await form.getByLabel('Channels').selectOption('1');
  await form.getByLabel('Track name').fill('Room');
  await button('Add 3 tracks').click();
  const lanes = page.locator('[data-track-id]');
  assert.equal(await lanes.count(), 5);
  await page.keyboard.press('Control+z');
  assert.equal(await lanes.count(), 2);
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await lanes.count(), 5);
  await addTrack(button, 'Bus');
  await addTrack(button, 'Aux');
  assert.equal(await lanes.count(), 7);
  for (const name of ['Aux 1', 'Bus 1', 'Master']) {
    assert.equal(await button('Automation · ' + name).getAttribute('aria-pressed'), 'true');
    assert.equal(
      await page.locator('[aria-label="gain automation for ' + name + '"] path[data-curve="gain"]').count(),
      1,
    );
  }
  assert.equal(await button('Arrange · Voice').getAttribute('aria-pressed'), 'true');
  const drawing = async (tool) => {
    await button('Curve tools · Aux 1').click();
    await button(tool).click();
  };
  const picker = page.getByLabel('Automation parameter · Aux 1');
  await picker.selectOption('pan');
  const lane = page.locator('[aria-label="pan automation for Aux 1"]');
  await lane.scrollIntoViewIfNeeded();
  const box = await lane.boundingBox();
  const point = (a, b) => [box.x + box.width * a, box.y + box.height * b];
  await drawing('Draw straight line');
  await page.mouse.move(...point(0.1, 0.24));
  await page.mouse.down();
  await page.mouse.move(...point(0.54, 0.81), { steps: 7 });
  await page.mouse.up();
  const dots = lane.locator('[data-point]');
  await dots.nth(1).waitFor();
  assert.equal(await dots.count(), 2);
  await page.keyboard.press('Control+z');
  assert.equal(await dots.count(), 0);
  await page.keyboard.press('Control+Shift+z');
  await drawing('Add or move points');
  const xy = await dots.first().boundingBox();
  await page.mouse.move(xy.x + xy.width / 2, xy.y + xy.height / 2);
  await page.mouse.down();
  await page.mouse.move(...point(0.18, 0.31), { steps: 4 });
  await page.mouse.up();
  await drawing('Draw freehand');
  await page.mouse.move(...point(0.6, 0.27));
  await page.mouse.down();
  await page.mouse.move(...point(0.65, 0.7), { steps: 6 });
  await page.mouse.move(...point(0.72, 0.36), { steps: 6 });
  await page.mouse.up();
  const curveCount = await dots.count();
  assert.ok(curveCount > 3);
  await drawing('Erase points');
  await page.mouse.move(...point(0.57, 0.5));
  await page.mouse.down();
  await page.mouse.move(...point(0.79, 0.55), { steps: 6 });
  await page.mouse.up();
  assert.equal(await dots.count(), 2);
  await page.keyboard.press('Control+z');
  assert.equal(await dots.count(), curveCount);
  const { project, data } = await save();
  assert.deepEqual(
    project.tracks.slice(1, 4).map((t) => [t.name, t.channels, t.input]),
    [
      ['Room 1', 1, '0'],
      ['Room 2', 1, '0'],
      ['Room 3', 1, '0'],
    ],
  );
  const points = project.tracks.find((t) => t.kind === 'aux').mix.curves.pan;
  assert.equal(points.length, curveCount);
  assert.ok(points[0].time > 0.85 && points[0].time < 1.34);
  assert.ok(points[0].value > points[1].value);
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({ name: 'Console.xpectrum', mimeType: 'application/octet-stream', buffer: data });
  await page.locator('.import-progress').waitFor({ state: 'hidden' });
  await picker.waitFor();
  assert.equal(await picker.inputValue(), 'pan');
  await dots.nth(curveCount - 1).waitFor();
  assert.equal(await dots.count(), curveCount);
});

test('touch region hold, independent ruler range, immediate clip moves, rollback on pinch and both zoom axes', async (t) => {
  const { page: p, button: btn, load } = await workspace(t, true);
  const wait = (ms) => p.waitForTimeout(ms);
  await load(file('Voice', 8), file('Guide', 8));
  await btn('Add tracks').waitFor();
  const cdp = await p.context().newCDPSession(p);
  const touch = (type, ...points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type: 'touch' + type,
      touchPoints: points.map(([x, y], id) => ({ id: id + 1, x, y })),
    });
  const lanes = p.locator('[data-track-id] .arrange-lane');
  const r = await p.locator('.time-ruler').boundingBox();
  await touch('Start', [r.x + r.width * 0.38, r.y + 20]);
  await touch('Move', [r.x + r.width * 0.6, r.y + 20]);
  await touch('End');
  await wait(100);
  const range = p.locator('.range-edit');
  const old = await range.innerText();
  const row = await lanes.nth(0).boundingBox();
  const y2 = await lanes.nth(1).boundingBox();
  const start = [row.x + row.width * 0.16, row.y + row.height * 0.5],
    end = [row.x + row.width * 0.6, y2.y + y2.height * 0.64];
  await touch('Start', start);
  await wait(1400);
  assert.equal(await p.locator('.edit-region').count(), 0);
  await p.locator('.edit-region').first().waitFor({ timeout: 1800 });
  await touch('Move', end);
  await wait(100);
  await touch('End');
  await wait(80);
  assert.equal(await p.locator('.edit-region').count(), 2);
  assert.equal(await range.innerText(), old);
  await btn('Region settings').click();
  await btn('Split at edges').click();
  await wait(120);
  assert.equal(await p.locator('.audio-clip').count(), 6);
  assert.equal(await range.innerText(), old);
  await p.keyboard.press('Control+z');
  await wait(120);
  assert.equal(await p.locator('.audio-clip').count(), 2);
  assert.equal(await p.locator('.edit-region').count(), 2);
  const edges = await p.locator('.edit-region').first().boundingBox();
  await p.keyboard.press('Control+d');
  assert.equal(await p.locator('.audio-clip').count(), 4);
  await p.keyboard.press('Control+z');
  assert.deepEqual(await p.locator('.edit-region').first().boundingBox(), edges);
  await btn('Clear region').tap();
  await btn('Select region').tap();
  await touch('Start', [row.x + 180, start[1]]);
  await touch('Move', [row.x + 40, start[1]]);
  await touch('End');
  const leftEdge = p.locator('[data-region-edge=start]').first();
  const rect = await p.locator('.edit-region').first().boundingBox();
  const left = await leftEdge.boundingBox();
  assert.ok(Math.abs(rect.width - 140) < 1);
  await touch('Start', [left.x + 8, start[1]]);
  await touch('Move', [row.x + 60, start[1]]);
  await touch('End');
  const resized = await p.locator('.edit-region').first().boundingBox();
  assert.ok(Math.abs(rect.x + rect.width - resized.x - resized.width) < 1);
  await btn('Clear region').tap();
  const clip = p.locator('.audio-clip').first();
  const original = await clip.boundingBox();
  await touch('Start', [start[0] + 26, start[1]]);
  await touch('Move', [start[0] + 46, start[1]]);
  await touch('Move', [start[0] + 64, start[1]]);
  await touch('End');
  await wait(120);
  const moved = await clip.boundingBox();
  assert.ok(moved.x > original.x + 15);
  assert.equal(await p.locator('.edit-region').count(), 0);
  await p.keyboard.press('Control+z');
  await wait(120);
  const y = start[1];
  await btn('Select region').tap();
  await touch('Start', [row.x + 50, y], [row.x + 150, y]);
  await touch('End');
  assert.equal(await p.locator('.edit-region').count(), 0);
  await btn('Select region').tap();
  await touch('Start', [row.x + 60, y]);
  await touch('Move', [row.x + 70, y + 1]);
  await touch('Start', [row.x + 70, y + 1], [row.x + 135, y + 2]);
  await touch('Move', [row.x + 24, y], [row.x + 207, y + 2]);
  await touch('End');
  await wait(250);
  const after = await clip.boundingBox();
  assert.ok(after.width > original.width * 2);
  assert.equal(await clip.evaluate((n) => n.style.left), '0px');
  await touch('Start', [row.x + 100, row.y + 28], [row.x + 104, row.y + 82]);
  await touch('Move', [row.x + 100, row.y + 3], [row.x + 104, row.y + 124]);
  await touch('End');
  await wait(120);
  const final = await clip.boundingBox();
  assert.ok(final.height > after.height * 1.4);
  await btn('Track height').click();
  await btn('Fit both axes').click();
  await p.keyboard.press('Escape');
  await wait(150);
  await p.mouse.move(row.x + 100, y);
  await p.keyboard.down('Control');
  await p.mouse.wheel(0, -100);
  await p.keyboard.up('Control');
  await wait(100);
  const wide = await clip.boundingBox();
  await p.keyboard.down('Control');
  await p.keyboard.down('Shift');
  await p.mouse.wheel(0, -100);
  await p.keyboard.up('Shift');
  await p.keyboard.up('Control');
  await wait(100);
  const tall = await clip.boundingBox();
  assert.ok(wide.width > original.width * 1.25);
  assert.ok(tall.height > wide.height * 1.18);
  assert.equal(await range.innerText(), old);
});

test('interval pins, tape varispeed and hand-drawn time curves reach playback, print and restored timing', async (t) => {
  const { page, button, load, save, download } = await workspace(t);
  const source = file('Signal', 4);
  // A short, unambiguous sound centered at 1.200 s.
  source.buffer.fill(0, 44);
  for (let i = 57600; i < 57760; i++) {
    const x = Math.round(25000 * Math.sin((i - 57600) * 0.4));
    source.buffer.writeInt16LE(x, 44 + i * 4);
    source.buffer.writeInt16LE(x, 46 + i * 4);
  }
  await load(source);
  await button('Time stretch · Signal').click();
  const map = page.locator('.warp-map').first();
  const box = await map.boundingBox();
  const x = box.x + box.width * 0.3,
    y = box.y + box.height / 2;
  const move = async (x, y, a, b) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(a, b, { steps: 12 });
    await page.mouse.up();
  };
  await page.mouse.click(x, y);
  await map.locator('[data-anchor="1"]').waitFor();
  await move(x, y, x + box.width * 0.15, y);
  assert.match(await map.locator('[data-anchor="1"]').getAttribute('title'), /0:01.80/);
  await button('Stretch settings').click();
  await page.getByLabel('Stretch algorithm').selectOption('tape');
  await page.keyboard.press('Escape');
  await button('Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.09);
  await button('Stop').click();
  await button('Mixdown').click();
  await page.getByLabel('Render rate').selectOption('48000');
  const rendered = await download('Render and export');
  await button('Done').click();
  const pcm = rendered.subarray(rendered.indexOf('data', 36) + 8);
  assert.equal(pcm.length, 48000 * 4 * 8);
  let first = -1;
  for (let i = 0; i < pcm.length; i += 8)
    if (Math.abs(pcm.readFloatLE(i)) > 0.3) {
      first = i / 8;
      break;
    }
  assert.ok(Math.abs(first / 48000 - 1.8) < 0.008, 'rendered transient at ' + first / 48000);
  await button('Curve').click();
  await button('Curve tools · Signal').click();
  await button('Draw freehand').click();
  await move(x, y, x + box.width * 0.38, y - box.height * 0.27);
  await map.locator('[data-anchor]').nth(3).waitFor();
  const { data, project } = await save();
  const timing = project.clips[0].warp;
  assert.equal(timing.mode, 'curve');
  assert.equal(timing.preserve, false);
  assert.equal(timing.pins.length, 3);
  assert.ok(timing.curve.length > 3);
  await button('Stretch settings').click();
  await button('Reset stretch').click();
  await button('Arrange · Signal').click();
  // Opening a project in Arrange should prepare edited audio in the
  // background. Joining the result on Play must not schedule a second job.
  await page.evaluate(() => {
    window.renderedClips = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (data, ...rest) {
      if (data?.edit?.kind === 'stretch' && data.pages) {
        window.renderedClips++;
        this.addEventListener('message', (e) => {
          if (e.data.pages) window.stretchReady = true;
        });
      }
      return post.call(this, data, ...rest);
    };
  });
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({ name: 'Timing.xpectrum', mimeType: 'application/octet-stream', buffer: data });
  await page.locator('.import-progress').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.stretchReady);
  await button('Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.09);
  assert.equal(await page.evaluate(() => window.renderedClips), 1);
  await button('Stop').click();
  await button('Time stretch · Signal').click();
  await map.locator('[data-anchor]').nth(3).waitFor();
  await button('Pins').click();
  assert.match(await map.locator('[data-anchor="1"]').getAttribute('title'), /0:01.80/);
  await button('Time stretch · Master').click();
  await button('Capture mix to stretch').last().click();
  await page.locator('.warp-map').nth(1).waitFor();
  assert.equal(await page.locator('.warp-map').count(), 2);
});

function phrase(name, kind) {
  const rate = 16000,
    sec = kind ? 4.6 : 4,
    w = file(name, sec, rate);
  const tone = (t, f) => Math.sin(2 * Math.PI * t * f);
  for (let i = 0; i < (w.buffer.length - 44) / 4; i++) {
    const t = i / rate,
      v = kind === 1 ? t - 0.33 : kind === 2 ? t - 0.33 + 0.041 * Math.sin((t - 0.33) * Math.PI) : t;
    const j = Math.floor(v * 5),
      f = [450, 1750, 3000, 840, 570, 2400, 360, 1350, 2650][(j * j + 3 * j + Math.floor(j / 3)) % 9],
      pitch = kind === 2 ? 192 : 175;
    const gain = Math.min(1, (v * 5 - j) * 12) * Math.exp(-(v * 5 - j) * (1.4 + (j % 3)));
    const x =
      v < 0 || v >= 4
        ? 0
        : gain *
          (0.3 * tone(kind === 1 ? v : t, pitch) +
            0.12 * tone(kind === 1 ? v : t, f + pitch * 0.07) +
            0.15 * tone(kind === 1 ? v : t, 2 * f));
    const n = Math.round(x * (kind ? 16000 : 32000));
    w.buffer.writeInt16LE(n, 44 + i * 4);
    w.buffer.writeInt16LE(n, 46 + i * 4);
  }
  return w;
}
test('Console Match aligns actual clips, auditions before and after, keeps the pre-roll and persists local stretch markers', async (t) => {
  const { page: p, button: btn, load, save } = await workspace(t);
  const wait = (ms) => p.waitForTimeout(ms);
  const method = 2;
  await load(phrase('Main', 0), phrase('Take', method));
  await btn('Match').click();
  await p.getByLabel('Reference clip').selectOption('1');
  if (method === 2) await btn('Vocal takes').click();
  await btn('Find matches').click();
  await btn('Play preview').waitFor({ timeout: 8000 });
  await btn('Play preview').click();
  await btn('Pause preview').waitFor();
  await wait(650);
  await btn('Before').click();
  await wait(300);
  await btn('After').click();
  await wait(200);
  await btn('Pause preview').click();
  await btn('Align clips').click();
  await wait(220);
  await btn('Match').click();
  await btn('Loudness').click();
  await p.getByLabel('Reference clip').selectOption('1');
  await btn('Measure levels').click();
  await btn('Play preview').waitFor({ timeout: 10000 });
  await btn('Match clip gain').click();
  await wait(150);
  const { project: proj } = await save();
  assert.ok(Math.abs(proj.clips[0].start - 0.33) < 0.05);
  assert.equal(proj.clips[1].start, 0);
  assert.ok(proj.clips[1].gain > 4.5);
  assert.ok(proj.clips[1].warp.pins.length > 5);
  await p.keyboard.press('Control+z');
  await p.keyboard.press('Control+z');
  const prev = (await save()).project;
  assert.ok(prev.clips.every((c) => c.start === 0 && c.gain === 0 && !c.warp));
});

test('scrolling a large timeline keeps automation editable, restores points and selects across off-screen tracks', async (t) => {
  const { page, button, load } = await workspace(t);
  await load(file('Guide', 6));
  await button('Add tracks').click();
  const form = page.getByRole('dialog', { name: 'Add tracks' });
  await form.getByRole('button', { name: 'Audio', exact: true }).click();
  await form.getByLabel('Number of tracks').fill('32');
  await button('Add 32 tracks').click();
  await button('Automation · Guide').click();
  const tracks = page.locator('[data-track-id]'),
    bottom = tracks.nth(32);
  assert.equal(await tracks.count(), 34);
  // Headers remain available as drop targets. The expensive controls
  // enter/leave the DOM as the channel approaches the viewport.
  const mixer = page.locator('.mixer-scroll');
  const channels = mixer.locator('[data-strip-id]');
  assert.equal(await channels.count(), 34);
  await channels.nth(1).locator('.volume-fader').waitFor();
  assert.ok((await mixer.locator('.volume-fader').count()) < 24);
  await mixer.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await channels.nth(31).locator('.volume-fader').waitFor();
  await channels.nth(1).locator('.volume-fader').waitFor({ state: 'detached' });
  await mixer.evaluate((el) => {
    el.scrollLeft = 0;
  });
  await channels.nth(1).locator('.volume-fader').waitFor();
  await bottom.scrollIntoViewIfNeeded();
  await bottom.locator('[data-mode="automation"]').click();
  const select = bottom.locator('select');
  await select.selectOption('mute');
  const lane = bottom.locator('.automation-lane');
  await lane.waitFor();
  const { x, y, width, height } = await lane.boundingBox();
  await page.mouse.click(x + width * 0.18, y + height * 0.75);
  await page.mouse.click(x + width * 0.5, y + height * 0.28);
  const points = lane.locator('[data-point]');
  await points.nth(1).waitFor();
  await tracks.first().scrollIntoViewIfNeeded();
  await tracks.first().locator('.automation-lane').waitFor();
  await bottom.scrollIntoViewIfNeeded();
  await points.nth(1).waitFor();
  await bottom.locator('[data-mode="arrange"]').click();
  await page.getByLabel('Console position', { exact: true }).press('End');
  const mute = bottom.locator('.mute-solo button').first();
  await bottom.locator('.mute-solo button[aria-pressed=true]').first().waitFor();
  await mute.click();
  await select.waitFor();
  assert.equal(await select.inputValue(), 'mute');
  await bottom.locator('[data-mode="arrange"]').click();
  await button('Select region').click();
  await tracks.first().scrollIntoViewIfNeeded();
  const frame = await page.locator('.arrange-scroll').boundingBox();
  const row = await tracks.first().locator('.arrange-lane').boundingBox();
  await page.mouse.move(row.x + 36, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(row.x + 174, frame.y + frame.height - 5, { steps: 4 });
  await page.waitForFunction(() => {
    const n = document.querySelector('.arrange-scroll');
    return n.scrollHeight > n.clientHeight && n.scrollTop + n.clientHeight >= n.scrollHeight - 5;
  });
  await page.mouse.up();
  await button('Region settings').click();
  assert.equal(await page.locator('.region-tracks b').count(), 34);
});

test('a disconnected device cannot strand an instrument session during priming and playback can retry', async (t) => {
  const { page, button, load } = await workspace(t);
  await load(file('Guide', 3));
  await addTrack(button, 'Instrument');
  await page.locator('.midi-roll').waitFor();
  await page.evaluate(() => {
    const original = AudioContext.prototype.resume;
    let calls = 0;
    AudioContext.prototype.resume = function () {
      // Simulate losing the output device after preloading the worklet.
      if (++calls === 2) return new Promise(() => {});
      return original.call(this);
    };
  });
  await button('Play').click();
  await page
    .getByText(/Audio output did not start/)
    .first()
    .waitFor();
  assert.equal(await page.locator('.arrange-row').count(), 3);
  await button('Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]').value) > 0.2);
  await button('Stop').click();
  assert.equal(await page.evaluate(() => window.requests.length), 0);
});

test('console keeps independent track views, draws separated L/R planes and overlays automated parameters', async (t) => {
  const { page, load, button, save } = await workspace(t);
  // Opposite silent halves make a summed, duplicated or swapped channel
  // fail the canvas test. The other track contains actual mono PCM.
  const sample = file('Split', 4, 24000);
  const mono = file('Mono', 2, 24000);
  const frames = (sample.buffer.length - 44) / 4;
  mono.buffer.writeUInt16LE(1, 22);
  mono.buffer.writeUInt32LE(24000 * 2, 28);
  mono.buffer.writeUInt16LE(2, 32);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.sin((i * Math.PI) / 8) * 30000);
    sample.buffer.writeInt16LE(i < frames / 2 ? v : 0, 44 + i * 4);
    sample.buffer.writeInt16LE(i < frames / 2 ? 0 : v, 46 + i * 4);
    mono.buffer.writeInt16LE(v, 44 + i * 2);
  }
  await load(sample, mono);
  const rows = page.locator('.arrange-row[data-track-id]'),
    first = rows.nth(0),
    second = rows.nth(1);
  const modes = () => rows.evaluateAll((items) => items.map((item) => item.dataset.view));
  assert.deepEqual(await modes(), ['arrange', 'arrange', 'automation']);
  assert.equal(await page.locator('.timeline-tools').count(), 0);
  for (const name of ['Select region', 'Track height']) {
    assert.equal(await page.locator('.desk-toolbar').getByRole('button', { name, exact: true }).count(), 1);
  }
  const add = page.locator('.rail-tools').getByRole('button', { name: 'Add tracks', exact: true });
  assert.equal((await add.innerText()).trim(), '');
  await page.waitForFunction(() => {
    const c = document.querySelector('canvas[data-channels="2"]');
    if (!c?.width || c.height < 20) return false;
    const pixel = (x, y) =>
      c.getContext('2d').getImageData(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1).data[3];
    return pixel(0.25, 0.1) > 100 && pixel(0.75, 0.63) > 100;
  });
  const plane = async (selector) =>
    page.locator(selector).evaluate((c) => {
      const pixel = (x, y) =>
        c.getContext('2d').getImageData(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1).data[3] > 100;
      return [pixel(0.25, 0.1), pixel(0.75, 0.1), pixel(0.25, 0.63), pixel(0.75, 0.63)];
    });
  assert.deepEqual(await plane('canvas[data-channels="2"]'), [true, false, false, true]);
  assert.deepEqual(await plane('canvas[data-channels="1"]'), [true, true, true, true]);
  const divider = page.getByRole('separator', { name: 'Resize track headers' });
  const previous = await first.locator('.arrange-lane').boundingBox();
  const grip = await divider.boundingBox();
  const x = grip.x + grip.width / 2,
    y = grip.y + 23;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 72, y, { steps: 6 });
  await page.mouse.up();
  const check = async (delta) => {
    for (const el of [first.locator('.arrange-lane'), second.locator('.arrange-lane'), page.locator('.time-ruler')]) {
      const current = await el.boundingBox();
      assert.ok(Math.abs(current.x - previous.x - delta) < 1);
      assert.ok(Math.abs(current.width - previous.width + delta) < 1);
    }
  };
  await check(72);
  await divider.press('ArrowLeft');
  await check(64);
  await divider.press('Enter');
  await check(0);
  await button('Automation · Split').click();
  await button('Time stretch · Mono').click();
  assert.deepEqual(await modes(), ['automation', 'stretch', 'automation']);
  assert.equal(await second.locator('.warp-map').count(), 1);
  const picker = page.getByLabel('Automation parameter · Split');
  const lane = first.locator('.automation-lane');
  const box = await lane.boundingBox();
  for (const [key, a, b] of [
    ['gain', 0.15, 0.7],
    ['pan', 0.35, 0.58],
    ['mute', 0.58, 0.8],
    ['fx.mid', 0.72, 0.38],
  ]) {
    await picker.selectOption(key);
    await page.mouse.click(box.x + box.width * a, box.y + box.height * b);
    assert.equal(await lane.locator('[data-point]').count(), 1);
  }
  const lines = lane.locator('path[data-curve]');
  assert.equal(await lines.count(), 4);
  assert.equal(new Set(await lines.evaluateAll((els) => els.map((el) => getComputedStyle(el).stroke))).size, 4);
  assert.equal(await lane.locator('path[data-current]').getAttribute('data-curve'), 'fx.mid');
  await button('Edit Pan automation · Split').click();
  assert.equal(await picker.inputValue(), 'pan');
  assert.equal(await lines.count(), 4);
  assert.equal(await lane.locator('[data-point]').count(), 1);
  assert.equal(await lane.locator('path[data-current]').getAttribute('data-curve'), 'pan');
  await button('Automation · Split').click();
  assert.deepEqual(await modes(), ['arrange', 'stretch', 'automation']);
  await button('Automation · Split').click();
  assert.equal(await picker.inputValue(), 'pan');
  assert.equal(await lines.count(), 4);
  await button('Time stretch · Mono').click();
  assert.deepEqual(await modes(), ['automation', 'arrange', 'automation']);
  const { project } = await save();
  const curves = project.tracks[0].mix.curves;
  for (const key of ['pan', 'gain', 'mute', 'fx.mid']) assert.equal(curves[key].length, 1);
});

test('touch rail resizing keeps all track views aligned, bounded and independent on small screens', async (t) => {
  const { page, button, load } = await workspace(t, true);
  await load(file('Voice', 3), file('Guide', 3));
  const handle = page.getByRole('separator', { name: 'Resize track headers' });
  const cdp = await page.context().newCDPSession(page);
  const move = async (dx) => {
    const r = await handle.boundingBox();
    const x = r.x + r.width / 2,
      y = r.y + 100;
    for (const [type, delta] of [
      ['touchStart', 0],
      ['touchMove', dx],
      ['touchEnd', 0],
    ]) {
      await cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: x + delta, y }],
      });
    }
  };
  const prev = Number(await handle.getAttribute('aria-valuenow'));
  await move(100);
  assert.equal(await handle.getAttribute('aria-valuenow'), await handle.getAttribute('aria-valuemax'));
  assert.ok(Number(await handle.getAttribute('aria-valuenow')) > prev);
  await move(-135);
  assert.equal(await handle.getAttribute('aria-valuenow'), await handle.getAttribute('aria-valuemin'));
  await handle.tap({ position: { x: 5, y: 49 } });
  await handle.tap({ position: { x: 5, y: 49 } });
  assert.equal(Number(await handle.getAttribute('aria-valuenow')), prev);
  await button('Automation · Voice').tap();
  await button('Time stretch · Guide').tap();
  await page.getByLabel('Automation parameter · Voice').selectOption('pan');
  await button('Curve').tap();
  const lanes = page.locator('[data-track-id]');
  assert.deepEqual(await lanes.evaluateAll((els) => els.map((el) => el.dataset.view)), [
    'automation',
    'stretch',
    'automation',
  ]);
  await button('Arrange · Voice').tap();
  assert.deepEqual(await lanes.evaluateAll((els) => els.map((el) => el.dataset.view)), [
    'arrange',
    'stretch',
    'automation',
  ]);
  for (const [width, height] of [
    [320, 628],
    [390, 844],
    [889, 1111],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const clipped = await page
      .locator('.desk-toolbar,.rail-tools,.track-head,.lane-controls,.lane-timing,.lane-parameter,.track-views')
      .evaluateAll((nodes) =>
        nodes
          .filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
          .map((el) => el.className),
      );
    assert.deepEqual(clipped, [], width + ' px: ' + clipped);
    const edge = await handle.boundingBox();
    const zero = await page.locator('.time-ruler > span').first().boundingBox();
    assert.ok(zero.x > edge.x + edge.width, 'The track divider covers the first timestamp at ' + width + ' px');
  }
});

test('the header keeps Mixdown beside Open while the tools row has room for clipboard and region actions', async (t) => {
  const { page, button, load } = await workspace(t, true);
  await page.setViewportSize({ width: 1366, height: 780 });
  await load(file('Guide', 12), file('Double', 12));
  await button('Select region').click();
  const lane = await page.locator('[data-track-id] .arrange-lane').first().boundingBox();
  await page.mouse.move(lane.x + 36, lane.y + 35);
  await page.mouse.down();
  await page.mouse.move(lane.x + 560, lane.y + lane.height + 22, { steps: 6 });
  await page.mouse.up();
  await button('Region settings').waitFor();
  await page.keyboard.press('Control+c');
  await button('Paste at playhead').waitFor();
  await button('Expand timeline').click();
  for (const width of [
    320, 375, 416, 460, 660, 667, 720, 768, 844, 889, 899, 1024, 1181, 1194, 1280, 1291, 1366, 1441, 1680, 1920,
  ]) {
    await page.setViewportSize({ width, height: width >= 660 ? Math.min(width - 1, 780) : 780 });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const bounds = await page
      .locator('.desk-toolbar')
      .evaluate((el) => ({ size: el.clientWidth, overflow: el.scrollWidth - el.clientWidth }));
    assert.ok(bounds.overflow <= 1, JSON.stringify({ width, ...bounds }));
    const toolbar = page.getByRole('group', { name: 'Console tools' });
    if (width >= 660) {
      assert.equal(await button('More tools').count(), 0);
      for (const title of [
        'Clip settings',
        'Split at region edges (S)',
        'Copy region',
        'Paste at playhead',
        'Duplicate region',
        'Delete region',
        'Add marker (M)',
        'Zoom in',
        'Zoom out',
        'Fit',
        'Audio I/O',
      ]) {
        assert.ok(await toolbar.getByRole('button', { name: title, exact: true }).isVisible(), title + ' at ' + width);
      }
      assert.ok(await toolbar.getByLabel('Snap', { exact: true }).isVisible());
    } else assert.ok(await button('More tools').isVisible());
    assert.equal(await toolbar.getByRole('button', { name: 'Mixdown' }).count(), 0);
    const openBox = await page.locator('.app-header .open-button').boundingBox();
    const mixBox = await page.locator('.app-header .mixdown-launch').boundingBox();
    assert.ok(openBox.x + openBox.width <= mixBox.x && openBox.y === mixBox.y && openBox.height === mixBox.height);
    const logo = await page.locator('.app-header .wordmark').boundingBox();
    const clock = await page.locator('.app-header .playback-time').boundingBox();
    if (clock && clock.x < logo.x + logo.width)
      assert.ok(logo.y + logo.height <= clock.y + 0.5, 'time overlaps logo at ' + width);
    for (const title of ['Select region', 'Region settings', 'Track height', 'Mixdown']) {
      const r = await button(title).boundingBox();
      assert.ok(r.x >= 0 && r.x + r.width <= width + 1, title + ' at ' + width);
    }
  }
});

async function touchDrag(page) {
  const cdp = await page.context().newCDPSession(page);
  return async ([x, y], [endX, endY], cancel = false) => {
    const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    await send('touchStart', [{ x, y }]);
    for (let i = 1; i <= 6; i++)
      await send('touchMove', [{ x: x + ((endX - x) * i) / 6, y: y + ((endY - y) * i) / 6 }]);
    await send(cancel ? 'touchCancel' : 'touchEnd', []);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
}
test('individual track edges follow global height, both reorder surfaces share one undoable order and session layout', async (t) => {
  const { page, load, button, save } = await workspace(t, true);
  await page.setViewportSize({ width: 1280, height: 960 });
  await load(file('Lead', 4), file('Beat', 4), file('Bass', 4));
  const rows = page.locator('[data-track-id]'),
    header = rows.locator('.track-name'),
    strips = page.locator('[data-strip-id] [data-reorder=track]');
  const drag = await touchDrag(page);
  const edge = page.getByRole('separator', { name: 'Resize track · Lead' });
  const size = async (i) => (await rows.nth(i).boundingBox()).height;
  const center = async (locator) => {
    const b = await locator.boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const check = async (names) => {
    assert.deepEqual(await header.allTextContents(), names);
    assert.deepEqual(await strips.allTextContents(), names);
    assert.equal(await page.locator('dialog[open],.track-insertion,.moving-track').count(), 0);
  };
  const labels = ['Lead', 'Beat', 'Bass', 'Master'];
  const resized = ['Beat', 'Lead', 'Bass', 'Master'];
  await check(labels);
  const h = await size(0);
  const [x, y] = await center(edge);
  await drag([x, y], [x, y + 43], true);
  assert.equal(await size(0), h);
  await drag([x, y], [x, y + 43]);
  assert.equal(await size(0), h + 43);
  assert.equal(await size(1), h);
  await page.keyboard.press('Control+z');
  assert.equal(await size(0), h);
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await size(0), h + 43);
  const start = await center(header.first());
  const dest = await center(header.nth(1));
  await drag(start, [dest[0], dest[1] + h * 0.55]);
  await check(resized);
  assert.equal(await size(1), h + 43);
  await page.keyboard.press('Control+z');
  await check(labels);
  await page.keyboard.press('Control+Shift+z');
  await check(resized);
  const src = await center(strips.nth(1)),
    next = await center(strips.nth(2));
  await drag(src, [next[0] + 45, next[1]]);
  const order = ['Beat', 'Bass', 'Lead', 'Master'];
  await check(order);
  const { project, data } = await save();
  assert.deepEqual(project.trackOrder, await rows.evaluateAll((els) => els.map((el) => el.dataset.trackId)));
  assert.equal(Object.keys(project.trackSizes).length, 1);
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({ name: 'Layout.xpectrum', mimeType: 'application/octet-stream', buffer: data });
  await page.locator('.import-progress').waitFor({ state: 'hidden' });
  await check(order);
  assert.equal(await size(2), h + 43);
  await button('Track height').click();
  const slider = page.getByRole('slider', { name: 'Track height' });
  await slider.press('ArrowRight');
  assert.equal(await size(0), h + 1);
  assert.equal(await size(2), Math.round(((h + 1) * (h + 43)) / h));
  await page.keyboard.press('Escape');
  await edge.tap();
  await edge.tap();
  assert.equal(await size(2), h + 1);
  await header.first().press('Alt+ArrowDown');
  await check(['Bass', 'Beat', 'Lead', 'Master']);
  await strips.nth(1).press('Alt+ArrowLeft');
  await check(order);
  await strips.first().tap();
  await page.locator('dialog[open]').waitFor();
});

test('automation range, individual points, brush and keyboard edits work by touch without deleting clips', async (t) => {
  const { page, load, button, save } = await workspace(t, true);
  await page.setViewportSize({ width: 1280, height: 884 });
  await load(file('Voice', 10));
  const drag = await touchDrag(page);
  await button('Automation · Voice').tap();
  const lane = page.locator('[data-track-id]').first().locator('.automation-lane');
  const plot = await lane.locator('.automation-plot').boundingBox();
  const at = (x, y) => [plot.x + x * plot.width, plot.y + y * plot.height];
  const tool = async (name) => {
    await button('Curve tools · Voice').tap();
    await button(name).tap();
  };
  const dots = lane.locator('[data-point]');
  const count = async (n) => assert.equal(await lane.locator('[data-point][aria-pressed=true]').count(), n);
  const values = () => dots.evaluateAll((ns) => ns.map((n) => [parseFloat(n.style.left), parseFloat(n.style.top)]));
  for (const x of [0.08, 0.23, 0.37, 0.49, 0.68, 0.82]) await page.touchscreen.tap(...at(x, 0.35 + x * 0.35));
  const orig = await values();
  assert.equal(orig.length, 6);
  await button('Select region').tap();
  await drag(at(0.58, 0.78), at(0.19, 0.42));
  await count(3);
  assert.equal(await page.locator('.edit-region').count(), 0);
  await drag(at(0.29, 0.6), at(0.31, 0.4));
  const raised = await values();
  for (const i of [1, 2, 3]) {
    assert.equal(raised[i][0], orig[i][0]);
    assert.ok(Math.abs(orig[i][1] - raised[i][1] - 20) < 1);
  }
  for (const i of [0, 4, 5]) assert.deepEqual(raised[i], orig[i]);
  await button('Lower selected points').tap();
  assert.ok((await values())[2][1] > raised[2][1]);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await values(), raised);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await values(), orig);
  await count(3);
  await page.keyboard.press('Delete');
  assert.equal(await dots.count(), 3);
  await page.keyboard.press('Control+z');
  await count(3);
  await dots.nth(2).tap();
  await count(1);
  await button('Delete selected points').tap();
  assert.equal(await dots.count(), 5);
  await page.keyboard.press('Control+z');
  await count(1);
  await page.keyboard.press('Escape');
  await count(0);
  await tool('Select points in range');
  await drag(at(0.04, 0.81), at(0.72, 0.52));
  await count(5);
  await button('Delete automation points').tap();
  assert.equal(await dots.count(), 1);
  await page.keyboard.press('Control+z');
  await count(5);
  await tool('Draw freehand');
  await drag(at(0.12, 0.71), at(0.61, 0.36), true);
  assert.deepEqual(await values(), orig);
  await drag(at(0.12, 0.71), at(0.61, 0.36));
  assert.ok((await dots.count()) > 6);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await values(), orig);
  await tool('Add or move points');
  await dots.nth(1).click();
  await dots.nth(3).click({ modifiers: ['Shift'] });
  await count(3);
  const before = await dots.nth(1).boundingBox();
  await page.mouse.move(before.x + 10, before.y + 10);
  await page.mouse.down();
  await page.mouse.move(before.x + 45, before.y + 19, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await values(), orig);
  await count(3);
  await drag([before.x + 10, before.y + 10], [before.x + 50, before.y + 19]);
  const moved = await values();
  for (const i of [1, 2, 3]) assert.ok(Math.abs(moved[i][0] - orig[i][0] - 40) < 1);
  await page.keyboard.press('Control+z');
  await count(3);
  assert.deepEqual(await values(), orig);
  await page.keyboard.press('Control+Shift+z');
  await count(3);
  assert.deepEqual(await values(), moved);
  await page.keyboard.press('Control+a');
  await count(6);
  await page.keyboard.press('Backspace');
  assert.equal(await dots.count(), 0);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await values(), moved);
  await page.getByLabel('Automation parameter · Voice').selectOption('pan');
  await count(0);
  await page.touchscreen.tap(...at(0.22, 0.73));
  await page.getByLabel('Automation parameter · Voice').selectOption('gain');
  await dots.first().tap();
  await page.keyboard.press('Control+a');
  await button('Delete selected points').tap();
  const { project } = await save();
  assert.equal(project.clips.length, 1);
  assert.equal(project.tracks[0].mix.curves.gain.length, 0);
  assert.equal(project.tracks[0].mix.curves.pan.length, 1);
});

test('dense automation targets the nearest handle, selects beyond the viewport and leaves audio untouched', async (t) => {
  const { page, load, button, save } = await workspace(t);
  await page.setViewportSize({ width: 1280, height: 744 });
  await load(file('Dense', 12));
  const { data, offset } = await save();
  const doc = JSON.parse(data.subarray(12, offset));
  const gain = Array.from({ length: 12000 }, (_, i) => ({ time: i * 0.001, value: -6 }));
  doc.project.tracks[0].mix.curves.gain = gain;
  const manifest = Buffer.from(JSON.stringify(doc));
  data.writeUInt32LE(manifest.length, 8);
  await page.getByLabel('Open Xpectrum session').setInputFiles({
    name: 'Dense.xpectrum',
    mimeType: 'application/octet-stream',
    buffer: Buffer.concat([data.subarray(0, 12), manifest, data.subarray(offset)]),
  });
  await page.locator('.import-progress').waitFor({ state: 'hidden' });
  await button('Automation · Dense').click();
  const plot = page.locator('[data-track-id]').first().locator('.automation-plot');
  const dots = plot.locator('button[data-point]');
  await dots.nth(24).waitFor();
  const trace = plot.locator('canvas[data-current]');
  await trace.waitFor();
  assert.ok(
    await trace.evaluate((canvas) => {
      const g = canvas.getContext('2d');
      return g.getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v > 180);
    }),
    'dense trace must have visible pixels',
  );
  await trace.dispatchEvent('contextlost');
  // A flat curve has a zero-height SVG geometry box even with a visible stroke.
  const fallback = plot.locator('path[data-current]');
  assert.ok(await fallback.evaluate((path) => path.getTotalLength() > 300 && getComputedStyle(path).stroke !== 'none'));
  assert.ok((await dots.count()) < 160);
  const index = await dots.nth(21).getAttribute('data-point');
  const bounds = await dots.nth(21).boundingBox();
  await page.mouse.click(bounds.x + 10, bounds.y + 10);
  const grip = page.locator('.point-grip');
  await grip.waitFor();
  assert.equal(await plot.locator('button[aria-pressed=true]').getAttribute('data-point'), index);
  await button('Clear point selection').click();
  await button('Zoom in').click();
  await button('Curve tools · Dense').click();
  await button('Select points in range').click();
  const rect = await plot.boundingBox();
  const scroller = page.locator('.arrange-scroll');
  await page.mouse.move(rect.x + 46, rect.y + rect.height * 0.68);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width - 1, rect.y + rect.height * 0.74, { steps: 6 });
  await page.waitForFunction(() => document.querySelector('.arrange-scroll').scrollLeft > 140);
  await page.mouse.up();
  const count = Number(await grip.textContent());
  assert.ok(count > (await dots.count()));
  const left = await scroller.evaluate((el) => el.scrollLeft);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await scroller.evaluate((el) => el.scrollLeft), left);
  await button('Delete selected points').click();
  const { project } = await save();
  assert.equal(project.tracks[0].mix.curves.gain.length, 12000 - count);
  assert.deepEqual(project.clips, doc.project.clips);
});

test('confirmed I/O records from the footer and R, follows newly armed punch targets and never opens setup', async (t) => {
  const { page, button, load, range, save, states } = await workspace(t);
  await load(file('Keys', 4), file('Guitar', 4));
  await range();
  await button('Arm Keys').click();
  await button('Audio I/O').first().click();
  await page.getByLabel('Punch range').check();
  await page.getByLabel('Sample rate').selectOption('48000');
  await page.getByLabel('Channels').selectOption('1');
  await button('Apply settings').click();
  assert.equal(await page.evaluate(() => window.requests.length), 0);
  for (let i = 0; i < 2; i++) {
    if (!i) await button('Record').click();
    else {
      await button('Arm Keys').click();
      await button('Arm Guitar').click();
      await page.locator('body').click({ position: { x: 2, y: 2 } });
      await page.keyboard.press('r');
    }
    await button('Finish recording').waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await button('Record').waitFor();
    await page
      .locator('.audio-clip')
      .nth(2 + i)
      .waitFor();
  }
  assert.deepEqual(await states(), ['ended', 'ended']);
  const { project, documents } = await save();
  assert.deepEqual(
    project.clips.slice(2).map((c) => c.track),
    project.tracks.slice(0, 2).map((t) => t.id),
  );
  for (const c of project.clips.slice(2)) assert.ok(Math.abs(c.start - project.range.start) < 1 / 48000);
  for (const d of documents.slice(2)) {
    assert.equal(d.channels, 1);
    assert.equal(d.rate, 48000);
    assert.ok(Math.abs(d.frames - (project.range.end - project.range.start) * 48000) < 1.01);
  }
});

test('remembered recording settings survive refresh with monitoring off, and pending input can be stopped', async (t) => {
  const { page, button, states } = await workspace(t, true);
  await button('Open or record').tap();
  await button('Audio I/O').tap();
  await page.getByLabel('Sample rate').selectOption('44100');
  await page.getByLabel('Input monitoring').check();
  await button('Apply settings').tap();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await button('Open or record').tap();
  await button('Audio I/O').tap();
  assert.equal(await page.getByLabel('Input monitoring').isChecked(), false);
  assert.equal(await page.getByLabel('Sample rate').inputValue(), '44100');
  await button('Close').tap();
  assert.deepEqual(await states(), []);
  await page.evaluate(() => (window.access = 'wait'));
  await button('Open or record').tap();
  await button('Record audio').tap();
  await page.waitForFunction(() => !!window.grant);
  await button('Cancel').tap();
  await page.evaluate(() => window.grant());
  await page.waitForFunction(() => window.inputs[0]?.readyState === 'ended');
  await page.evaluate(() => (window.access = 'allow'));
  await button('Open or record').tap();
  await button('Record audio').tap();
  await button('Stop and keep').waitFor();
  assert.equal(await button('Start recording').count(), 0);
  await page.waitForTimeout(430);
  await button('Stop and keep').tap();
  await button('Open another').waitFor();
  assert.deepEqual(await states(), ['ended', 'ended']);
  await button('Console').tap();
  await page.evaluate(() => (window.access = 'deny'));
  await button('Record').tap();
  await page.getByText(/Audio access was blocked/).waitFor();
  assert.deepEqual(await states(), ['ended', 'ended']);
  await page.evaluate(() => (window.access = 'wait'));
  await page.evaluate(() => delete window.grant);
  await button('Record').tap();
  await page.waitForFunction(() => !!window.grant);
  await button('Connecting input').waitFor();
  assert.equal(await button('Open another').isDisabled(), true);
  assert.equal(await button('Mixdown').isDisabled(), true);
  await page.keyboard.press('Control+s');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await button('Stop').tap();
  await page.evaluate(() => window.grant());
  await page.waitForFunction(() => window.inputs[2]?.readyState === 'ended');
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('Editor falls back to editable I/O after a blocked quick take, then records without setup', async (t) => {
  const { page, button, states } = await workspace(t, true);
  await button('Open or record').tap();
  await button('Audio I/O').tap();
  await button('Apply settings').tap();
  await page.evaluate(() => (window.access = 'deny'));
  await button('Open or record').tap();
  await button('Record audio').tap();
  await page
    .getByText(/Audio access was blocked/)
    .first()
    .waitFor();
  await page.getByLabel('Latency mode').selectOption('balanced');
  await page.evaluate(() => (window.access = 'allow'));
  await button('Check input').tap();
  await button('Release input').waitFor();
  await button('Start recording').tap();
  await button('Stop and keep').waitFor();
  await page.waitForTimeout(430);
  await button('Stop and keep').tap();
  await button('Open another').waitFor();
  assert.deepEqual(await states(), ['ended']);
  await button('Open another').tap();
  await button('Record audio').tap();
  await button('Stop and keep').waitFor();
  await page.waitForTimeout(430);
  await button('Stop and keep').tap();
  await page.waitForFunction(() => window.inputs[1]?.readyState === 'ended');
  assert.deepEqual(await states(), ['ended', 'ended']);
});

test('dense takes keep individual clip targets, zoom into stereo detail and support paged sampler search', async (t) => {
  const { page, load, button, save } = await workspace(t);
  await page.setViewportSize({ width: 1360, height: 850 });
  await load(file('Studio', 12));
  const { data, offset } = await save();
  const doc = JSON.parse(data.subarray(12, offset));
  const source = doc.project.clips[0];
  doc.project.clips = Array.from({ length: 128 }, (_, i) => ({
    ...source,
    id: crypto.randomUUID(),
    start: i * 0.09,
    offset: i * 0.09,
    length: 0.09,
  }));
  const manifest = Buffer.from(JSON.stringify(doc));
  data.writeUInt32LE(manifest.length, 8);
  await page
    .getByLabel('Open Xpectrum session')
    .setInputFiles({
      name: 'Cuts.xpectrum',
      mimeType: 'application/octet-stream',
      buffer: Buffer.concat([data.subarray(0, 12), manifest, data.subarray(offset)]),
    });
  await page.waitForFunction(() => document.querySelector('.clip-overview')?.width > 10);
  assert.equal(await page.locator('.audio-clip').count(), 128);
  assert.ok((await page.locator('.audio-clip canvas').count()) <= 1);
  const id = doc.project.clips[20].id;
  const cut = page.locator('[data-clip-id="' + id + '"]');
  await cut.click();
  assert.equal(await cut.getAttribute('aria-pressed'), 'true');
  await button('Zoom in').first().click();
  await button('Zoom in').first().click();
  await page.locator('.audio-clip:not(.selected) canvas[data-channels="2"]').first().waitFor();
  await button('Add tracks').first().click();
  await button('Instrument').click();
  await button('Sampler').click();
  await button('Add 1 track').click();
  await button('Inserts').click();
  await button('Open Sampler').click();
  const dialog = page.locator('dialog.sampler');
  await dialog.getByLabel('Sample source').selectOption('browse');
  await dialog.getByLabel('Find a clip').fill('Studio');
  await button('Next clips').click();
  const rows = dialog.getByLabel('Timeline clips');
  assert.equal(await rows.locator('option').count(), 33);
  await rows.selectOption({ index: 2 });
  await dialog
    .getByLabel('Sample source')
    .locator('option:checked', { hasText: '8.73 s' })
    .waitFor({ state: 'attached' });
  assert.equal(await dialog.locator('[role=alert]').count(), 0);
});
