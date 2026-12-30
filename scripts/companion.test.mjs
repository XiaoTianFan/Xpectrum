import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { get as getSecure } from 'node:https';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { distribution, wav } from './agent-fixtures.mjs';
import { executable } from './agent-host.mjs';

// Deliver only the published helper to a clean directory. It must be usable
// without this checkout, node_modules, a browser extension or a debug port.
async function fixture(t, launch = true) {
  const { browser, url, requests } = await distribution(t, launch);
  const cwd = await mkdtemp(join(tmpdir(), 'xpectrum-client-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const { companion } = await fetch(url + '/.well-known/xpectrum.json').then((r) => r.json());
  const bytes = Buffer.from(await (await fetch(url + companion.url)).arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest, companion.sha256);
  assert.equal(await (await fetch(url + companion.url + '.sha256')).text(), digest + '  xpectrum.mjs\n');
  await writeFile(join(cwd, 'xpectrum.mjs'), bytes);
  const start = (...args) => {
    const proc = spawn(process.execPath, ['xpectrum.mjs', ...args], {
      cwd,
      env: { ...process.env, XPECTRUM_DEV_ORIGIN: url, XPECTRUM_CHROMIUM: executable() },
    });
    let stderr = '';
    proc.stderr.setEncoding('utf8').on('data', (s) => (stderr += s));
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    const exit = once(proc, 'close').then(([code]) => code);
    t.after(async () => {
      if (proc.exitCode === null) proc.kill();
      await exit;
    });
    const read = async () => {
      const line = await lines.next();
      assert.equal(line.done, false, 'Unexpected exit: ' + stderr);
      return JSON.parse(line.value);
    };
    return { proc, read, exit, error: () => stderr };
  };
  return { cwd, url, requests, start, browser };
}

test(
  'standalone batch opens real files offline, renders an exact preview and streams large outputs',
  { timeout: 120000 },
  async (t) => {
    const { cwd, requests, start } = await fixture(t, false);
    await writeFile(join(cwd, 'room tone.wav'), wav(7));
    await writeFile(join(cwd, 'B.wav'), wav(2, 0.5));
    const { proc, read, exit, error } = start(
      '--batch',
      '--input',
      'room tone.wav',
      '--input',
      'B.wav',
      '--output-dir',
      '.',
    );
    proc.stdin.end(
      JSON.stringify([
        { tool: 'state' },
        { tool: 'focus', args: { track: 0 } },
        { tool: 'measure' },
        { tool: 'gain', args: { scope: 'all', gainDb: -6 } },
        { tool: 'measure', args: { previewId: '$preview' } },
        { tool: 'graph', args: { previewId: '$preview' }, save: 'preview.png' },
        { tool: 'export', args: { previewId: '$preview', depth: 16 }, save: 'master.wav' },
      ]),
    );
    const [s, , before, p, after, plot, out] = await read();
    assert.equal(await exit, 0, error());
    assert.deepEqual(
      s.result.tracks.map((t) => t.name),
      ['room tone.wav', 'B.wav'],
    );
    assert(Math.abs(after.result.samplePeakDbfs - before.result.samplePeakDbfs + 6) < 0.01);
    assert.equal(out.result.revision, p.result.revision);
    const audio = await readFile(join(cwd, 'master.wav'));
    assert.equal(audio.length, out.saved.bytes);
    assert.equal(audio.length, 7 * 48000 * 4 + 44);
    assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
    assert(audio.readInt16LE(-4 + audio.length) !== 0);
    const png = await readFile(join(cwd, 'preview.png'));
    assert.equal(png.length, plot.saved.bytes);
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.ok(requests.includes('GET /agent/'));
    assert.ok(!requests.includes('GET /') && !requests.includes('GET /studio/'));
    assert.ok(requests.every((r) => r.startsWith('GET ') && !r.includes('.wav')));
  },
);

function mcp(proc, read) {
  let seq = 0;
  return async (method, params = {}) => {
    const id = ++seq;
    proc.stdin.write(JSON.stringify({ id, jsonrpc: '2.0', method, params }) + '\n');
    const reply = await read();
    assert.equal(reply.id, id);
    return reply;
  };
}
function tool(rpc) {
  return async (name, args = {}, code) => {
    const { result: r, error } = await rpc('tools/call', { name: 'xpectrum_' + name, arguments: args });
    assert(!error, error?.message);
    if (code) {
      assert(r.isError, name + ' should have been rejected');
      assert.equal(JSON.parse(r.content[0].text).error.code, code);
    } else assert(!r.isError, name + ' ' + r.content[0].text.slice(0, 100));
    return r.structuredContent;
  };
}
async function loaded(browser, url, duration = 2) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  await page.goto(url + '/studio/', { waitUntil: 'domcontentloaded' });
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'live.wav', mimeType: 'audio/wav', buffer: wav(duration) });
  await page.locator('button[aria-label=Play]:enabled').waitFor();
  const press = (name) => page.getByRole('button', { name, exact: true }).click();
  const approve = async (code, access, media = false) => {
    if (!(await page.locator('.agent-dialog').isVisible())) await press('Connect agent');
    await page.getByLabel('Pairing code').fill(code);
    await page.getByRole('dialog').getByRole('button', { name: access, exact: true }).click();
    if (media) await page.getByRole('checkbox', { name: /Share WAV/ }).check();
    await press('Connect to this tab');
    await page.getByRole('button', { name: 'Disconnect', exact: true }).waitFor();
  };
  return { page, press, approve };
}

