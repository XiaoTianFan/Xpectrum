import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openHost } from './agent-host.mjs';
import { wav, distribution } from './agent-fixtures.mjs';

async function session(t, notify) {
  const folder = await mkdtemp(join(tmpdir(), 'xpectrum-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const inputs = [join(folder, 'tone.wav'), join(folder, 'quiet.wav')];
  await Promise.all(inputs.map((f, i) => writeFile(f, wav(2, i ? 0.4 : 1))));
  const host = await openHost(inputs, notify);
  t.after(() => host.close());
  let id = 0;
  const rpc = (method, params = {}) => host.rpc({ jsonrpc: '2.0', id: ++id, method, params });
  const invoke = (name, args = {}) =>
    rpc('tools/call', { name: 'xpectrum_' + name, arguments: args }).then((r) => r.result);
  const call = async (name, args = {}) => {
    const result = await invoke(name, args);
    assert.ok(result && !result.isError, name + ': ' + result?.content?.[0]?.text.slice(0, 210));
    return result.structuredContent;
  };
  const fails = async (name, args, code) => {
    const result = await invoke(name, args);
    assert.ok(result.isError, name + ' should have failed');
    assert.equal(JSON.parse(result.content[0].text).error.code, code);
  };
  return { rpc, invoke, call, fails };
}
const rectangle = { type: 'rectangle', start: 0.25, end: 1, low: 250, high: 1150 };
test('MCP client sees all editor processors and can stage each without changing the source', async (t) => {
  const { rpc, call } = await session(t);
  const info = await rpc('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1.0' },
  });
  assert.equal(info.result.protocolVersion, '2025-11-25');
  const list = (await rpc('tools/list')).result.tools;
  assert.equal(new Set(list.map((t) => t.name)).size, list.length);
  const doc = JSON.parse(await readFile(new URL('../dist/openapi.json', import.meta.url)));
  for (const tool of list) {
    const path = doc.paths['/v1/' + tool.name.slice('xpectrum_'.length)].post;
    assert.deepEqual(path.requestBody.content['application/json'].schema, tool.inputSchema);
    assert.equal(path.operationId, tool.name);
    assert.equal(path['x-local-only'], true);
  }
  const s = await call('state');
  assert.equal(s.tracks.length, 2);
  await call('select', { regions: [rectangle] });
  const options = {
    eq: { bands: [{ type: 'bell', hz: 440, gain: -9 }] },
    mixing: { match: 'track', delay: 48 },
    clipper: { truePeak: true },
    pitch: { semitones: 1 },
    stretch: {
      pins: [
        { x: 0, y: 0 },
        { x: 0.5, y: 0.6 },
        { x: 1, y: 1 },
      ],
    },
    image: {
      bands: [
        { hz: 0, width: 0 },
        { hz: 150, width: 135 },
      ],
    },
    coloration: { formant: { on: true }, exciter: { on: true } },
    ambience: { source: s.tracks[1].id, threshold: -28 },
    systems: { model: 'AeroPods Pro 2' },
    microphone: { model: 'Neu U-87 Ai' },
    denoise: { learnSelection: true },
    stems: { model: 'lite', solo: [false, false, false, true] },
  };
  const listEffects = (await call('effects')).effects;
  assert.equal(listEffects.length, 27);
  for (const { kind } of listEffects) {
    await t.test(kind, async () => {
      const spec = await call('effects', { kind });
      assert.equal(spec.defaults.kind, kind);
      const p = await call('preview', { effect: { kind, ...options[kind] } });
      assert.equal(p.sourceRevision, s.revision);
      assert.ok(p.previewId && p.frames > 0 && p.sampleRate === 48000);
      const a = await call('measure', { previewId: p.previewId });
      assert.ok(a.samplePeakDbfs === null || Number.isFinite(a.samplePeakDbfs));
      assert.equal((await call('state')).revision, s.revision);
      await call('discard', { previewId: p.previewId });
    });
  }
});

