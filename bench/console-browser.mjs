// Browser timing probe. A second same-context worklet detects real, nonzero
// mix samples, before the device queue. Include dispatch back to the page
// in the reported latency. Compare only runs on the same computer/browser.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { archive } from '../src/lib/console/project.ts';
import { newTrack, newClip, newProject } from '../src/lib/console/model.ts';
import { addPin, movePin, newWarp } from '../src/lib/console/timing.ts';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';

const { distribution } = await import(
  pathToFileURL(resolve(process.env.XPECTRUM_BASE || '.', 'scripts/agent-fixtures.mjs'))
);
const rate = 44100;
const stretch = process.argv.includes('--stretch');
const editing = process.argv.includes('--automation');
const seconds = Number(process.env.SECONDS_PER_TRACK || (editing ? 20 : stretch ? 30 : 240));
const settle = Number(process.env.SETTLE_MS || (stretch ? 1500 : 400));
assert.ok(Number.isInteger(settle) && settle >= 0 && settle <= 60000);
const runs = Number(process.env.TRIALS || 3);
assert.ok(seconds >= 5 && seconds <= 900 && Number.isInteger(seconds));
assert.ok(runs >= 1 && runs <= 30 && Number.isInteger(runs));

async function session(file) {
  const p = newProject(),
    library = new Map();
  if (!editing) p.range = { start: seconds - 4, end: seconds - 3.25 };
  for (let i = 0; i < 4; i++) {
    const track = newTrack('audio', i + 1, 'Probe ' + (i + 1), undefined, i);
    track.mix.gain = -15;
    if (editing && i === 3)
      track.mix.curves.gain = Array.from({ length: 50000 }, (_, j) => ({
        time: (j * seconds) / 50000,
        value: -19 + Math.round(7000 * Math.sin(j * 0.002) + 5000 * Math.sin(j * 0.052)) * 0.001,
      }));
    p.tracks.unshift(track);
    const clip = newClip(track.id, i, 0);
    if (stretch) clip.warp = movePin(addPin(newWarp(0, seconds), 0.41).edit, 1, seconds * (0.47 - 0.006 * i));
    p.clips.push(clip);
    const samples = new Float32Array(rate * seconds);
    for (let j = 0; j < rate; j++) samples[j] = Math.cos((2 * Math.PI * j * (169 + 37 * i)) / rate) * 0.3;
    for (let j = 1; j < seconds; j++) samples.copyWithin(j * rate, 0, rate);
    const buffer = PcmAudio.fromChannels([samples], rate);
    library.set(i, { id: i, buffer, name: track.name, color: track.color, version: 'v1' });
  }
  const blob = await archive(p, library, 'Browser timing', new AbortController().signal, () => {});
  await writeFile(file, blob.stream());
}

// Sample the visible value readout once per committed update. Use an
// in-page pointer stream after a real pointer down, so protocol latency
// between Playwright and Chromium doesn't limit the input frequency.
// This reports DOM updates, not display scanout or hardware latency.
async function editTrial(page, button, file) {
  await page.getByLabel('Open Xpectrum session').setInputFiles(file);
  await button('Automation · Probe 4').click();
  await page.getByLabel('Automation parameter · Probe 4').selectOption('gain');
  await page.waitForTimeout(settle);
  await button('Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="Console position"]')?.value) > 0.3);
  const box = await page.locator('.automation-plot button[data-point]').nth(48).boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.locator('.automation-plot output:not([hidden])').waitFor();
  const readings = await page.evaluate(
    async ({ x, y }) => {
      const times = [];
      const node = document.querySelector('.automation-plot output:not([hidden])');
      const target = document.querySelector('.arrange-scroll');
      const observer = new MutationObserver(() => times.push(performance.now()));
      observer.observe(node, { childList: true, characterData: true, subtree: true });
      for (let i = 1; i <= 110; i++) {
        await new Promise(requestAnimationFrame);
        target.dispatchEvent(
          new PointerEvent('pointermove', {
            view: window,
            bubbles: true,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
            buttons: 1,
            clientX: x,
            clientY: y + Math.sin(i * 0.55) * 12,
          }),
        );
      }
      await new Promise(requestAnimationFrame);
      observer.disconnect();
      return times.slice(10).map((v, i) => v - times[i + 9]);
    },
    { x, y },
  );
  await page.mouse.up();
  await button('Stop').click();
  readings.sort((a, b) => a - b);
  assert.ok(readings.length > 40);
  return {
    updates: readings.length,
    p50: readings[Math.floor(readings.length * 0.5)],
    p95: readings[Math.floor(readings.length * 0.95)],
  };
}

