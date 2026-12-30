import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution, workspace, wav } from './agent-fixtures.mjs';

test('phone tempo track supports precise edits, a slow touch stroke, undo and hiding', async (t) => {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + '/studio/');
  const tap = (name) => page.getByRole('button', { name, exact: true }).first().tap();
  await tap('Console');
  const lane = page.locator('.tempo-row');
  const dots = lane.locator('.tempo-handle');
  assert.equal(await lane.count(), 0);
  await tap('Add tracks');
  await tap('Tempo');
  await tap('Add tempo track');
  await lane.waitFor();
  const box = await lane.locator('.tempo-viewport').boundingBox();
  assert.ok(box.width > 140);
  const bpm = page.getByLabel('Tempo point BPM');
  const first = box.x + box.width * 0.36;
  await page.touchscreen.tap(first, box.y + 40);
  const value = await bpm.inputValue();
  // These points are closer in time than a single marker's width but
  // clearly separated vertically. Keep both visible and selectable.
  await page.touchscreen.tap(first + 6, box.y + 100);
  assert.equal(await dots.count(), 3);
  await bpm.fill(String(+value - 11));
  await bpm.press('Enter');
  // The touch targets now overlap. The far marker is selected and on
  // top, but the original point should still be reachable by tapping it.
  await page.touchscreen.tap(first, box.y + 40);
  assert.equal(await bpm.inputValue(), value);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  assert.equal(await dots.count(), 2);
  await page.touchscreen.tap(box.x + box.width * 0.81, box.y + 95);
  assert.equal(await dots.count(), 3);
  await bpm.fill('77.5');
  await bpm.press('Enter');
  assert.equal(await bpm.inputValue(), '77.5');
  await page.getByLabel('Tempo transition').selectOption('step');
  await tap('Draw tempo curve');
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i <= 35; i++) {
    const x = box.x + box.width * (0.15 + i * 0.017),
      y = box.y + 66 + 30 * Math.sin(i / 4);
    await cdp.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x, y }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const count = await dots.count();
  // A selected handle can appear even when its neighbours are too
  // close for separate touch targets. Compare the full curve on reopen.
  const path = lane.locator('.tempo-surface svg path').last();
  const trajectory = await path.getAttribute('d');
  assert.ok(count > 8, 'A continuous stroke should keep both bends');
  const obscured = await dots.evaluateAll((nodes) => {
    const labels = nodes.flatMap((n) => [...n.querySelectorAll('span')].map((s) => s.getBoundingClientRect()));
    return nodes.some((n) => {
      const r = n.getBoundingClientRect();
      const x = r.left + r.width / 2,
        y = r.top + r.height / 2;
      return labels.some((l) => l.left < x + 4 && l.right > x - 4 && l.top < y + 4 && l.bottom > y - 4);
    });
  });
  assert.equal(obscured, false, 'BPM labels must leave the tempo markers visible');
  await page.keyboard.press('Control+z');
  assert.equal(await dots.count(), 3);
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await dots.count(), count);
  await tap('Hide tempo track');
  await lane.waitFor({ state: 'hidden' });
  await tap('Add tracks');
  await tap('Tempo');
  await tap('Show tempo track');
  assert.equal(await path.getAttribute('d'), trajectory);
  assert.deepEqual(errors, []);
});

test('audible MIDI and clip attacks land together through a ramp and two steps, including in an offline agent preview', async (t) => {
  const { call, ok } = await workspace(t);
  const rate = 48000;
  const audio = wav(4.5, 0, rate);
  const beats = Array.from({ length: 8 }, (_, i) => i + 1);
  // A 14 ms transient per beat, recorded at 120 BPM. Keep the leading
  // silence to check where the first beat lands too.
  for (const beat of beats) {
    for (let i = 0; i < rate * 0.014; i++) {
      const sample = Math.round(29000 * Math.sin((2 * Math.PI * 1000 * i) / rate) * Math.exp(-i / 180));
      const offset = 44 + 4 * ((beat * rate) / 2 + i);
      audio.writeInt16LE(sample, offset);
      audio.writeInt16LE(sample, offset + 2);
    }
  }
  await call('open', { files: [{ name: 'Pulse.wav', base64: audio.toString('base64') }] });
  const points = [
    { time: 0, bpm: 60, shape: 'ramp' },
    { time: 2, bpm: 180, shape: 'step' },
    { time: 3, bpm: 90, shape: 'step' },
  ];
  // Integrate the reference curve by hand, independently of the DAW.
  const expected = beats.map((beat) =>
    beat <= 4 ? Math.sqrt(1 + 2 * beat) - 1 : beat <= 7 ? 2 + (beat - 4) / 3 : 3 + (beat - 7) / 1.5,
  );
  async function attacks(previewId, track, times) {
    const result = await call('console_render', { kind: 'audio', track, previewId, range: { start: 0, end: 4.2 } });
    const data = Buffer.from(result.base64, 'base64');
    const hz = data.readUInt32LE(24),
      stride = data.readUInt16LE(32),
      offset = data.indexOf('data') + 8;
    const abs = (i) => Math.abs(data.readInt16LE(offset + i * stride)) / 32768;
    return times.map((t) => {
      const lo = Math.round((t - 0.08) * hz),
        hi = Math.round((t + 0.08) * hz);
      let peak = 0;
      for (let i = lo; i < hi; i++) peak = Math.max(peak, abs(i));
      assert.ok(peak > 0.05, 'Missing attack at ' + t);
      let onset = lo;
      while (onset < hi && abs(onset) < 0.25 * peak) onset++;
      return onset / hz - t;
    });
  }
  for (const mode of ['off', 'tape', 'rhythm', 'music']) {
    const { previewId } = await call('console_edit', {
      operations: [
        { op: 'add', kind: 'instrument', alias: 'keys' },
        {
          op: 'notes',
          track: '@keys',
          mode: 'append',
          notes: beats.map((beat) => ({ start: beat / 2, duration: 0.07, pitch: 69, velocity: 113 })),
        },
        ...(mode === 'off' ? [] : [{ op: 'audioTempo', track: '#1', mode, sourceBpm: 120 }]),
        { op: 'tempo', points },
      ],
    });
    const actual = await attacks(previewId, '#1', mode === 'off' ? beats.map((b) => b / 2) : expected);
    for (const delta of actual)
      assert.ok(Math.abs(delta) < (mode === 'music' ? 0.004 : 0.0005), mode + ' offset ' + delta);
    if (mode === 'tape') {
      // The synth has an attack envelope. Its delay should stay constant.
      const keys = await attacks(previewId, '@keys', expected);
      assert.ok(Math.abs(keys[0]) < 0.005);
      for (const delta of keys) assert.ok(Math.abs(delta - keys[0]) < 0.0001);
    }
  }
  ok();
});