test('A/B review, playback, exact commit, undo/redo, selections, chunked exports and input checks', async (t) => {
  const { call, rpc, invoke, fails } = await session(t);
  const s = await call('state');
  const original = await call('measure');
  await fails('gain', { gainDb: 6 }, 'INVALID_ARGUMENT');
  await fails('select', { regions: [{ ...rectangle, high: 25000 }] }, 'INVALID_ARGUMENT');
  await fails('preview', { effect: { kind: 'eq', bands: [{ type: 'bell', hz: -2 }] } }, 'INVALID_ARGUMENT');
  await fails('preview', { effect: { kind: 'normalize', unexpected: 2 } }, 'INVALID_ARGUMENT');
  await fails(
    'preview',
    {
      effect: {
        kind: 'stretch',
        pins: [
          { x: 0, y: 1 },
          { x: 1, y: 0 },
        ],
      },
    },
    'INVALID_ARGUMENT',
  );
  await fails('open', { files: [{ name: '../secret', base64: 'abcd' }] }, 'INVALID_ARGUMENT');
  await fails('open', { url: 'https://xpectrum.invalid/test.wav' }, 'INVALID_ARGUMENT');
  assert.equal((await rpc('tools/call', { name: 'constructor' })).error.code, -32602);
  await call('select', { regions: [rectangle] });
  const g = await call('gain', { gainDb: -12, channel: 'left', ifRevision: s.revision });
  const p = await call('measure', { previewId: g.previewId, start: 0.5, end: 0.8 });
  const ref = await call('measure', { start: 0.5, end: 0.8 });
  assert.ok(p.readings[0].rmsDbfs < ref.readings[0].rmsDbfs - 10);
  assert.equal(p.readings[1].rmsDbfs, ref.readings[1].rmsDbfs);
  const a = await invoke('audio', { previewId: g.previewId, start: 0.3, end: 0.45, depth: 32 });
  assert.equal(a.content[1].type, 'audio');
  assert.equal(Buffer.from(a.content[1].data, 'base64').toString('ascii', 0, 4), 'RIFF');
  const b = await invoke('graph', { previewId: g.previewId, selections: true });
  assert.equal(b.content[1].type, 'image');
  const png = Buffer.from(b.content[1].data, 'base64');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1120, 540]);
  const { uri } = b.structuredContent.resource;
  assert.equal((await rpc('resources/read', { uri })).result.contents[0].blob, b.content[1].data);
  assert.equal((await call('apply', { previewId: g.previewId })).revision, g.revision);
  await fails('apply', { previewId: g.previewId }, 'STALE_PREVIEW');
  await fails('gain', { ifRevision: s.revision, gainDb: 1 }, 'STALE_REVISION');
  const c = await invoke('audio', { start: 0.3, end: 0.45, depth: 32 });
  assert.equal(c.content[1].data, a.content[1].data);
  for (const version of ['original', 'previous'])
    assert.deepEqual((await call('measure', { version })).readings, original.readings);
  const undo = await call('history', { action: 'undo' });
  assert.equal(undo.selection.regions.length, 1);
  assert.equal(undo.revision, s.revision);
  assert.equal((await call('history', { action: 'redo' })).revision, g.revision);
  await call('history', { action: 'undo' });
  const discarded = await call('preview', { effect: { kind: 'fade', direction: 'out' } });
  await call('select', { action: 'invert' });
  await fails('apply', { previewId: discarded.previewId }, 'STALE_PREVIEW');
  await call('select', { action: 'clear' });
  const times = [
    { type: 'time', start: 0.25, end: 0.5 },
    { type: 'time', start: 1, end: 1.25 },
  ];
  await call('select', { regions: times });
  await call('transport', { action: 'seek', seconds: 0.27, volumeDb: -6, speed: 2, loop: true, keepPitch: false });
  const listen = await call('audio', { playback: true, start: 0.25, end: 0.75, inline: false });
  assert.equal(listen.playback.duration, 0.25);
  assert.equal(listen.playback.volumeDb, -6);
  const moved = await call('place', { mode: 'move', drop: 'replace', offsetSeconds: 1 });
  assert.equal(moved.duration, 2.25);
  await call('discard', { previewId: moved.previewId });
  const saved = await call('export', { format: 'wav', scope: 'time', channel: 'left', depth: 24 });
  assert.equal(saved.resource.size, 44 + 24000 * 3);
  assert.equal(saved.outputSeconds, 0.5);
  assert.equal(saved.outputChannels, 1);
  const bytes = await call('read', { id: saved.resource.id, length: 12 });
  assert.ok(!bytes.done && bytes.bytes === 12);
  assert.equal(Buffer.from(bytes.base64, 'base64').toString('ascii', 8, 12), 'WAVE');
  await call('release', { id: saved.resource.id });
  await fails('read', { id: saved.resource.id }, 'NOT_FOUND');
  await call('focus', { track: 1 });
  assert.equal((await call('state')).playback.volumeDb, 0);
  await call('focus', { track: 0 });
  assert.equal((await call('state')).playback.volumeDb, -6);
  const before = await call('analyze', { features: ['pitch', 'centroid', 'mfcc'], limit: 20 });
  assert.equal(before.series.mfcc[2].length, 13);
  const cached = await call('analyze', { features: ['pitch'], start: before.nextStart });
  assert.equal(cached.reused, true);
  assert.equal(cached.times[0], before.nextStart);
  const sample = await call('samples', { fftSize: 2048, buckets: 64, at: 1 });
  const left = sample.readings[0];
  assert.equal(left.min.length, 64);
  assert.ok(Math.abs(left.spectrumDbfs.indexOf(Math.max(...left.spectrumDbfs)) * sample.binHz - 440) < 13);
  const m = await call('meters', {
    meters: ['pitch', 'truePeak', 'correlation', 'spread', 'spectrum'],
    settings: { correlation: { mode: 'bands' } },
  });
  assert.ok(m.readings.bandCorrelation.length && m.readings.pitch.frequencies.length);
  const mix = await call('match', { mode: 'loudness', reference: 0 });
  assert.equal(mix.tracks.length, 2);
  const matches = await call('match', { mode: 'time', reference: 0 });
  assert.equal(matches.tracks.length, 2);
});