async function trial(browser, url, file) {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  const button = (name) => page.getByRole('button', { name, exact: true });
  page.setDefaultTimeout(90000);
  try {
    await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
    await button('Open').click();
    await button('Audio I/O').click();
    await page.getByLabel('Sample rate').selectOption('48000');
    await button('Apply settings').click();
    if (editing) return await editTrial(page, button, file);
    await page.evaluate(() => {
      const state = (window.metrics = { start: 0, sounds: [], faders: [] });
      // Measure at the DOM boundary. Driver polling and transferring
      // a large test fixture into the browser are outside the app.
      function visible(selector, count, key) {
        const start = performance.now();
        const watch = new MutationObserver(() => {
          if (document.querySelectorAll(selector).length >= count) {
            state[key] = performance.now() - start;
            watch.disconnect();
          }
        });
        watch.observe(document.body, { subtree: true, childList: true });
      }
      document
        .querySelector('input[aria-label="Open Xpectrum session"]')
        .addEventListener('change', () => visible('.channel-strip', 5, 'restore'), true);
      addEventListener(
        'click',
        (e) => {
          const b = e.target.closest?.('button');
          if (!b) return;
          const label = (b.ariaLabel || b.innerText).trim();
          if (label === 'Play') state.start = performance.now();
          if (label === 'Render and export') visible('.mix-dialog a[download]', 1, 'render');
        },
        true,
      );
      const module = URL.createObjectURL(
        new Blob(
          [
            `
       class Probe extends AudioWorkletProcessor {
         constructor(){super();this.armed=false;this.port.onmessage=()=>{this.armed=true}}
         process(inputs){
           if(this.armed && inputs[0]?.[0]?.some(x=>Math.abs(x)>1e-6)){
             this.armed=false;
             this.port.postMessage(sampleRate);
           }
           return true;
         }
       }
       registerProcessor('first-sample',Probe);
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
          const probe = new Native(this.context, 'first-sample');
          this.connect(probe);
          probe.connect(this.context.destination);
          probe.port.onmessage = ({ data }) => {
            if (data === 48000) state.sounds.push(performance.now() - state.start);
          };
          const send = this.port.postMessage.bind(this.port);
          this.port.postMessage = (m, ...extra) => {
            if (m.type === 'play') probe.port.postMessage(true);
            if (m.type === 'mix' && state.input != null) {
              state.faders.push(performance.now() - state.input);
              state.input = null;
            }
            return send(m, ...extra);
          };
        }
      };
    });
    await page.getByLabel('Open Xpectrum session').setInputFiles(file);
    await page.locator('.channel-strip').nth(4).waitFor();
    await page.waitForTimeout(settle);
    for (let i = 0; i < 3; i++) {
      await button('Play').click();
      await page.waitForFunction((n) => metrics.sounds.length > n, i);
      if (i === 2) {
        await page.evaluate(async () => {
          const slider = document.querySelector('.volume-fader input');
          const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          const value = Number(slider.value);
          for (let step = 15; step >= 0; step--) {
            await new Promise((resolve) => setTimeout(resolve, 35));
            set.call(slider, value - step * 0.5);
            metrics.input = performance.now();
            slider.dispatchEvent(new Event('input', { bubbles: true }));
          }
        });
        await page.waitForTimeout(100);
      }
      await button('Stop').click();
      // A short stop with the playhead rewound, distinct from Pause/Resume.
      await page.waitForTimeout(150);
    }
    await button('Mixdown').click();
    await page.getByLabel('Render rate').selectOption('48000');
    await page
      .getByRole('dialog', { name: 'Mixdown' })
      .getByRole('combobox', { name: 'Range', exact: true })
      .selectOption('range');
    await button('Render and export').click();
    await page.locator('.mix-dialog a[download]').waitFor();
    const { sounds, faders, render, restore } = await page.evaluate(() => metrics);
    assert.equal(sounds.length, 3);
    assert.ok(restore > 0 && render > 0 && faders.length >= 10);
    return { restore, cold: sounds[0], repeats: sounds.slice(1), render, faders };
  } finally {
    await page.close();
  }
}

test(
  editing ? 'measure Console automation during playback' : 'measure browser Console playback and range render',
  async (t) => {
    const tmp = await mkdtemp(join(tmpdir(), 'xpectrum-launch-'));
    t.after(() => rm(tmp, { force: true, recursive: true }));
    const file = join(tmp, 'probe.xpectrum');
    await session(file);
    const { browser, url } = await distribution(t);
    const rows = [];
    console.log(
      browser.version(),
      '4 × ' +
        seconds +
        ' s mono at 44.1 kHz → 48 kHz' +
        (editing ? ' with 50,000 gain points' : stretch ? ' with stretch pins' : '') +
        '. Play after ' +
        settle +
        ' ms. Times in ms',
    );
    for (let i = 0; i < runs; i++) {
      const data = await trial(browser, url, file);
      console.log(JSON.stringify(data));
      rows.push(data);
    }
    function median(key) {
      const sorted = rows.flatMap((r) => r[key]).sort((a, b) => a - b);
      const n = (sorted.length - 1) / 2;
      return Number(((sorted[Math.floor(n)] + sorted[Math.ceil(n)]) * 0.5).toFixed(2));
    }
    if (editing) {
      console.log(
        'Readout intervals (ms)',
        JSON.stringify({ updates: median('updates'), p50: median('p50'), p95: median('p95') }),
      );
      return;
    }
    console.log(
      'Medians (ms)',
      JSON.stringify({
        restore: median('restore'),
        firstSound: median('cold'),
        repeat: median('repeats'),
        rangeToDownloadReady: median('render'),
        faderToSend: median('faders'),
      }),
    );
  },
);
