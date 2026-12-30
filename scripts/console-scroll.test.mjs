import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';
import { distribution } from './agent-fixtures.mjs';

async function fixture() {
  const mod = (path) => tsImport('../src/lib/' + path + '.ts', import.meta.url);
  const { newProject, newTrack, newClip } = await mod('console/model');
  const { archive } = await mod('console/project');
  const { PcmAudio } = await mod('dsp/pcm');
  const p = newProject();
  const cuts = newTrack('audio', 1, 'Cuts'),
    long = newTrack('audio', 2, 'Long'),
    instrument = newTrack('instrument', 1, 'Notes');
  p.tracks[0].mix.curves.gain = Array.from({ length: 90 }, (_, i) => ({ time: i * 4, value: -16 + (i % 3) * 5 }));
  p.tracks.unshift(cuts, long, instrument, newTrack('audio', 3, 'Pan surface'));
  p.clips = Array.from({ length: 90 }, (_, i) => ({ ...newClip(cuts.id, 0, i * 4), length: 2 }));
  p.clips.push(newClip(long.id, 0, 0));
  instrument.instrument.notes = Array.from({ length: 90 }, (_, i) => ({
    id: crypto.randomUUID(),
    start: i * 4,
    duration: 1.25,
    pitch: 55 + (i % 5),
    velocity: 110,
  }));
  const pcm = new Float32Array(8000 * 360);
  for (let i = 0; i < pcm.length; i++) if (i % 32000 < 8000) pcm[i] = i % 2 ? 0.8 : -0.8;
  const buffer = PcmAudio.fromChannels([pcm], 8000);
  const archiveFile = await archive(
    p,
    new Map([[0, { id: 0, buffer, version: crypto.randomUUID(), name: 'Pulse.wav' }]]),
    'Motion',
    new AbortController().signal,
    () => {},
  );
  return {
    name: 'Motion.xpectrum',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await archiveFile.arrayBuffer()),
  };
}