test('published entry, native tool registry, local fetch and workers run with no post-setup network', async (t) => {
  const { browser, requests, url } = await distribution(t);
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + '/agent/');
  const status = await page.evaluate(() => window.xpectrum.ready);
  assert.equal(status.offline, true);
  assert.ok(status.assets > 20);
  const setup = await page.evaluate(() => window.xpectrum.status);
  assert.equal(setup.phase, 'ready');
  assert.equal(setup.completed, status.assets);
  assert.equal(setup.bytes, status.bytes);
  assert.ok(requests.every((row) => row.startsWith('GET ')));
  requests.length = 0;
  const guide = await page.evaluate(async () => {
    const manifest = await fetch('/.well-known/xpectrum.json').then((r) => r.json());
    const text = await fetch(manifest.console.guide).then((r) => r.text());
    const steps = [manifest.console.state, ...manifest.console.discovery, ...manifest.console.workflow];
    const example = manifest.console.automation.example;
    const batch = await fetch(example).then((r) => r.text());
    return {
      steps,
      missing: steps.filter((step) => !text.includes(step)),
      path: manifest.console.guide,
      text,
      example,
      batch,
    };
  });
  assert.match(guide.path, /^\/assets\/console-guide-[a-f0-9]{16}\.txt$/);
  assert.equal(guide.text, await readFile(new URL('../dist/agent/console.txt', import.meta.url), 'utf8'));
  assert.equal(guide.text, await readFile(new URL('../docs/CONSOLE-AGENT.md', import.meta.url), 'utf8'));
  assert.match(guide.example, /^\/assets\/console-automation-[a-f0-9]{16}\.json$/);
  assert.equal(guide.batch, await readFile(new URL('../dist/agent/automation.json', import.meta.url), 'utf8'));
  assert.equal(guide.batch, await readFile(new URL('../docs/automation.json', import.meta.url), 'utf8'));
  assert.ok(guide.steps.includes('console_parameters'));
  assert.deepEqual(guide.missing, []);
  const media = wav().toString('base64');
  const report = await page.evaluate(async (base64) => {
    const api = window.xpectrum;
    const doc = await api.openapi();
    const tools = await api.tools();
    const initial = await api.fetch('/v1/state', { method: 'POST', body: '{}' }).then((r) => r.json());
    const bad = await api.fetch('https://external.invalid/v1/state', { method: 'POST', body: '{}' });
    const invalid = await api.fetch('/v1/open', { method: 'POST', body: '{"url":"file:///etc/hosts"}' });
    const result = await api
      .fetch('/v1/open', { method: 'POST', body: JSON.stringify({ files: [{ name: 'source.wav', base64 }] }) })
      .then((r) => r.json());
    const { previewId } = await api.call('preview', { effect: { kind: 'streaming' } });
    const clip = await api.call('audio', { previewId, start: 0.1, end: 0.2, inline: false });
    const response = await api.fetch('/v1/resources/' + clip.resource.id);
    const size = (await response.arrayBuffer()).byteLength;
    const resources = await api.resources();
    const isBlob = (await api.getBlob(clip.resource.id)) instanceof Blob;
    const model = document.modelContext;
    let native;
    if (model?.getTools && model?.executeTool) {
      const advertised = await model.getTools();
      const spec = advertised.find((t) => t.name === 'xpectrum_effects');
      const result = await model.executeTool(spec, { kind: 'phase' });
      native = JSON.parse(result).structuredContent.kind;
      const consoleState = advertised.find((t) => t.name === 'xpectrum_console_state');
      const snapshot = JSON.parse(await model.executeTool(consoleState, {})).structuredContent;
      if (snapshot.clips.length !== 1 || snapshot.tracks.length !== 2) throw Error('Native Console discovery failed');
    }
    return {
      version: doc.openapi,
      count: tools.length,
      sonify: tools.find((tool) => tool.name === 'xpectrum_sonify')?.name,
      sonifyOperation: doc.paths['/v1/sonify']?.post.operationId,
      initial,
      result,
      bad: bad.status,
      invalid: invalid.status,
      resources,
      isBlob,
      size,
      type: response.headers.get('Content-Type'),
      native,
    };
  }, media);
  assert.equal(report.version, '3.1.0');
  assert.equal(report.count, 43);
  assert.equal(report.sonify, 'xpectrum_sonify');
  assert.equal(report.sonifyOperation, report.sonify);
  assert.equal(report.initial.tracks.length, 0);
  assert.equal(report.result.tracks.length, 1);
  assert.ok(report.bad >= 400 && report.invalid >= 400);
  assert.equal(report.resources.length, 1);
  assert.ok(report.isBlob);
  assert.equal(report.type, 'audio/wav');
  assert.equal(report.size, 44 + 4800 * 4);
  if (status.webMCP.available) {
    assert.equal(status.webMCP.registered, report.count);
    if (report.native) assert.equal(report.native, 'phase');
  }
  assert.deepEqual(requests, []);
  await context.setOffline(true);
  const total = await page.evaluate(async () => {
    const api = window.xpectrum;
    const analysis = await api.call('analyze', { download: 'json', features: ['pitch', 'tempo'] });
    const eq = await api.call('preview', {
      effect: { kind: 'eq', phase: 'linear', bands: [{ type: 'bell', hz: 440, gain: -9 }] },
    });
    await api.call('apply', { previewId: eq.previewId });
    const file = await api.call('export', { format: 'mp3' });
    const sep = await api.call('separate', { model: 'lite', addTracks: ['vocals'] });
    return [analysis.analysisFrames, file.resource.size, sep.tracks.length];
  });
  assert.ok(total[0] === 100 && total[1] > 1000 && total[2] === 2);
  await page.reload();
  const reopened = await page.evaluate(async () => {
    const ready = await xpectrum.ready;
    const { tracks } = await xpectrum.call('state');
    return [ready.offline, tracks.length, (await xpectrum.resources()).length];
  });
  assert.deepEqual(reopened, [true, 0, 0]);
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
});