test(
  'stdio pairs the existing tab, guards preview and stale targets, and supports user audition and undo',
  { timeout: 90000 },
  async (t) => {
    const { browser, url, start, requests } = await fixture(t);
    const { page, press, approve } = await loaded(browser, url);
    const { proc, read, exit } = start('--pair');
    const rpc = mcp(proc, read),
      call = tool(rpc);
    const init = await rpc('initialize', { protocolVersion: '2025-11-25' });
    assert.match(init.result.serverInfo.title, /shared tab/);
    const tools = (await rpc('tools/list')).result.tools;
    assert.ok(tools.some((t) => t.name === 'xpectrum_pair'));
    assert.ok(!tools.some((t) => t.name === 'xpectrum_save'));
    await call('state', {}, 'NOT_CONNECTED');
    const { pairingCode } = await call('pair');
    assert.match(pairingCode, /^XPT-\d+-[\w-]{22}$/);
    await approve(pairingCode, 'Preview');
    const status = await call('pair', { action: 'status' });
    assert.equal(status.connected, true);
    assert.equal(status.access, 'preview');
    assert.ok(status.sameVersion);
    assert.equal(status.apiVersion, init.result.serverInfo.version);
    assert.ok(!status.available.includes('console_transport'));
    await call('console_transport', { action: 'mode', track: 'master', automationMode: 'write' }, 'FORBIDDEN');
    await call('console_transport', { action: 'keys', track: '#1', keys: [] }, 'FORBIDDEN');
    assert.equal(status.media, false);
    assert.ok(status.available.includes('preview'));
    assert.ok(status.available.includes('sonify'));
    assert.deepEqual(status.restricted.sonify, { output: ['layer', 'mask'] });
    assert.ok(status.available.includes('match'));
    assert.ok(status.available.includes('console_monitor'));
    assert.ok(!status.available.includes('apply') && !status.available.includes('audio'));
    assert.deepEqual(status.restricted.match, { action: 'inspect' });
    assert.equal(status.pairingCode, undefined);
    requests.length = 0;
    const state = await call('state');
    assert.equal(state.tracks[0].name, 'live.wav');
    const media = { source: { text: 'Rain. 雨.' }, ifRevision: state.revision };
    await call('sonify', media, 'FORBIDDEN');
    await call('sonify', { ...media, output: 'track' }, 'FORBIDDEN');
    const sound = await call('sonify', { ...media, output: 'layer' });
    assert.ok(sound.previewId);
    await call('apply', { previewId: sound.previewId }, 'FORBIDDEN');
    await call('discard', { previewId: sound.previewId });
    assert.equal((await call('state')).revision, state.revision);
    // A real MCP client forgets the original ID on cancellation. A late
    // reply would disrupt the next command and produce a protocol error.
    proc.stdin.write(
      JSON.stringify({
        id: 'render',
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          name: 'xpectrum_preview',
          arguments: { effect: { kind: 'stems', model: 'lite', solo: [false, false, false, true] } },
        },
      }) + '\n',
    );
    assert.equal((await call('state')).job?.name, 'preview');
    proc.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'render' } }) + '\n',
    );
    let result = await call('state');
    for (let i = 0; result.busy && i < 25; i++) result = await call('state');
    assert(!result.busy && !result.preview && result.revision === state.revision);
    await call('audio', {}, 'FORBIDDEN');
    await call('export', {}, 'FORBIDDEN');
    await call('transport', { action: 'play' }, 'FORBIDDEN');
    // Console previews stay reviewable even without granting WAV access.
    assert.deepEqual(status.restricted.console_edit, { mode: 'preview' });
    const live = await call('console_state');
    const proposal = {
      operations: [
        { op: 'channel', track: live.tracks[0].id, pan: 35 },
        { op: 'automation', track: 'master', key: 'gain', points: [{ time: 0, value: -3 }] },
      ],
    };
    await call('console_edit', { ...proposal, mode: 'apply' }, 'FORBIDDEN');
    const timed = await call('console_edit', {
      operations: [
        {
          op: 'ride',
          mode: 'touch',
          track: 'master',
          range: { start: 0.55, end: 1.1 },
          lanes: [
            {
              key: 'gain',
              points: [
                { time: 0.55, value: -4 },
                { time: 0.95, value: -8 },
              ],
            },
          ],
        },
      ],
    });
    const levels = await call('console_parameters', {
      track: 'master',
      previewId: timed.previewId,
      key: 'gain',
      at: 0.75,
    });
    assert.ok(Math.abs(levels.controls[0].current + 6) < 1e-6);
    await call('console_review', { action: 'apply', previewId: timed.previewId }, 'FORBIDDEN');
    await call('console_review', { action: 'discard', previewId: timed.previewId });
    const proposed = await call('console_edit', proposal);
    const ref = { previewId: proposed.previewId };
    assert.ok(ref.previewId);
    assert.equal((await call('console_state', ref)).tracks[0].pan, 35);
    await call('console_review', { ...ref, action: 'apply' }, 'FORBIDDEN');
    await call('console_export', { ...ref, format: 'xpectrum' }, 'FORBIDDEN');
    await call('console_render', ref, 'FORBIDDEN');
    await call('console_render', { ...ref, kind: 'audio' }, 'FORBIDDEN');
    await call('console_print', {}, 'FORBIDDEN');
    await call('console_view', { view: 'console' }, 'FORBIDDEN');
    assert.ok((await call('console_render', { ...ref, kind: 'levels' })).samplePeakDbfs < 0);
    assert.ok((await call('console_render', { ...ref, kind: 'meters', meters: ['levels'] })).readings.left);
    assert.equal(
      (await call('console_render', { ...ref, kind: 'waveform', inline: false })).resource.mimeType,
      'image/png',
    );
    const review = page.getByRole('region', { name: 'Review Console changes' });
    await press('Original');
    await review.locator('button[aria-pressed=true]').waitFor();
    await press('Preview');
    await review.locator('button[aria-pressed=true]').filter({ hasText: 'Preview' }).waitFor();
    await press('Apply');
    await review.waitFor({ state: 'hidden' });
    await call('console_edit', proposal, 'STALE_REVISION');
    const applied = await call('console_state');
    assert.equal(applied.tracks[0].pan, 35);
    assert.deepEqual(applied.tracks.at(-1).activeLanes, ['gain']);
    await call('console_history', { action: 'undo' }, 'FORBIDDEN');
    const again = await call('console_edit', proposal);
    await call('console_review', { previewId: again.previewId, action: 'discard' });
    await review.waitFor({ state: 'hidden' });
    await call('select', { regions: [{ type: 'time', start: 0.1, end: 0.9 }] });
    const p = await call('gain', { gainDb: -5 });
    await call('apply', { previewId: p.previewId }, 'FORBIDDEN');
    assert.equal((await call('state')).revision, state.revision);
    await press('Original');
    await page.locator('.agent-review button[aria-pressed=true]').waitFor();
    await press('Preview');
    await press('Apply');
    await page.locator('.agent-review').waitFor({ state: 'hidden' });
    await call('gain', { scope: 'all', gainDb: -1 }, 'STALE_REVISION');
    assert.equal((await call('state')).revision, p.revision);
    await press('Close agent panel');
    await press('Undo');
    assert.equal((await call('state')).revision, state.revision);
    await call('gain', { scope: 'all', gainDb: -3 });
    await page.setViewportSize({ width: 920, height: 720 });
    await press('Review agent preview');
    await press('Keep copy');
    await page.locator('.agent-review').waitFor({ state: 'hidden' });
    assert.equal((await call('state')).tracks.length, 2);
    assert.deepEqual(requests, []);
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/bridge/end')), press('Disconnect')]);
    assert.equal((await call('pair', { action: 'status' })).connected, false);
    await call('state', {}, 'NOT_CONNECTED');
    proc.stdin.end();
    assert.equal(await exit, 0);
  },
);

