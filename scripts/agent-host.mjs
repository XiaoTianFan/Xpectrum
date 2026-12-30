import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const origin = 'https://xpectrum.invalid';
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.pdf': 'application/pdf',
  '.html': 'text/html',
  '.txt': 'text/plain',
  '.json': 'application/json',
};
export const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export function executable() {
  const installed = [
    chromium.executablePath(),
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ].find((p) => existsSync(p));
  const binary = process.env.XPECTRUM_CHROMIUM || installed;
  if (!binary) throw Error('Set XPECTRUM_CHROMIUM to your installed Chromium or Chrome executable.');
  return binary;
}

// The path allowlist is fixed before a client connects. Neither tool
// arguments nor URI paths can be interpreted as a filesystem location.
export async function staticFiles() {
  if (!existsSync(root + 'agent/index.html'))
    throw Error('Build the editor with npm run build before starting the local host.');
  const files = new Map();
  const assets = await readdir(root + 'assets/', { withFileTypes: true });
  for (const entry of assets) if (entry.isFile()) files.set('/assets/' + entry.name, root + 'assets/' + entry.name);
  for (const name of await readdir(root))
    if (/^xpectrum-offline-[a-f0-9]{16}\.js$/.test(name)) files.set('/' + name, root + name);
  for (const name of [
    'index.html',
    'studio/index.html',
    'demo/index.html',
    'demo/listen.js',
    'demo/listen.css',
    'demo/album.js',
    'demo/Sleeve.jpg',
    'launch/type/Epilogue.woff2',
    'launch/type/Manrope.woff2',
    'demo/The-Weather-Inside-Glass.xpectrum',
    'demo/The-Weather-Inside-Glass.mp3',
    'demo/Listening-score.pdf',
    'demo/Meniscus.png',
    'demo/Crossings.mp4',
    'demo/Weather.txt',
    'agent/index.html',
    'agent/xpectrum.mjs',
    'agent/connect.txt',
    'agent/automation.json',
    'agent/console.txt',
    'agent/xpectrum.mjs.sha256',
    'xpectrum-audio-worklet.js',
    'xpectrum.svg',
    'llms.txt',
    '.well-known/xpectrum.json',
    'openapi.json',
  ]) {
    files.set('/' + name, root + name);
  }
  files.set('/', root + 'index.html');
  for (const entry of ['agent', 'studio', 'demo']) {
    files.set('/' + entry, root + entry + '/index.html');
    files.set('/' + entry + '/', root + entry + '/index.html');
  }
  return async (pathname) => {
    const path = files.get(pathname);
    if (!path) return null;
    return { body: await readFile(path), contentType: types[extname(path)] || 'application/octet-stream' };
  };
}

export async function openHost(files = [], notify) {
  const serve = await staticFiles();
  const browser = await chromium.launch({ headless: true, executablePath: executable() });
  try {
    // Intercept at context level so dedicated worker imports, wasm,
    // codecs and local models use the same isolated distribution.
    const context = await browser.newContext({ serviceWorkers: 'block', offline: true });
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() !== 'GET' || url.origin !== origin) return route.abort();
      const data = await serve(url.pathname);
      if (!data) return route.abort();
      if (url.pathname === '/agent/') {
        // This isolated host is already offline. No service worker is installed.
        data.body = Buffer.from(data.body.toString().replace(/<meta name="xpectrum-(build|offline)"[^>]*>/g, ''));
      }
      return route.fulfill({ ...data, headers: isolation });
    });
    const page = await context.newPage();
    if (notify)
      await page.exposeFunction('reportXpectrumProgress', (message) => {
        if (message?.jsonrpc === '2.0' && message.method === 'notifications/progress') return notify(message);
      });
    await page.goto(origin + '/agent/');
    await page.waitForFunction(() => window.xpectrum !== undefined);
    await page.evaluate(() => window.xpectrum.ready);
    if (files.length) {
      await page.evaluate(() => {
        const input = document.createElement('input');
        input.type = 'file';
        input.hidden = true;
        input.multiple = true;
        input.id = 'host-files';
        document.body.append(input);
      });
      await page.locator('#host-files').setInputFiles(files);
      await page.evaluate(async () => {
        const input = document.getElementById('host-files');
        const files = Array.from(input.files);
        input.remove();
        await window.xpectrum.open(files);
      });
    }
    return {
      rpc: (message) =>
        page.evaluate(async (m) => {
          const send = window.reportXpectrumProgress;
          if (!send) return window.xpectrum.rpc(m);
          // Each browser-to-host call is asynchronous. Drain this request's
          // notifications before the client retires its progress token, while
          // leaving other requests (especially cancellation) independent.
          let delivered = Promise.resolve();
          const result = await window.xpectrum.rpc(m, (event) => {
            delivered = delivered.then(() => send(event)).catch(() => {});
          });
          await delivered;
          return result;
        }, message),
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