test('normal page stays lazy and ToolManager has strict local operations with abort support', async (t) => {
  const { browser, requests, url } = await distribution(t);
  const page = await browser.newPage();
  await page.route('https://fonts.**', (route) => route.fulfill({ body: '', contentType: 'text/css' }));
  await page.addInitScript(() => {
    const tools = new Map();
    Object.defineProperty(window, 'toolManager', {
      value: {
        registerTool(spec) {
          tools.set(spec.name, spec);
        },
        waitForToolsUntil(p) {
          window.registered = p;
        },
        tools,
      },
    });
  });
  await page.goto(url + '/studio/');
  const registered = await page.evaluate(async () => {
    await window.registered;
    return Array.from(window.toolManager.tools.keys());
  });
  assert.equal(registered.length, 43);
  assert.ok(registered.includes('xpectrum_sonify'));
  assert.ok(!requests.some((x) => x.endsWith('.bin') || x.includes('xpectrum-offline-')));
  const data = await page.evaluate(async (base64) => {
    const tools = window.toolManager.tools;
    const open = tools.get('xpectrum_open'),
      analyze = tools.get('xpectrum_analyze');
    const { revision } = await open.execute({ files: [{ name: 'test.wav', base64 }] }, {});
    const controller = new AbortController();
    const work = analyze.execute({}, { signal: controller.signal }).then(
      () => null,
      (e) => e.code,
    );
    controller.abort();
    const error = await work;
    const empty = await xpectrum.call('state');
    return {
      error,
      revision,
      same: empty.revision === revision,
      busy: empty.busy,
      writable: open.naturalLanguageProperties.annotations.consequentialHint,
      read: analyze.naturalLanguageProperties.annotations.readOnlyHint,
    };
  }, wav().toString('base64'));
  assert.ok(data.revision && data.same && !data.busy && data.writable && data.read);
  assert.equal(data.error, 'CANCELLED');
  await page.context().setOffline(true);
  requests.length = 0;
  const native = await page.evaluate(async () => {
    const tools = window.toolManager.tools;
    const state = tools.get('xpectrum_console_state');
    const edit = tools.get('xpectrum_console_edit');
    const direct = await state.execute({});
    const { previewId } = await edit.execute({
      ifConsoleRevision: direct.revision,
      operations: [
        { op: 'add', alias: 'lane', kind: 'instrument', instrument: 'synth' },
        {
          op: 'ride',
          track: '@lane',
          mode: 'touch',
          range: { start: 0, end: 1.25 },
          lanes: [
            {
              key: 'synth.cutoff',
              points: [
                { time: 0, value: 500 },
                { time: 1, value: 1500 },
              ],
            },
          ],
        },
      ],
    });
    const params = { track: '@lane', key: 'synth.cutoff', previewId, at: 0.25 };
    const reading = await xpectrum
      .fetch('/v1/console_parameters', { method: 'POST', body: JSON.stringify(params) })
      .then((r) => r.json());
    const proposal = await state.execute({ previewId });
    await tools.get('xpectrum_console_review').execute({ previewId, action: 'apply' });
    const committed = await state.execute({});
    await tools.get('xpectrum_console_history').execute({ action: 'undo' });
    const reverted = await state.execute({});
    const abilities = await tools.get('xpectrum_console_presets').execute({});
    const control = tools.get('xpectrum_console_transport');
    const armed = await control.execute({
      action: 'mode',
      modes: [
        { track: '#1', automationMode: 'touch' },
        { track: 'master', automationMode: 'latch' },
      ],
    });
    const spec = await xpectrum.openapi();
    spec.paths['/v1/console_parameters'].post.requestBody.content['application/json'].schema.properties.track.type =
      'array';
    const description = (await xpectrum.tools()).find((t) => t.name === 'xpectrum_console_parameters');
    description.outputSchema.required.length = 0;
    const second = (await xpectrum.tools()).find((t) => t.name === description.name);
    return {
      read: state.naturalLanguageProperties.annotations.readOnlyHint,
      armed: armed.modes.map((m) => m.automationMode),
      live:
        abilities.automation.actions.includes('begin') &&
        spec.paths['/v1/console_transport'].post.requestBody.content[
          'application/json'
        ].schema.properties.action.enum.includes('release'),
      write: edit.naturalLanguageProperties.annotations.consequentialHint,
      value: reading.controls[0].current,
      sizes: [direct, proposal, committed, reverted].map((s) => s.tracks.length),
      independent:
        second.inputSchema.properties.track.type === 'string' && second.outputSchema.required.includes('controls'),
    };
  });
  assert.deepEqual(native, {
    read: true,
    write: true,
    value: 750,
    sizes: [2, 3, 3, 2],
    independent: true,
    armed: ['touch', 'latch'],
    live: true,
  });
  assert.deepEqual(requests, []);
});