test(
  'loopback grants are single use, origin-bound, limited to one tab and scoped to new resources',
  { timeout: 90000 },
  async (t) => {
    const { url, browser, start } = await fixture(t);
    const { read } = start('--pair', '--serve', '--output-dir', '.');
    const { url: base, token, pairingCode } = await read();
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
    const request = (path, body, headers = {}) =>
      fetch(base + path, {
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
      });
    const status = async () => (await request('/connection')).json();
    const post = async (name, args = {}, status = 200) => {
      const r = await request('/v1/' + name, args);
      const data = await r.json();
      assert.equal(r.status, status, name + ' ' + (data.error?.message ?? ''));
      return data;
    };
    const attemptPair = (origin, code = pairingCode) =>
      request(
        '/bridge/pair',
        { access: 'edit', media: true, protocol: 1, build: 'a'.repeat(16) },
        {
          Origin: origin,
          Authorization: 'Bearer ' + code.replace(/^XPT-\d+-/, ''),
        },
      );
    assert.equal((await request('/openapi.json', null, { Authorization: '' })).status, 403);
    assert.equal((await request('/connection', null, { Origin: url })).status, 403);
    const spec = await (await request('/openapi.json')).json();
    assert.equal(spec.servers[0].url, base);
    assert.equal(spec.components.securitySchemes.session.scheme, 'bearer');
    assert.equal(spec.paths['/pair'].post.operationId, 'xpectrum_pair');
    assert.equal(spec.paths['/v1/save'].post.operationId, 'xpectrum_save');
    assert.equal((await attemptPair('https://unrelated.invalid')).status, 403);
    assert.equal((await attemptPair(url, 'wrong')).status, 403);
    assert.equal((await status()).connected, false);
    const { page, approve, press } = await loaded(browser, url);
    await approve(pairingCode, 'Inspect');
    assert.equal((await attemptPair(url)).status, 403);
    const access = await status();
    assert.equal(access.access, 'inspect');
    for (const tool of ['match', 'find_similar', 'fingerprint', 'console_monitor', 'console_render'])
      assert.ok(access.available.includes(tool), tool);
    for (const tool of ['console_edit', 'console_transport', 'console_export', 'audio'])
      assert.ok(!access.available.includes(tool), tool);
    assert.deepEqual(access.restricted.find_similar, { add: false });
    assert.ok(!access.available.includes('sonify'));
    assert.deepEqual(access.restricted.fingerprint, { action: 'detect' });
    assert.deepEqual(access.restricted.console_render.kind, ['waveform', 'spectrogram', 'levels', 'meters']);
    assert.equal((await post('console_monitor')).transport.rolling, false);
    await post('console_transport', { action: 'play' }, 403);
    assert.equal((await post('state')).tracks.length, 1);
    await post('select', { regions: [] }, 403);
    await post('gain', { gainDb: -4, scope: 'all' }, 403);
    await post('audio', {}, 403);
    await post('match', { mode: 'loudness', action: 'render', reference: 0 }, 403);
    await post('find_similar', { add: true }, 403);
    const plot = await post('graph', { inline: false });
    const id = plot.resource.id;
    const response = await request('/v1/resources/' + id);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const image = Buffer.from(await response.arrayBuffer());
    assert.equal(image.length, plot.resource.size);
    assert.equal(image.toString('ascii', 1, 4), 'PNG');
    await post('save', { id, name: '../leak.png' }, 400);
    await post('save', { id, name: 'image.wav' }, 400);
    await post('save', { id, name: 'image.png' });
    await post('save', { id, name: 'image.png' }, 400);
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/bridge/end')), press('Disconnect')]);
    await post('state', {}, 409);
    const fresh = await (await request('/pair', {})).json();
    assert.notEqual(fresh.pairingCode, pairingCode);
    await approve(fresh.pairingCode, 'Edit', true);
    assert.equal((await status()).media, true);
    await post('read', { id }, 403);
    await post('release', { id }, 403);
    assert.equal((await request('/v1/resources/' + id)).status, 404);
    const clip = await post('audio', { end: 0.1 });
    assert.match(clip.base64, /^UklG/);
    const p = await post('gain', { scope: 'all', gainDb: -2 });
    const now = await post('apply', { previewId: p.previewId });
    assert.equal(now.revision, p.revision);
    const exported = await post('export', { format: 'wav' });
    assert.equal(exported.revision, p.revision);
    await post('history', { action: 'undo' });
    await request('/pair', { action: 'disconnect' });
    await page.getByLabel('Pairing code').waitFor();
    assert.equal((await status()).connected, false);
    assert.equal((await request('/v1/resources/' + exported.resource.id)).status, 404);
  },
);

