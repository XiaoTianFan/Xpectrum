// Own only a fresh headless process. No exposed debug port, user profile,
// arbitrary script tool, Chrome extension or connection to existing tabs.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

function chrome() {
  const paths = [
    process.env.XPECTRUM_CHROMIUM,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
      .filter(Boolean)
      .map((dir) => join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  ];
  if (process.env.XPECTRUM_CHROMIUM && !existsSync(process.env.XPECTRUM_CHROMIUM))
    throw Error('XPECTRUM_CHROMIUM does not point to an installed browser.');
  const binary = paths.find((p) => p && existsSync(p));
  if (!binary) throw Error('Install Chrome or Chromium, or set XPECTRUM_CHROMIUM to its executable path.');
  return binary;
}

// Chrome's private pipe is NUL-framed JSON on inherited fds 3 and 4.
// Parse large PNGs and WAVs once, even when they arrive in many pieces.
function pipe(child, notify) {
  let sequence = 0,
    stopped;
  const pending = new Map();
  const input = child.stdio[3],
    output = child.stdio[4];
  function stop(error) {
    if (stopped) return;
    stopped = error;
    for (const job of pending.values()) job.reject(error);
    pending.clear();
  }
  child.once('error', stop);
  child.once('exit', () => stop(Error('Headless Chrome exited. Check the executable and browser sandbox.')));
  for (const stream of [input, output]) stream.on('error', stop);
  let pieces = [];
  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    while (chunk) {
      const end = chunk.indexOf('\0');
      if (end < 0) {
        pieces.push(chunk);
        break;
      }
      pieces.push(chunk.slice(0, end));
      chunk = chunk.slice(end + 1);
      try {
        const data = JSON.parse(pieces.join(''));
        pieces = [];
        const job = pending.get(data.id);
        if (job) {
          pending.delete(data.id);
          if (data.error) job.reject(Error(data.error.message));
          else job.resolve(data.result);
        } else if (data.method === 'Runtime.bindingCalled' && data.params.name === 'reportXpectrumProgress') {
          const event = JSON.parse(data.params.payload);
          if (event?.method === 'notifications/progress') notify(event);
        } else if (data.method === 'Inspector.targetCrashed' || data.method === 'Target.detachedFromTarget') {
          stop(Error('The headless editor closed. Start a new session.'));
        }
      } catch {
        stop(Error('Chrome returned an unreadable response.'));
      }
    }
  });
  return function send(method, params = {}, sessionId) {
    if (stopped) return Promise.reject(stopped);
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  };
}

export async function startBrowser({ origin, files, notify, signal }) {
  const binary = chrome();
  const paths = files.map((file) => resolve(file));
  for (const path of paths) {
    const info = await stat(path);
    if (!info.isFile() || !info.size) throw Error('Each --input must be a nonempty, regular file.');
  }
  signal.throwIfAborted();
  const profile = await mkdtemp(join(tmpdir(), 'xpectrum-'));
  const child = spawn(
    binary,
    [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--disable-sync',
      // Allow the audio clock to run in this fresh, muted process.
      // No user browser preferences or input permissions are changed.
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--remote-debugging-pipe',
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    {
      stdio: ['ignore', 'ignore', process.env.XPECTRUM_DEBUG ? 'inherit' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  const send = pipe(child, notify);
  const terminate = () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
  };
  signal.addEventListener('abort', terminate, { once: true });
  async function close() {
    signal.removeEventListener('abort', terminate);
    if (child.exitCode === null && !child.signalCode && child.pid) {
      const exited = once(child, 'exit').catch(() => {});
      void send('Browser.close').catch(() => {});
      const timer = setTimeout(terminate, 1500);
      await exited;
      clearTimeout(timer);
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  const timeout = setTimeout(terminate, 180000);
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    await page('Page.enable');
    await page('Runtime.enable');
    await page('Runtime.addBinding', { name: 'reportXpectrumProgress' });
    const url = origin + '/agent/';
    const nav = await page('Page.navigate', { url });
    if (nav.errorText) throw Error('Could not load ' + url + ' (' + nav.errorText + ').');
    // The only JavaScript run by the launcher is defined here. Tool input
    // crosses the pipe as JSON values, never as executable expressions.
    async function evaluate(fn, ...args) {
      const { result, exceptionDetails } = await page('Runtime.callFunctionOn', {
        functionDeclaration: fn.toString(),
        arguments: args.map((value) => ({ value })),
        objectId: windowId,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails)
        throw Error(exceptionDetails.exception?.description?.split('\n')[0] ?? exceptionDetails.text);
      return result.value;
    }
    let windowId;
    for (;;) {
      const { result } = await page('Runtime.evaluate', { expression: 'document.readyState==="complete" && window' });
      if (result.objectId) {
        windowId = result.objectId;
        const href = await evaluate(() => location.href);
        if (href === url || href === origin + '/agent') break;
        if (href !== 'about:blank') throw Error('Unexpected workspace address. No files were opened.');
      }
      await delay(70, undefined, { signal });
    }
    const ready = await evaluate(async () => {
      if (!window.xpectrum) throw Error('The Xpectrum workspace did not load. Check connectivity and retry.');
      const r = await window.xpectrum.ready;
      return { offline: r.offline, build: r.build, apiVersion: r.apiVersion };
    });
    if (!ready.offline) throw Error('The website did not finish preparing offline assets.');
    clearTimeout(timeout);
    // After static setup, take the editor offline before giving it any files.
    await page('Network.enable');
    await page('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    if (paths.length) {
      const { result, exceptionDetails } = await page('Runtime.evaluate', {
        expression: `(() => {
          if(location.origin !== ${JSON.stringify(origin)} || !window.xpectrum) throw Error("Wrong tab.");
          const input = document.createElement('input');
          input.type='file'; input.hidden=true; input.multiple=true;
          input.id='xpectrum-local-input'; document.body.append(input);
          return input;
        })()`,
      });
      if (exceptionDetails || !result.objectId) throw Error('Could not prepare the input files.');
      await page('DOM.setFileInputFiles', { files: paths, objectId: result.objectId });
      await evaluate(async () => {
        const input = document.getElementById('xpectrum-local-input');
        const files = Array.from(input.files);
        input.remove();
        await window.xpectrum.open(files);
      });
    }
    return {
      ready,
      close,
      rpc: (message) =>
        evaluate(async (request) => {
          return window.xpectrum.rpc(request, (event) => window.reportXpectrumProgress(JSON.stringify(event)));
        }, message),
    };
  } catch (error) {
    clearTimeout(timeout);
    await close();
    throw error;
  }
}