test('independent A/B copy, reusable effect defaults, validated editor selections and safeguarded closure', async (t) => {
  const { call, fails, invoke } = await session(t);
  const s = await call('state');
  const base = await call('measure');
  const lasso = {
    type: 'lasso',
    points: [
      { time: 0.6, hz: 200 },
      { time: 0.8, hz: 900 },
      { time: 1, hz: 110 },
    ],
  };
  const brush = { type: 'brush', points: [{ time: 1.2, hz: 1200 }], radiusSeconds: 0.05, radiusHz: 180 };
  const drawn = await call('select', { regions: [lasso, brush] });
  assert.equal(drawn.regions.length, 2);
  assert.ok(Math.abs(drawn.regions[1].start - 1.15) < 1e-5 && drawn.regions[1].end > 1.24);
  assert.equal((await call('state', { points: true })).selection.regions[0].points.length, 3);
  const plotted = await invoke('graph', { selections: true, width: 780, height: 420, scale: 'linear', high: 2000 });
  assert.equal(plotted.content[1].mimeType, 'image/png');
  await call('select', { action: 'clear' });
  const defaults = ['stretch', 'image', 'coloration', 'ambience', 'streaming'];
  for (const kind of defaults) {
    const { parameters, defaults: effect } = await call('effects', { kind });
    assert.ok(parameters.properties.kind);
    const prepared = await call('preview', { effect });
    assert.ok(prepared.previewId, kind);
    await call('discard', { previewId: prepared.previewId });
  }
  const preview = await call('preview', { effect: { kind: 'eq', matchTrack: 1 } });
  await fails('apply', { previewId: preview.previewId, copyName: '../test' }, 'INVALID_ARGUMENT');
  const change = await call('gain', { gainDb: -3, scope: 'all' });
  const copy = await call('apply', { previewId: change.previewId, copyName: 'New Mix' });
  assert.equal(copy.tracks.length, 3);
  assert.equal(copy.tracks[2].name, 'New Mix');
  assert.deepEqual(copy.comparison, [0, 2]);
  assert.equal(copy.revision, change.revision);
  assert.equal(copy.tracks[0].revision, s.revision);
  assert.deepEqual((await call('measure', { track: 0 })).readings, base.readings);
  assert.ok((await call('measure')).integratedLufs < base.integratedLufs - 2.9);
  await call('history', { action: 'undo' });
  assert.deepEqual((await call('measure')).readings, base.readings);
  const close = { track: copy.activeTrack, ifRevision: copy.revision };
  await fails('close', close, 'STALE_REVISION');
  await call('history', { action: 'redo' });
  await fails('close', close, 'HAS_EDITS');
  assert.equal((await call('close', { ...close, discardEdits: true })).tracks.length, 2);
  await fails('open', { files: [{ fromTrack: 0, audioTrack: 3 }] }, 'INVALID_ARGUMENT');
});

