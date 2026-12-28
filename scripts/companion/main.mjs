import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { X509Certificate } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { once } from 'node:events';
import { startBrowser } from './headless.mjs';
import { makeLink, loopback, check } from './link.mjs';
import { resolveRelease } from './update.mjs';
import { createClient } from './client.mjs';

const help = `Xpectrum · deployed audio editor
  node xpectrum.mjs [--input FILE ...] [--output-dir DIR]          MCP over stdio
  node xpectrum.mjs --pair                                      MCP to an open tab
  node xpectrum.mjs --serve [--pair]                            Private loopback HTTP
  node xpectrum.mjs --batch --input FILE --output-dir DIR        JSON steps on stdin
  node xpectrum.mjs --version                                  Effective release
Signed releases update on launch. Use --no-update or XPECTRUM_NO_UPDATE=1 to
run exactly the downloaded file. An active session is never restarted.
Node 22+. Autonomous modes start installed Chrome or Chromium. Set XPECTRUM_CHROMIUM
to select the executable. A new session uses the deployed site and a fresh profile.
Repeat --input for multiple files. No filesystem tools beyond the paths granted.
--pair uses a single-use code. Ask the MCP client to call xpectrum_pair, or start
--pair --serve to print the connection information. Never share bearer tokens.
For desktops requiring local HTTPS add --tls-cert CERT.pem --tls-key KEY.pem to
--pair. The browser must trust the certificate for the IP address 127.0.0.1.
Batch example: [{"tool":"measure"},{"tool":"graph","save":"review.png"}]`;
const write = (value) => {
  if (value !== undefined) process.stdout.write(JSON.stringify(value) + '\n');
};
async function stdio(client, signal) {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity, signal });
  const jobs = new Set();
  async function handle(line) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } });
      return;
    }
    try {
      write(await client.rpc(request));
    } catch (e) {
      if (request?.id !== undefined)
        write({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: e.message } });
    }
  }
  for await (const line of input) {
    const job = handle(line);
    jobs.add(job);
    job.then(
      () => jobs.delete(job),
      () => jobs.delete(job),
    );
  }
  await Promise.allSettled(jobs);
}
async function batch(client) {
  const input = [];
  for await (const data of process.stdin) input.push(data);
  const steps = JSON.parse(Buffer.concat(input).toString());
  check(Array.isArray(steps) && steps.length, 'Expected a JSON array of steps.');
  let last, mix, revision, gesture, playback, audition;
  const results = [];
  for (const { tool, args = {}, save } of steps) {
    const consoleTool = tool.startsWith('console_');
    if (args.previewId === '$preview') {
      const id = consoleTool ? mix : last;
      check(id, 'No preview to reference.');
      args.previewId = id;
    }
    if (tool === 'console_transport' && args.auditionId === '$audition') {
      check(audition, 'Play keys first.');
      args.auditionId = audition;
    }
    if (tool === 'console_transport' && args.gestureId === '$gesture') {
      check(gesture, 'Begin a gesture first.');
      args.gestureId = gesture;
    }
    if ((tool === 'console_transport' || tool === 'console_monitor') && args.ifPlaybackId === '$playback') {
      check(playback, 'Read console_state during playback or play first.');
      args.ifPlaybackId = playback;
    }
    if (args.ifConsoleRevision === '$consoleRevision') {
      check(revision, 'Read console_state first.');
      args.ifConsoleRevision = revision;
    }
    if (save && (tool === 'audio' || tool === 'graph' || tool === 'console_render')) args.inline = false;
    const result = await client.call(tool, args);
    if (consoleTool) {
      revision = result.revision ?? revision;
      if (result.transport) {
        if (playback !== result.transport.playbackId) gesture = undefined;
        playback = result.transport.playbackId;
      }
      if (tool === 'console_transport' && args.action === 'keys') audition = result.auditionId;
      if (result.gestureId) gesture = result.holding ? result.gestureId : undefined;
      if (tool === 'console_edit') mix = result.previewId;
      if (tool === 'console_review' || tool === 'console_history') mix = undefined;
    } else if (result.previewId) last = result.previewId;
    if (tool === 'discard' || tool === 'apply') last = undefined;
    const saved = save ? await client.save(result.resource?.id, save) : undefined;
    results.push({ tool, result, saved });
  }
  write(results);
}
export async function runCompanion() {
  const { values: options } = parseArgs({
    options: {
      'no-update': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      input: { type: 'string', multiple: true, default: [] },
      'output-dir': { type: 'string' },
      pair: { type: 'boolean' },
      'tls-cert': { type: 'string' },
      'tls-key': { type: 'string' },
      serve: { type: 'boolean' },
      batch: { type: 'boolean' },
    },
  });
  if (options.help) {
    console.log(help);
    return;
  }
  check(Number(process.versions.node.split('.')[0]) >= 22, 'Use Node 22 or newer.');
  check(!(options.batch && (options.pair || options.serve)), 'Use --batch by itself with headless inputs.');
  check(!(options.pair && options.input.length), 'In --pair mode the user opens files in the existing editor.');
  let tls;
  if (options['tls-cert'] !== undefined || options['tls-key'] !== undefined) {
    check(options.pair && options['tls-cert'] && options['tls-key'], 'Use --pair with both --tls-cert and --tls-key.');
    const cert = await readFile(options['tls-cert']);
    const identity = new X509Certificate(cert);
    check(identity.checkIP('127.0.0.1'), 'The loopback certificate must include 127.0.0.1 as an IP address.');
    check(
      Date.parse(identity.validFrom) <= Date.now() && Date.now() < Date.parse(identity.validTo),
      'The loopback certificate is outside its validity period.',
    );
    tls = { cert, key: await readFile(options['tls-key']) };
  }
  const dir = options['output-dir'] && (await realpath(options['output-dir']));
  if (dir) check((await stat(dir)).isDirectory(), 'Choose an existing output directory.');
  const origin = process.env.XPECTRUM_DEV_ORIGIN || 'https://xpectrum.xiaotianfanx.com';
  check(
    origin === 'https://xpectrum.xiaotianfanx.com' || /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin),
    'Expected the deployed site or a local test build.',
  );
  const contract = JSON.parse(gunzipSync(Buffer.from(XPECTRUM_CONTRACT, 'base64')).toString());
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  process.stdout.once('error', stop);
  const notify = (m) => {
    if (
      !options.serve &&
      !options.batch &&
      m?.params?.progress > 0 &&
      m.params.progress < m.params.total &&
      client.acceptsProgress(m.params.progressToken)
    )
      write(m);
  };
  const link = options.pair ? makeLink({ origin, notify }) : null;
  // Answer initialization and discovery immediately. An empty MCP connection
  // never downloads a model or opens the user's files.
  let browser, started;
  const start = () =>
    (started ??= (async () => {
      try {
        browser = await startBrowser({ origin, files: options.input, notify, signal });
        return browser;
      } catch (e) {
        started = undefined;
        throw e;
      }
    })());
  const editor = link ?? {
    rpc: async (m) => (await start()).rpc(m),
    get ready() {
      return browser?.ready;
    },
  };
  const client = createClient({ editor, contract, link, dir });
  let server;
  try {
    if (options.serve && !link) await start();
    if (link || options.serve) server = await loopback(link, options.serve ? client.http : null, tls);
    if (link) signal.addEventListener('abort', () => link.close(), { once: true });
    if (options.serve) {
      const { url, token } = server;
      write({ url, token, ...(link ? link.pair() : { connected: true, ...browser.ready }) });
      if (!signal.aborted) await once(signal, 'abort');
    } else if (options.batch) await batch(client);
    else await stdio(client, signal);
  } finally {
    server?.close();
    await browser?.close();
  }
}
async function launch() {
  const args = process.argv.slice(2);
  const pinned = args.includes('--no-update') || process.env.XPECTRUM_NO_UPDATE === '1';
  const update =
    XPECTRUM_ISSUED && !pinned && !process.env.XPECTRUM_DEV_ORIGIN && !args.includes('-h') && !args.includes('--help');
  const release = update ? await resolveRelease(XPECTRUM_ISSUED, { key: XPECTRUM_PUBLIC_KEY }) : undefined;
  // Only load the exact verified bytes. There is no second file read between
  // signature verification and execution, and no writable installation needed.
  let run = runCompanion;
  if (release?.bytes) {
    const module = await import('data:text/javascript;base64,' + release.bytes.toString('base64'));
    check(typeof module.runCompanion === 'function', 'Incompatible companion release.');
    run = module.runCompanion;
  }
  if (args.includes('--version')) {
    const { version } = JSON.parse(gunzipSync(Buffer.from(XPECTRUM_CONTRACT, 'base64')).toString());
    const issued = release?.receipt.issued ?? XPECTRUM_ISSUED;
    write({
      version: release?.receipt.version ?? version,
      release: issued ? new Date(issued).toISOString() : null,
      source: release?.source ?? 'bundled',
      updateCheck: release ? (release.checked ? 'verified' : 'unavailable') : 'disabled',
      ...(release?.persisted === false ? { cached: false } : {}),
    });
    return;
  }
  await run();
}

// The startup path belongs to the downloaded launcher, never to a cached
// module. Keep MCP stdout exclusively for protocol messages.
if (import.meta.url.startsWith('file:'))
  launch().catch((e) => {
    console.error(JSON.stringify({ error: { code: e.code ?? 'FAILED', message: e.message } }));
    process.exitCode = 1;
  });