test('fast touch pans keep waveform tiles, MIDI and automation on their world coordinates', async (t) => {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 1030, height: 1030 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + '/studio/');
  await page.getByLabel('Open Xpectrum session').setInputFiles(await fixture());
  const zoom = page.getByRole('button', { name: 'Zoom in', exact: true }).first();
  await zoom.tap();
  await zoom.tap();
  await page.waitForFunction(
    () =>
      document.querySelector('.clip-overview')?.width > 300 &&
      document.querySelector('.midi-clip canvas')?.width > 0 &&
      document.querySelectorAll('.automation-plot [data-point]').length > 1,
  );
  // Pan away from the playhead while the real AudioWorklet is mixing.
  // Disable automatic page turns here so returning to the cursor cannot
  // mask a missed frame. The production default stays on.
  await page.getByRole('button', { name: 'Follow playhead', exact: true }).tap();
  await page.getByRole('button', { name: 'Play', exact: true }).tap();
  await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await page.evaluate(() => xpectrum.ready);
  const playback = () => page.evaluate(async () => (await xpectrum.call('console_state', {})).transport);
  const started = await playback();
  assert.equal(started.phase, 'playing');
  // A touch pan changes the scroller between two paints. Sample immediately
  // after layout, not only after the final deferred waveform jobs complete.
  const cdp = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    const list = document.querySelector('.arrange-scroll');
    const [top, long, notes, pan, automation] = list.querySelectorAll('.arrange-lane');

    const coordinates = new WeakMap();
    const frame = () => new Promise((res) => requestAnimationFrame(res));
    const r = list.getBoundingClientRect();
    const base = top.getBoundingClientRect();
    const scale = long.querySelector('.audio-clip').getBoundingClientRect().width / 360;
    const report = {
      filled: 0,
      empty: 0,
      missing: 0,
      stray: 0,
      signalFrames: 0,
      wave: 0,
      midiFrames: 0,
      worst: 0,
      drift: 0,
      covered: 0,
      frames: 0,
      left: 0,
      tiles: 0,
    };
    const check = () => {
      const origin = top.getBoundingClientRect().left;
      for (const canvas of list.querySelectorAll('.clip-overview,.audio-clip:not(.midi-clip) canvas')) {
        if (!canvas.width) continue;
        const x = canvas.getBoundingClientRect().left - origin;
        if (coordinates.has(canvas)) report.wave = Math.max(report.wave, Math.abs(x - coordinates.get(canvas)));
        else {
          coordinates.set(canvas, x);
          report.tiles++;
        }
      }
      const x = list.scrollLeft + (r.right - base.left) * 0.5;
      if (
        [...top.querySelectorAll('.clip-overview')].some((c) => {
          const a = c.getBoundingClientRect();
          return c.width && a.left <= origin + x && a.right >= origin + x;
        })
      )
        report.covered++;
      // The long recording is a one-second pulse followed by three
      // seconds of silence. Inspect actual waveform pixels well inside
      // both regions so antialiasing at transitions doesn't count.
      const prior = report.filled;
      for (const c of long.querySelectorAll('.audio-clip canvas')) {
        if (!c.width || !c.height) continue;
        const bounds = c.getBoundingClientRect();
        const row = c.getContext('2d').getImageData(0, Math.floor(c.height * 0.36), c.width, 1).data;
        for (let i = 0; i < c.width; i++) {
          const screen = bounds.left + ((i + 0.5) * bounds.width) / c.width;
          if (screen < base.left + 5 || screen > r.right - 5) continue;
          const phase = ((screen - origin) / scale) % 4;
          const ink = row[i * 4 + 3] > 100;
          if (phase > 0.32 && phase < 0.68) {
            if (ink) report.filled++;
            else report.missing++;
          } else if (phase > 1.32 && phase < 3.68) {
            if (ink) report.stray++;
            else report.empty++;
          }
        }
      }
      if (report.filled > prior) report.signalFrames++;
      const midi = notes.querySelector('.midi-clip canvas');
      const box = midi.getBoundingClientRect();
      const data = midi.getContext('2d').getImageData(0, 0, midi.width, midi.height).data;
      let drawn = false;
      for (let i = 1; i < data.length / 4; i += 1) {
        if (data[4 * i + 3] < 110) continue;
        const t = (box.left - origin + ((i % midi.width) * box.width) / midi.width) / scale;
        drawn = true;
        const delta = t - Math.round(t / 4) * 4;
        report.worst = Math.max(report.worst, Math.abs(delta));
      }
      if (drawn) report.midiFrames++;
      for (const dot of automation.querySelectorAll('[data-point]')) {
        const b = dot.getBoundingClientRect();
        const dx = b.left + b.width / 2 - origin - 4 * Number(dot.dataset.point) * scale;
        report.drift = Math.max(report.drift, Math.abs(dx));
      }
      report.frames++;
    };
    window.checkScroll = async () => {
      await frame();
      check();
    };
    window.reverseScroll = async () => {
      report.left = list.scrollLeft;
      for (let k = 0; k < 15; k++) {
        list.scrollLeft = Math.max(0, list.scrollLeft - 97);
        await frame();
        check();
      }
      return report;
    };
    window.findGap = () => {
      const box = pan.getBoundingClientRect();
      const y = box.top + box.height / 2;
      for (let x = r.right - 25; x > r.right - 150; x -= 2)
        if (document.elementFromPoint(x, y) === pan) return { x, y };
      throw new Error('No unoccupied space to pan');
    };
  });
  let point;
  const touch = (type, dx = 0) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: point.x - dx, y: point.y }],
    });
  for (let n = 0; n < 2; n++) {
    point = await page.evaluate(() => window.findGap());
    await touch('touchStart');
    for (let step = 1; step <= 10; step++) {
      await touch('touchMove', step * 59);
      await page.evaluate(() => window.checkScroll());
    }
    await touch('touchEnd');
  }
  const result = await page.evaluate(() => window.reverseScroll());
  const ended = await playback();
  t.diagnostic(JSON.stringify({ ...result, elapsed: ended.seconds - started.seconds }));
  assert.equal(ended.phase, 'playing');
  assert.ok(ended.seconds > started.seconds + 0.1);
  await page.getByRole('button', { name: 'Pause', exact: true }).tap();
  assert.ok(result.left > 700, JSON.stringify(result));
  assert.ok(
    result.wave < 0.1 && result.midiFrames === result.frames && result.drift < 0.1 && result.worst < 1.55,
    JSON.stringify(result),
  );
  assert.equal(result.signalFrames, result.frames);
  assert.ok(
    result.empty > 1000 && result.filled > 1000 && result.missing === 0 && result.stray === 0,
    JSON.stringify(result),
  );
  assert.ok(result.covered >= result.frames - 1 && result.tiles <= 12, JSON.stringify(result));
  assert.deepEqual(errors, []);
});