test('a fresh deployment reuses the cached model shards and opens the new shell offline', async (t) => {
  const { browser, requests, url, deploy } = await distribution(t);
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(url + '/agent/');
  const initial = await page.evaluate(() => window.xpectrum.ready);
  assert.equal(initial.offline, true);
  assert.ok(requests.some((r) => r.endsWith('.bin')));
  const worker = await page.evaluate(() => navigator.serviceWorker.controller.scriptURL);
  const second = 'ab114422cc779911';
  deploy(initial.build, second);
  requests.length = 0;
  await page.reload();
  const updated = await page.evaluate(() => window.xpectrum.ready);
  assert.equal(updated.offline, true);
  assert.equal(updated.build, second);
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL), worker);
  assert.ok(!requests.some((r) => r.endsWith('.bin')), 'downloaded unchanged model data');
  await context.setOffline(true);
  await page.reload();
  const cached = await page.evaluate(() => window.xpectrum.ready);
  assert.equal(cached.build, second);
  await page.goto(url + '/studio/');
  const studio = await page.evaluate(() => window.xpectrum.ready);
  assert.equal(studio.build, second);
  assert.equal(studio.offline, true);
  assert.ok(await page.evaluate(() => crossOriginIsolated));
});

test('fingerprinting verifies its staged output and keeps the private identity out of all replies', async (t) => {
  const { call } = await session(t);
  await call('open', { files: [{ name: 'Fingerprint test.wav', base64: wav(26, 1, 44100).toString('base64') }] });
  const p = await call('fingerprint', { action: 'embed', payload: 'Mix 123', redundancy: 12, strength: 90 });
  assert.match(p.report.detectorToken, /^xwm-pub1\./);
  const detected = await call('fingerprint', {
    action: 'detect',
    previewId: p.previewId,
    detectorToken: p.report.detectorToken,
  });
  assert.equal(detected.payload, 'Mix 123');
  assert.equal(detected.validAuth, true);
  const committed = await call('apply', { previewId: p.previewId });
  assert.equal(committed.revision, p.revision);
  assert.ok(!JSON.stringify([p, detected, committed]).includes('xwm-sk1.'));
});

