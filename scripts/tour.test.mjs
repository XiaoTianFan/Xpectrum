// Run against the production build. The studio and the standalone tour use
// different entry points and must not pull in each other's bundles at startup.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { executable } from './agent-host.mjs';

test('the interactive tour keeps all six chapters independent of the editor', async (t) => {
  const server = await preview({ logLevel: 'error', preview: { port: 0, host: '127.0.0.1' } });
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const url = origin + '/launch/';
  const browser = await chromium.launch({ executablePath: executable() });
  t.after(() => browser.close());
  const errors = [];
  const urls = [];
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, hasTouch: true });
  page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => urls.push(new URL(request.url()).pathname));
  page.on('response', (response) => {
    if (!response.ok() && response.status() >= 400) errors.push(response.status() + ' ' + response.url());
  });
  const chapter = (name) =>
    page.waitForFunction((id) => {
      const section = document.getElementById(id);
      return !section.inert && getComputedStyle(section.querySelector('.copy')).opacity === '1';
    }, name);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const slider = (name) => page.getByRole('slider', { name, exact: true });

  await page.addInitScript(() => {
    window.routes = [];
    let type = 'auto';
    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      value: {
        get type() {
          return type;
        },
        set type(next) {
          window.routes.push(next);
          type = next;
        },
      },
    });
  });
  await page.goto(url);
  await page.waitForSelector('html.moving');
  assert.equal(await page.locator('.mast .studio').getAttribute('href'), '/');
  assert.equal(await page.locator('video').getAttribute('src'), null);
  assert.deepEqual(
    urls.filter((path) => /^\/assets\/|\/sound\/|\.mp4$/.test(path)),
    [],
  );

  await page.getByRole('link', { name: 'Editor', exact: true }).click();
  await chapter('editor');
  assert.deepEqual(await page.evaluate(() => window.routes), []);
  await button('Play the chime').click();
  await button('De-hum').click();
  await page.waitForFunction(() => document.querySelector('#editor .scrub').valueAsNumber > 0);
  assert.equal(await button('De-hum').getAttribute('aria-pressed'), 'true');
  await button('Waveform').click();
  assert.equal(await slider('Spectrogram and waveform blend').inputValue(), '100');

  const ruler = slider('Scrub product tour');
  await ruler.press('ArrowRight');
  await chapter('console');
  assert.deepEqual(await page.evaluate(() => window.routes), ['playback', 'auto']);
  assert.equal(await page.locator('#editor .transport button').getAttribute('aria-label'), 'Play the chime');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => Math.abs(scrollY - 2 * innerHeight) < 2);
  await button('Solo Drums').tap();
  assert.equal(await page.locator('.track.muted').count(), 3);
  await slider('Drums gain').press('ArrowLeft');
  assert.equal(await slider('Drums gain').inputValue(), '-0.5');
  await button('Reset mix').tap();
  assert.equal(await slider('Drums gain').inputValue(), '0');
  assert.equal(await page.locator('.track.muted').count(), 0);

  await button('Tour menu').tap();
  await page.getByRole('link', { name: 'Meters', exact: true }).tap();
  await chapter('meters');
  await button('VU').tap();
  assert.equal(await button('VU').getAttribute('aria-pressed'), 'true');
  await ruler.press('ArrowRight');
  await chapter('agents');
  await page.locator('#target').selectOption('-20');
  assert.equal(await page.locator('.take output').innerText(), '−20.0 LUFS');
  assert.equal(await page.locator('.request a').getAttribute('href'), '/#connect-agent');
  const comparison = slider('Seek in both loudness examples');
  await comparison.press('End');
  assert.equal(await comparison.inputValue(), '10.1');
  await page.locator('.review .switch button').first().tap();
  assert.equal(await comparison.inputValue(), '10.1');
  const { width, height } = await ruler.boundingBox();
  await page.locator('.ruler').tap({ position: { x: width * 0.46, y: height / 2 } });
  await chapter('console');
  assert.equal(await ruler.inputValue(), '200');

  await ruler.press('End');
  await chapter('film');
  assert.equal(
    urls.some((path) => path.endsWith('.mp4')),
    false,
  );
  const master = await page.locator('a[download]').getAttribute('href');
  assert.equal(master, '/download/Xpectrum.mp4');
  const response = await fetch(origin + master, { headers: { Range: 'bytes=0-31' } });
  assert.equal(response.status, 206);
  assert.match(response.headers.get('content-disposition'), /attachment/i);
  assert.equal((await response.arrayBuffer()).byteLength, 32);
  // Codec support depends on the Chromium distribution. Even on builds
  // without H.264 the film should be requested only after explicit opt-in.
  await Promise.all([
    page.waitForRequest((r) => r.url().endsWith('/launch/stream-720.mp4')),
    page.locator('.cover').tap(),
  ]);
  await page.goto(url + '?static#agents');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await page.waitForSelector('.solo');
  assert.equal(await page.locator('.chapter[inert]').count(), 0);
  assert.equal(await page.locator('#thread').isVisible(), false);
  assert.deepEqual(errors, []);
});