test(
  'headless stdio starts lazily, returns valid resource links and will only save new files under its grant',
  { timeout: 90000 },
  async (t) => {
    const { cwd, start, requests } = await fixture(t, false);
    await writeFile(join(cwd, 'original.wav'), wav());
    const { read, proc, exit } = start('--input', 'original.wav', '--output-dir', '.');
    const rpc = mcp(proc, read),
      call = tool(rpc);
    const tools = (await rpc('tools/list')).result.tools;
    assert.ok(tools.some((t) => t.name === 'xpectrum_save'));
    assert.ok(!tools.some((t) => t.name === 'xpectrum_pair'));
    assert.ok(!requests.includes('GET /agent/'));
    assert.equal((await call('state')).tracks.length, 1);
    requests.length = 0;
    const clip = await rpc('tools/call', { name: 'xpectrum_audio', arguments: { inline: false, end: 0.15 } });
    assert.equal(clip.result.content[1].type, 'resource_link');
    const { id, uri, size } = clip.result.structuredContent.resource;
    const resource = (await rpc('resources/read', { uri })).result.contents[0];
    assert.equal(Buffer.from(resource.blob, 'base64').length, size);
    await call('save', { id, name: 'original.wav' }, 'EEXIST');
    await call('save', { id, name: '/abs.wav' }, 'INVALID_ARGUMENT');
    await call('save', { id, name: 'clip.wav' });
    assert.deepEqual(await readFile(join(cwd, 'original.wav')), wav());
    assert.deepEqual(await readFile(join(cwd, 'clip.wav')), Buffer.from(resource.blob, 'base64'));
    assert.deepEqual((await readdir(cwd)).sort(), ['clip.wav', 'original.wav', 'xpectrum.mjs']);
    assert.deepEqual(requests, []);
    proc.stdin.end();
    assert.equal(await exit, 0);
  },
);