// A 19.6875 kHz bin can fall between the nearest mel rows on a long stereo
// overview. Use synthetic PCM only. Never send the high tone to a device.
test('a long stereo overview retains narrow high frequencies at the measured level', async (t) => {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage();
  await page.goto(url + '/agent/');
  await page.evaluate(() => window.xpectrum.ready);
  const block = wav(256 / 48000);
  const n = 48000 * 91;
  block.writeUInt32LE(36 + 4 * n, 4);
  block.writeUInt32LE(4 * n, 40);
  for (let i = 0; i < 256; i++) {
    const value = Math.round(16384 * Math.sin((2 * Math.PI * i * 105) / 256));
    block.writeInt16LE(value, 44 + i * 4);
    block.writeInt16LE(value, 46 + i * 4);
  }
  const metrics = await page.evaluate(
    async ({ header, cycle, frames }) => {
      const body = new Uint8Array(4 * frames);
      for (let i = 0; i < body.length; i += cycle.length) body.set(cycle.slice(0, body.length - i), i);
      const file = new File([new Uint8Array(header), body], 'high-band.wav');
      await xpectrum.open(file);
      const s = await xpectrum.call('samples', { at: 12, buckets: 1, fftSize: 2048 });
      const a = s.readings[0].spectrumDbfs;
      const peak = Math.max(...a);
      const frequency = s.binHz * a.indexOf(peak);
      const result = await xpectrum.call('graph', {
        view: 'spectrogram',
        scale: 'linear',
        floorDb: -80,
        inline: false,
      });
      const image = await createImageBitmap(await xpectrum.getBlob(result.resource.id));
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      image.close();
      // In both 236px rows the expected line falls about 42px below Nyquist.
      const line = [32, 276].map((top) => {
        const red = ctx.getImageData(560, top + 39, 1, 7).data;
        return Math.min(...Array.from(red).filter((_, i) => i % 4 === 0));
      });
      return { frequency, peak, line };
    },
    { header: [...block.subarray(0, 44)], cycle: [...block.subarray(44)], frames: n },
  );
  assert.equal(metrics.frequency, 19687.5);
  assert.ok(Math.abs(metrics.peak + 6.0206) < 0.01);
  // At -6 dBFS on a -80 to 0 dB scale, red should be around 19/255.
  for (const red of metrics.line) assert.ok(Math.abs(red - 19) < 3, JSON.stringify(metrics));
});

