import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { executable, isolation, staticFiles } from './agent-host.mjs';

// Deterministic stereo, separate fundamentals and a quiet room-tone lead in.
export function wav(seconds = 2, level = 1, rate = 48000) {
  const n = Math.floor(rate * seconds);
  const audio = Buffer.alloc(n * 4 + 44);
  audio.write('RIFF');
  audio.writeUInt32LE(n * 4 + 36, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(2, 22);
  audio.writeUInt32LE(rate, 24);
  audio.writeUInt32LE(rate * 4, 28);
  audio.writeUInt16LE(4, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(n * 4, 40);
  let seed = 481;
  for (let i = 0; i < n; i++) {
    const t = i / rate,
      angle = 2 * Math.PI * t;
    const amp = t < 0.43 ? 0 : 0.6 + 0.32 * Math.sin(angle * 2) ** 2;
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const noise = (seed / 2 ** 32 - 0.5) * 230;
    const v = level * (noise + amp * (9200 * Math.sin(angle * 440) + 400 * Math.sin(angle * 7200)));
    audio.writeInt16LE(Math.round(v), 44 + 4 * i);
    audio.writeInt16LE(Math.round(0.45 * v + amp * level * 3300 * Math.sin(angle * 880)), 46 + 4 * i);
  }
  return audio;
}

export async function distribution(t, launch = true) {
  const serve = await staticFiles();
  const requests = [];
  let rollout;
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    requests.push(req.method + ' ' + path);
    const file = await serve(rollout ? path.replace(rollout.to, rollout.from) : path);
    if (
      rollout &&
      file &&
      /application\/json|text\/html/.test(file.contentType) &&
      (path === '/agent/' || path.startsWith('/assets/xpectrum-workspace-'))
    ) {
      file.body = Buffer.from(file.body.toString().replaceAll(rollout.from, rollout.to));
    }
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    // Mirror the CDN's single-range audio responses for real browser seeks.
    const range = path.endsWith('.mp3') && /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range) {
      const size = file.body.length;
      const start = Number(range[1]);
      const end = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1);
      if (start > end) return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      return res
        .writeHead(206, {
          'Content-Type': file.contentType,
          'Content-Length': end - start + 1,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${size}`,
          ...isolation,
        })
        .end(file.body.subarray(start, end + 1));
    }
    const immutable = path.startsWith('/xpectrum-offline-');
    res.writeHead(200, {
      'Content-Type': file.contentType,
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-store',
      ...isolation,
    });
    res.end(file.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser =
    launch &&
    (await chromium.launch({
      executablePath: executable(),
      args: ['--enable-blink-features=WebMCP,WebMCPTesting'],
    }));
  if (browser) t.after(() => browser.close());
  const deploy = (from, to) => {
    rollout = { from, to };
  };
  return { browser, requests, deploy, url: 'http://127.0.0.1:' + server.address().port };
}

export async function workspace(t) {
  const { browser, requests, url } = await distribution(t);
  const page = await browser.newPage({ viewport: { width: 1160, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + '/agent/');
  assert.equal((await page.evaluate(() => xpectrum.ready)).offline, true);
  await page.context().setOffline(true);
  requests.length = 0;
  const call = (name, params = {}) => page.evaluate(([name, args]) => xpectrum.call(name, args), [name, params]);
  const fail = async (name, args, code = 'INVALID_ARGUMENT') => {
    const error = await page.evaluate(
      async ([name, args]) => {
        try {
          await xpectrum.call(name, args);
          return null;
        } catch (e) {
          return { code: e.code, message: e.message };
        }
      },
      [name, args],
    );
    assert.equal(error?.code, code, JSON.stringify(error));
  };
  const file = async () => call('open', { files: [{ name: 'test.wav', base64: wav().toString('base64') }] });
  const ok = () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
  };
  return { page, call, fail, file, ok };
}