test('optional HTTPS uses a trusted IP certificate and has a distinct pairing code', { timeout: 30000 }, async (t) => {
  const { cwd, start } = await fixture(t, false);
  // Ephemeral credentials scoped to this test. No changes to system trust.
  const setup = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      'key.pem',
      '-out',
      'cert.pem',
    ],
    { cwd },
  );
  if (setup.error?.code === 'ENOENT' || setup.stderr?.toString().match(/unknown option|unrecognized flag/i))
    return t.skip('Requires OpenSSL with -addext for a temporary test certificate');
  assert.equal(setup.status, 0);
  const bad = start('--pair', '--tls-cert', 'cert.pem');
  assert.equal(await bad.exit, 1);
  assert.match(bad.error(), /both --tls-cert and --tls-key/);
  const { read } = start('--pair', '--serve', '--tls-cert', 'cert.pem', '--tls-key', 'key.pem');
  const { url, token, pairingCode } = await read();
  assert.match(url, /^https:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(pairingCode.startsWith('XPT-S-' + new URL(url).port + '-'));
  const ca = await readFile(join(cwd, 'cert.pem'));
  const doc = await new Promise((resolve, reject) => {
    getSecure(url + '/openapi.json', { ca, headers: { Authorization: 'Bearer ' + token } }, async (res) => {
      try {
        assert.ok(res.socket.authorized);
        const parts = [];
        for await (const chunk of res) parts.push(chunk);
        resolve(JSON.parse(Buffer.concat(parts).toString()));
      } catch (e) {
        reject(e);
      }
    }).on('error', reject);
  });
  assert.equal(doc.servers[0].url, url);
});

