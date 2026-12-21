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
      return el.offsetWidth === el.width && data.some((n) => n > 0);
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
  await button('Start recording').click();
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
  await button('Render and export').click();
  const rendered = await download('Export WAV');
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
