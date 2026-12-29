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
  const url = origin + '/';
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
  assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), 'https://xpectrum.xiaotianfanx.com/');
  assert.equal(await page.locator('link[rel=alternate]').getAttribute('href'), '/.well-known/xpectrum.json');
  assert.equal(await page.locator('a[href="/studio/"]').count(), 3);
  assert.equal(await page.evaluate(() => typeof window.xpectrum), 'undefined');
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
  assert.equal(await page.locator('.request a').getAttribute('href'), '/studio/#connect-agent');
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
    urls.some((path) => /film-v1|hls\.light|\.mp4$/.test(path)),
    false,
  );
  assert.equal(await page.locator('#film select, #film a[download], #film a[href^="https:"]').count(), 0);
  // Keep the previously shared direct link working.
  const response = await fetch(origin + '/download/Xpectrum.mp4', { headers: { Range: 'bytes=0-31' } });
  assert.equal(response.status, 206);
  assert.match(response.headers.get('content-disposition'), /attachment/i);
  assert.equal((await response.arrayBuffer()).byteLength, 32);
  const supported = await page.evaluate(() =>
    window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.4d401e, mp4a.40.2"'),
  );
  await Promise.all([
    page.waitForRequest((r) => /film-v1\/film\.(m3u8|mp4)$/.test(r.url())),
    page.locator('.cover').tap(),
  ]);
  if (supported) {
    await page.waitForFunction(() => document.querySelector('video').currentTime > 0.25);
    assert.equal(urls.find((path) => path.endsWith('.m4s')), '/launch/film-v1/360/00.m4s');
    await page.locator('video').evaluate((v) => { v.currentTime = 39; });
    await page.waitForFunction(() => document.querySelector('video').currentTime > 39.4);
  }
  await page.goto(url + '?static#agents');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await page.waitForSelector('.solo');
  assert.equal(await page.locator('.chapter[inert]').count(), 0);
  assert.equal(await page.locator('#thread').isVisible(), false);
  assert.deepEqual(errors, []);
});

test('a failed native stream falls back to a seekable inline MP4 without another tap', async (t) => {
  const server = await preview({ logLevel: 'error', preview: { port: 0, host: '127.0.0.1' } });
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const browser = await chromium.launch({ executablePath: executable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const supported = await page.evaluate(() =>
    document.createElement('video').canPlayType('video/mp4; codecs="avc1.4d401f, mp4a.40.2"'),
  );
  if (!supported) return t.skip('H.264 and AAC unavailable in this browser build');
  await page.addInitScript(() => {
    // Simulate a browser that advertises native HLS but cannot open the playlist.
    Object.defineProperty(window, 'MediaSource', { value: undefined });
    const canPlay = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
      return type.includes('mpegurl') ? 'probably' : canPlay.call(this, type);
    };
  });
  await page.route('**/film.m3u8', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto(origin + '/');
  await page.waitForSelector('html.moving');
  await Promise.all([
    page.waitForRequest('**/film.m3u8'),
    page.locator('.watch').tap(),
  ]);
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0.25);
  const video = page.locator('video');
  assert.ok(await video.evaluate((v) => v.playsInline && v.currentSrc.endsWith('/film.mp4')));
  await video.evaluate((v) => { v.currentTime = 41; });
  await page.waitForFunction(() => document.querySelector('video').currentTime > 41.5);
});

test('old bookmarks, discovery and pairing navigate to the right entry points', async (t) => {
  const server = await preview({ logLevel: 'error', preview: { port: 0, host: '127.0.0.1' } });
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const manifest = await (await fetch(origin + '/.well-known/xpectrum.json')).json();
  assert.equal(manifest.entry, '/agent/');
  assert.equal(manifest.studio, '/studio/');
  assert.equal(manifest.connect, '/studio/#connect-agent');
  const agent = await (await fetch(origin + manifest.entry)).text();
  const studio = await (await fetch(origin + manifest.studio)).text();
  const build = studio.match(/name="xpectrum-build" content="(\w+)"/)[1];
  assert.ok(agent.includes('name="xpectrum-offline" content="' + build + '"'));
  assert.ok(!studio.includes('xpectrum-offline'));
  const workspace = await (await fetch(origin + '/assets/xpectrum-workspace-' + build + '.json')).json();
  assert.ok(!workspace.assets.some((asset) => asset.startsWith('/launch/')));
  assert.equal(workspace.html, agent);
  const browser = await chromium.launch({ executablePath: executable() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://fonts.**', (route) => route.abort());
  for (const path of ['/launch', '/launch/', '/launch/index.html']) {
    await page.goto(origin + path + '?ref=test#film');
    assert.equal(page.url(), origin + '/?ref=test#film');
  }
  await page.goto(origin + '/?ref=pair#connect-agent', { waitUntil: 'commit' });
  await page.waitForSelector('dialog[open] #agent-title');
  assert.equal(page.url(), origin + '/studio/?ref=pair#connect-agent');
  assert.equal(await page.evaluate(() => window.xpectrum.status.build), build);
  assert.ok(await page.evaluate(() => crossOriginIsolated));
  await page.keyboard.press('Escape');
  await page.waitForURL(origin + '/studio/?ref=pair');
  await page.getByRole('button', { name: 'About Xpectrum' }).click();
  assert.equal(await page.getByRole('link', { name: 'Take the interactive tour' }).getAttribute('href'), '/');
});
