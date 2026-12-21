// Measure the cost *after Stop*, separately from the work moved into the
// recording. Build the real recorder, Editor DSP and workers in a temporary
// directory. Use deterministic stereo input. Never request a microphone.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import { executable, isolation } from '../scripts/agent-host.mjs';

const outDir = await mkdtemp(join(tmpdir(), 'xpectrum-handoff-'));
const options = {
  configFile: false,
  logLevel: 'error',
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: resolve('bench/console-recording-page.mjs'), output: { entryFileNames: 'run.js' } },
  },
};
let server, browser;
try {
  await build(options);
  await writeFile(join(outDir, 'index.html'), '<script type="module" src="/run.js"></script>');
  server = await preview({ ...options, preview: { host: '127.0.0.1', port: 0, headers: isolation } });
  browser = await chromium.launch({ executablePath: executable() });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error(e.message));
  await page.goto(server.resolvedUrls.local[0]);
  const report = await page.evaluate(
    async (seconds) => window.run(seconds),
    Number(process.env.SECONDS_PER_TAKE || 300),
  );
  console.log('Simulated stereo recording, two channels at 48 kHz, all spectrum cells checked');
  console.table(report);
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