test('the stdio bridge delivers progress in order before completing each request', async (t) => {
  const events = [];
  const { rpc } = await session(t, async (message) => {
    // Simulate a slow bridge. A client discards its token on receipt of the reply.
    if (!message.params.progress) await new Promise((done) => setTimeout(done, 25));
    events.push([message.params.progressToken, message.params.progress]);
  });
  for (const token of [0, 'second']) {
    const { result } = await rpc('tools/call', {
      name: 'xpectrum_select',
      arguments: { regions: [rectangle] },
      _meta: { progressToken: token },
    });
    assert.ok(!result.isError);
    assert.deepEqual(events.splice(0), [
      [token, 0],
      [token, 1],
    ]);
  }
});

test('MCP progress tokens, busy responses and cancellation leave the audio unchanged', async (t) => {
  const { browser, url } = await distribution(t);
  const page = await browser.newPage();
  await page.goto(url + '/agent/');
  const result = await page.evaluate(async (base64) => {
    const api = window.xpectrum;
    const original = await api.call('open', { files: [{ name: 'long.wav', base64 }] });
    const messages = [];
    const rpc = (request) => api.rpc({ jsonrpc: '2.0', ...request }, (event) => messages.push(event.params));
    const work = rpc({
      id: 19,
      method: 'tools/call',
      params: {
        name: 'xpectrum_preview',
        arguments: { effect: { kind: 'pitch', semitones: 5 } },
        _meta: { progressToken: 'p' },
      },
    });
    const active = await api.call('state');
    const blocked = await api.call('select', { action: 'clear' }).then(
      () => null,
      (e) => e.code,
    );
    await rpc({ method: 'notifications/cancelled', params: { requestId: 19 } });
    const { result: cancelled } = await work;
    const after = await api.call('state');
    await rpc({
      id: 20,
      method: 'tools/call',
      params: { name: 'xpectrum_measure', arguments: {}, _meta: { progressToken: 52 } },
    });
    return {
      messages,
      blocked,
      active: active.job?.name,
      clean: !after.busy && !after.preview && after.revision === original.revision,
      error: cancelled.isError ? JSON.parse(cancelled.content[0].text).error.code : null,
    };
  }, wav(4).toString('base64'));
  assert.equal(result.active, 'preview');
  assert.equal(result.blocked, 'BUSY');
  assert.equal(result.error, 'CANCELLED');
  assert.equal(result.clean, true);
  assert.ok(result.messages.some((m) => m.progressToken === 'p'));
  const steps = result.messages.filter((m) => m.progressToken === 52).map((m) => m.progress);
  assert.equal(steps[0], 0);
  assert.equal(steps.at(-1), 1);
  assert.ok(steps.every((v, i) => !i || v > steps[i - 1]));
});