test(
  'standalone Console batch separates editor and mix proposals and reopens the staged session and MIDI',
  { timeout: 180000 },
  async (t) => {
    const { cwd, requests, start, url } = await fixture(t, false);
    const batch = async (file, steps) => {
      const client = start('--batch', '--input', file, '--output-dir', '.');
      client.proc.stdin.end(JSON.stringify(steps));
      const reply = await client.read();
      assert.equal(await client.exit, 0, client.error());
      return reply.map((r) => r.result);
    };
    await writeFile(join(cwd, 'tone.wav'), wav());
    const staged = { previewId: '$preview' };
    const [base, , proposal, lane, clip, midi, project, current, original] = await batch('tone.wav', [
      { tool: 'console_state' },
      { tool: 'gain', args: { scope: 'all', gainDb: -4 } },
      {
        tool: 'console_edit',
        args: {
          ifConsoleRevision: '$consoleRevision',
          operations: [
            { op: 'add', kind: 'instrument', instrument: 'synth', alias: 'keys' },
            { op: 'notes', track: '@keys', mode: 'append', notes: [{ pitch: 60, start: 0.2, duration: 0.25 }] },
            {
              op: 'ride',
              track: '@keys',
              mode: 'latch',
              range: { start: 0, end: 1.5 },
              lanes: [
                {
                  key: 'synth.cutoff',
                  points: [
                    { time: 0, value: 300 },
                    { time: 1, value: 1300 },
                  ],
                },
              ],
            },
          ],
        },
      },
      { tool: 'console_parameters', args: { ...staged, track: '@keys', key: 'synth.cutoff', at: 0.5 } },
      { tool: 'console_render', args: { ...staged, kind: 'audio', range: { start: 0, end: 0.5 } }, save: 'check.wav' },
      { tool: 'console_export', args: { ...staged, format: 'mid', track: '@keys' }, save: 'clip.mid' },
      { tool: 'console_export', args: { ...staged, format: 'xpectrum' }, save: 'test.xpectrum' },
      { tool: 'console_state' },
      { tool: 'measure', args: staged },
    ]);
    assert.equal(base.revision, proposal.revision);
    assert.equal(current.tracks.length, 2);
    assert.equal(lane.controls[0].current, 800);
    assert.equal(clip.previewId, proposal.previewId);
    assert.equal(midi.notes, 1);
    assert.equal((await readFile(join(cwd, 'clip.mid'))).toString('ascii', 0, 4), 'MThd');
    assert.equal((await readFile(join(cwd, 'test.xpectrum'))).length, project.resource.size);
    assert.equal(original.version, 'preview');
    const act = (action, params = {}) => ({
      tool: 'console_transport',
      args: { action, ifConsoleRevision: '$consoleRevision', ...params },
    });
    const guard = { ifPlaybackId: '$playback' };
    const control = { track: 'master', values: [{ key: 'gain', value: -5 }] };
    const liveKeys = { track: proposal.aliases.keys };
    const [restored, check, , play, firstMove, change, end, pause, audition, bent, released] = await batch(
      'test.xpectrum',
      [
        { tool: 'console_state' },
        { tool: 'console_parameters', args: { track: proposal.aliases.keys, key: 'synth.cutoff', at: 0.5 } },
        act('mode', { track: 'master', automationMode: 'touch' }),
        act('play', { at: 0 }),
        act('begin', { ...guard, ...control }),
        act('move', { ...guard, ...control, gestureId: '$gesture', values: [{ key: 'gain', value: -10 }] }),
        act('release', { ...guard, gestureId: '$gesture' }),
        act('pause', guard),
        act('keys', { ...liveKeys, keys: [{ pitch: 60 }], duration: 4 }),
        act('expression', { ...liveKeys, auditionId: '$audition', bend: 0.75 }),
        act('keys', { ...liveKeys, auditionId: '$audition', keys: [] }),
      ],
    );
    assert.equal(audition.auditionId, bent.auditionId);
    assert.equal(bent.bend, 0.75);
    assert.deepEqual(released.keys, []);
    assert.equal(check.controls[0].current, 800);
    assert.ok(play.transport.playbackId);
    assert.equal(firstMove.recordedAt.playbackId, play.transport.playbackId);
    assert.equal(change.gestureId, firstMove.gestureId);
    assert.equal(end.holding, false);
    assert.equal(pause.transport.automationPending, false);
    assert.notEqual(pause.revision, restored.revision);
    assert.equal(restored.tracks.length, 3);
    assert.ok(restored.tracks.some((t) => t.instrument === 'synth' && t.activeLanes.includes('synth.cutoff')));
    const [imported] = await batch('clip.mid', [{ tool: 'console_notes', args: { track: '#1' } }]);
    assert.equal(imported.notes.length, 1);
    assert.equal(imported.notes[0].pitch, 60);
    const manifest = await (await fetch(url + '/.well-known/xpectrum.json')).json();
    const example = await (await fetch(url + manifest.console.automation.example)).json();
    const [, examplePass, reading] = await batch('tone.wav', example);
    assert.equal(examplePass.applied, false);
    assert.equal(reading.controls[0].current, -6);
    const bytes = async (file) => readFile(join(cwd, file));
    assert.ok((await bytes('touch.xpectrum')).length > 500);
    const before = await bytes('before.wav'),
      after = await bytes('after.wav');
    assert.equal(before.length, after.length);
    assert.ok(before.length > 44);
    assert.notDeepEqual(before, after);
    assert.deepEqual(await bytes('tone.wav'), wav());
    assert.ok(requests.every((r) => r.startsWith('GET ') && !/\.(wav|mid|xpectrum)$/.test(r)));
  },
);

test(
  'paired agent holds linked controls, respects local ownership, releases on disconnect and never receives audio without permission',
  { timeout: 90000 },
  async (t) => {
    const { browser, url, start, requests } = await fixture(t);
    const { page, approve, press } = await loaded(browser, url, 30);
    const { proc, read, exit } = start('--pair');
    const rpc = mcp(proc, read);
    const call = tool(rpc);
    const { pairingCode } = await call('pair');
    await approve(pairingCode, 'Edit');
    const status = await call('pair', { action: 'status' });
    assert.equal(status.access, 'edit');
    assert.equal(status.media, false);
    assert.ok(status.available.includes('console_transport'));
    assert.equal(status.sameVersion, true);
    await press('Close agent panel');
    requests.length = 0;
    const local = (name, args = {}) => page.evaluate(([key, input]) => window.xpectrum.call(key, input), [name, args]);
    const act = (action, more = {}) => call('console_transport', { action, ...more });
    const mode = (track, automationMode) => ({ track, automationMode });
    const move = (track, key, value) => ({ track, values: [{ key, value }] });
    const initial = await call('console_state');
    await local('console_transport', { action: 'mode', ...mode('master', 'touch') });
    await act('mode', mode('#1', 'latch'));
    const play = await act('play', { at: 0.5 });
    const ifPlaybackId = play.transport.playbackId;
    const moves = [move('master', 'gain', -11), move('#1', 'pan', 30)];
    const { gestureId } = await act('begin', { moves, ifPlaybackId });
    await act('move', { gestureId, ...move('master', 'gain', -8) });
    const current = await call('console_monitor', { ifPlaybackId, channels: [{ track: 'master', keys: ['gain'] }] });
    assert.equal(current.gestures[0].gestureId, gestureId);
    assert.equal(current.channels[0].controls[0].heldBy, 'self');
    const other = await local('console_monitor', { channels: [{ track: 'master', keys: ['gain'] }] });
    assert.equal(other.channels[0].controls[0].heldBy, 'other');
    assert.deepEqual(other.gestures, []);
    assert.ok(!JSON.stringify(other).includes(gestureId));
    const response = await page.evaluate(async (id) => {
      const r = await window.xpectrum.fetch('/v1/console_transport', {
        method: 'POST',
        body: JSON.stringify({ action: 'release', gestureId: id }),
      });
      return { status: r.status, data: await r.json() };
    }, gestureId);
    assert.equal(response.status, 409);
    assert.equal(response.data.error.code, 'STALE_GESTURE');
    const pending = await call('console_state');
    assert.equal(pending.revision, initial.revision);
    assert.deepEqual(
      pending.tracks.map((t) => t.writing),
      [['pan'], ['gain']],
    );
    assert.equal((await call('console_parameters', { track: 'master', key: 'gain' })).controls[0].liveValue, -8);
    await call('console_render', { kind: 'audio', includePending: true }, 'FORBIDDEN');
    await call('console_export', { format: 'xpectrum' }, 'FORBIDDEN');
    const render = await call('console_render', {
      kind: 'levels',
      range: { start: 0.52, end: 0.61 },
      includePending: true,
    });
    assert.equal(render.capturedAt.playbackId, ifPlaybackId);
    assert.ok(Number.isFinite(render.samplePeakDbfs));
    await press('Manage agent connection');
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/bridge/end')), press('Disconnect')]);
    const after = await local('console_state');
    // The agent's latch disarms, the player's independently armed Touch
    // mode survives, and no lane keeps writing after revocation.
    assert.deepEqual(
      after.tracks.map((t) => t.automationMode),
      ['read', 'touch'],
    );
    assert.deepEqual(
      after.tracks.map((t) => t.writing),
      [[], []],
    );
    assert.equal(after.transport.playbackId, ifPlaybackId);
    await local('console_transport', { action: 'pause' });
    assert.equal((await local('console_state')).history.undo, 'Record automation');
    assert.equal(
      (await local('console_parameters', { track: 'master', key: 'gain' })).points.some((p) => p.value === -8),
      true,
    );
    assert.deepEqual(requests, []);
    proc.stdin.end();
    assert.equal(await exit, 0);
  },
);
