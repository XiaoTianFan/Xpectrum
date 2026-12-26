import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspace, wav } from './agent-fixtures.mjs';
import { filmFixtures } from './console-film-fixture.mjs';

const edit = (...operations) => ({ mode: 'apply', operations });
const move = (track, key, value) => ({ track, values: [{ key, value }] });
const pt = (time, value) => ({ time, value });
const close = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) < eps, a + ' vs ' + b);
// waitForFunction treats a pending promise as truthy. Wait for the
// audio clock itself before sampling a held gesture or its return.
const time = (page, value) =>
  page.evaluate(async (goal) => {
    const deadline = performance.now() + 6000;
    const channels = [{ track: 'master', keys: [] }];
    do {
      const { transport } = await xpectrum.call('console_monitor', { channels });
      if (transport.clock?.time >= goal) return;
      await new Promise((resolve) => setTimeout(resolve, 12));
    } while (performance.now() < deadline);
    throw Error('Playback did not reach ' + goal + ' s');
  }, value);

test('project-time passes stage Touch, Latch and Write, preserve the original and behave like one undoable pass', async (t) => {
  const { call, file, fail, ok } = await workspace(t);
  await file();
  const base = await call(
    'console_edit',
    edit(
      { op: 'channel', track: '#1', gain: -3 },
      { op: 'automation', track: 'master', key: 'pan', points: [pt(0, 0), pt(2, 80)] },
      { op: 'automation', track: 'master', key: 'invert', points: [pt(0, false), pt(1, true)] },
      { op: 'automation', track: 'master', key: 'invert', mode: 'disable' },
    ),
  );
  const range = { start: 0.5, end: 1.5 };
  const touch = {
    op: 'ride',
    mode: 'touch',
    track: '#1',
    range,
    lanes: [
      { key: 'gain', points: [pt(0.5, -4), pt(0.7, -4), pt(1.1, -12)], releaseAt: 1.2 },
      { key: 'mute', points: [pt(0.5, false), pt(0.6, true), pt(0.7, false)] },
    ],
  };
  const write = { op: 'ride', mode: 'write', track: 'master', range, lanes: [] };
  await fail('console_edit', edit(touch, write));
  await fail('console_edit', edit({ ...touch, lanes: [touch.lanes[0], touch.lanes[0]] }));
  await fail('console_edit', edit({ ...touch, lanes: [{ key: 'pan', points: [pt(1, 0), pt(0.9, -2)] }] }));
  await fail('console_edit', edit({ ...touch, lanes: [{ key: 'pan', points: [pt(1, 0)], releaseAt: 0.9 }] }));
  await fail('console_edit', edit({ ...write, allowWrite: true, lanes: [{ key: 'invert', points: [pt(0.5, true)] }] }));
  assert.equal((await call('console_state')).revision, base.revision);
  const p = await call('console_edit', {
    ifConsoleRevision: base.revision,
    operations: [touch, { ...write, allowWrite: true }],
  });
  const { previewId } = p;
  assert.ok(previewId);
  assert.deepEqual(p.results[1].keys, ['pan']);
  const get = async (at, track = '#1', key = 'gain', opts = { previewId }) =>
    (await call('console_parameters', { ...opts, track, key, at })).controls[0];
  close((await get(0.1)).current, -3);
  close((await get(0.6)).current, -4);
  close((await get(0.9)).current, -8);
  close((await get(1.15)).current, -12);
  close((await get(1.26)).current, -7.5);
  close((await get(1.4)).current, -3);
  close((await get(0.65, '#1', 'mute')).current, 1);
  close((await get(1, 'master', 'pan')).current, 20);
  close((await get(1.8, 'master', 'pan')).current, 72);
  assert.equal((await get(1, 'master', 'invert')).automation, 'disabled');
  close((await get(0.9, '#1', 'gain', {})).current, -3);
  await fail('console_parameters', { track: '#1', includePending: true, previewId });
  const excerpt = { track: '#1', kind: 'levels', range: { start: 1.1, end: 1.19 } };
  const before = await call('console_render', excerpt);
  const after = await call('console_render', { ...excerpt, previewId });
  close(after.samplePeakDbfs - before.samplePeakDbfs, -9, 0.02);
  const applied = await call('console_review', { previewId, action: 'apply', ifConsoleRevision: base.revision });
  close((await get(0.9, '#1', 'gain', {})).current, -8);
  await call('console_history', { action: 'undo', ifConsoleRevision: applied.revision });
  close((await get(0.9, '#1', 'gain', {})).current, -3);
  const latch = { ...touch, mode: 'latch', lanes: [{ key: 'gain', shape: 'hold', points: [pt(0.5, -6), pt(1, -12)] }] };
  await call('console_edit', edit(latch));
  close((await get(0.9, '#1', 'gain', {})).current, -6);
  close((await get(1.4, '#1', 'gain', {})).current, -12);
  close((await get(1.6, '#1', 'gain', {})).current, -3);
  await call(
    'console_edit',
    edit({
      ...write,
      allowWrite: true,
      lanes: [
        { key: 'pan', points: [pt(1, -40), pt(1.4, 0)] },
        { key: 'mute', points: [pt(0.5, false), pt(1.5, true)] },
      ],
    }),
  );
  close((await get(0.9, 'master', 'pan', {})).current, 20);
  close((await get(1.2, 'master', 'pan', {})).current, -20);
  close((await get(1.6, 'master', 'mute', {})).current, 0);
  ok();
});

test('live gestures share a clock, preserve held and pending controls, obey mode and playback guards and commit together', async (t) => {
  const { page, call, fail, ok } = await workspace(t);
  await call('open', { files: [{ name: 'live.wav', base64: wav(30, 0.2, 12000).toString('base64') }] });
  const act = (action, a = {}) => call('console_transport', { action, ...a });
  const mode = (track, automationMode) => ({ track, automationMode });
  await fail(
    'console_transport',
    { action: 'mode', modes: [mode('#1', 'touch'), mode('missing', 'latch')] },
    'NOT_FOUND',
  );
  assert.deepEqual(
    (await call('console_state')).tracks.map((t) => t.automationMode),
    ['read', 'read'],
  );
  await act('mode', { modes: [mode('#1', 'touch'), mode('master', 'latch')] });
  await act('pauseMode', { pauseMode: 'return' });
  const play = await act('play', { at: 0.5 });
  const id = play.transport.playbackId;
  assert.ok(id);
  await time(page, 0.6);
  await fail('console_transport', { action: 'mode', ...mode('master', 'write') });
  const moves = [move('#1', 'gain', -6), move('master', 'pan', 10)];
  await fail('console_transport', { action: 'begin', moves: [moves[0], move('master', 'pan', 200)] });
  assert.equal((await call('console_state')).transport.automationPending, false);
  const start = await act('begin', { moves, ifPlaybackId: id });
  assert.equal(start.holding, true);
  const gestureId = start.gestureId;
  await fail('console_transport', { action: 'adjust', ...moves[0] }, 'BUSY');
  await fail('console_transport', { action: 'move', gestureId, ...move('#1', 'pan', 10) });
  await time(page, start.recordedAt.time + 0.08);
  const adjusted = await act('move', { gestureId, moves: [move('#1', 'gain', -17), move('master', 'pan', -60)] });
  await time(page, adjusted.recordedAt.time + 0.11);
  const state = await call('console_state');
  assert.deepEqual(
    state.tracks.map((t) => t.pendingLanes),
    [['gain'], ['pan']],
  );
  assert.deepEqual(
    state.tracks.map((t) => t.writing),
    [['gain'], ['pan']],
  );
  assert.equal(state.revision, play.revision);
  const channels = [
    { track: '#1', keys: ['gain'] },
    { track: 'master', keys: ['pan'] },
  ];
  const liveRead = await call('console_monitor', { ifPlaybackId: id, channels });
  assert.equal(liveRead.at, liveRead.transport.clock.time);
  assert.equal(liveRead.gestures[0].gestureId, gestureId);
  assert.deepEqual(
    liveRead.channels.map((c) => c.controls[0].current),
    [-17, -60],
  );
  assert.ok(liveRead.channels.every((c) => c.controls[0].pending && c.controls[0].heldBy === 'self'));
  assert.deepEqual(
    (await call('console_monitor', { channels: [{ track: 'master', keys: [] }] })).channels[0].controls,
    [],
  );
  await fail('console_monitor', { channels: [...channels, channels[0]] });
  await fail('console_monitor', { channels: [{ track: 'master', keys: ['missing'] }] }, 'INVALID_ARGUMENT');
  const get = (extra = {}) => call('console_parameters', { track: '#1', key: 'gain', ...extra });
  const saved = await get();
  assert.equal(saved.total, 0);
  assert.equal(saved.controls[0].liveValue, -17);
  const part = await get({ includePending: true, at: adjusted.recordedAt.time + 0.04 });
  assert.ok(part.points.some((p) => p.time === start.recordedAt.time && p.value === -6));
  close(part.controls[0].current, -17);
  const batch = await call('console_parameters', { track: '#1', keys: ['pan', 'gain'], automatedOnly: true });
  assert.deepEqual(
    batch.controls.map((x) => x.key),
    ['gain'],
  );
  // Capture the pass while another gesture message arrives. The audio
  // renderer must use a frozen project and never lock a live fader.
  const range = { start: adjusted.recordedAt.time + 0.015, end: adjusted.recordedAt.time + 0.08 };
  const windowed = { kind: 'levels', track: '#1', range };
  const unchanged = await call('console_render', windowed);
  const [pendingRender, continued] = await page.evaluate(
    ([settings, gesture]) =>
      Promise.all([
        xpectrum.call('console_render', { ...settings, includePending: true }),
        xpectrum.call('console_transport', gesture),
      ]),
    [windowed, { action: 'move', gestureId, ifPlaybackId: id, ...move('#1', 'gain', -14) }],
  );
  assert.ok(pendingRender.capturedAt.time >= part.capturedAt.time);
  assert.ok(continued.recordedAt.time >= pendingRender.capturedAt.time);
  close(unchanged.samplePeakDbfs - pendingRender.samplePeakDbfs, 17, 0.02);
  close((await get()).controls[0].liveValue, -14);
  await fail('console_export', { format: 'xpectrum' }, 'BUSY');
  await fail('console_render', { includePending: true, automation: false, kind: 'levels' });
  const end = await act('release', { gestureId, ...move('#1', 'gain', -12) });
  assert.equal(end.holding, false);
  await fail('console_transport', { action: 'move', gestureId, ...moves[0] }, 'STALE_GESTURE');
  const live = await call('console_state');
  assert.deepEqual(
    live.tracks.map((t) => t.writing),
    [[], ['pan']],
  );
  await time(page, end.recordedAt.time + 0.15);
  await time(page, 0.9);
  const published = await call('console_monitor', { ifPlaybackId: id });
  assert.equal(published.gestures.length, 0);
  const peak = published.channels.find((c) => c.track === 'master').peak;
  assert.ok(peak.left > 0);
  close(peak.leftDbfs, 20 * Math.log10(peak.left));
  const pause = await act('pause', { ifPlaybackId: id });
  await fail('console_monitor', { ifPlaybackId: id }, 'STALE_PLAYBACK');
  close(pause.transport.seconds, 0.5, 0.002);
  assert.equal(pause.transport.pauseMode, 'return');
  const gain = await get();
  const pan = await call('console_parameters', { track: 'master', key: 'pan' });
  for (const at of [start, adjusted])
    for (const lane of [gain, pan])
      assert.ok(
        lane.points.some((p) => p.time === at.recordedAt.time),
        JSON.stringify(lane.points),
      );
  close((await get({ at: end.recordedAt.time + 0.14 })).controls[0].current, 0);
  assert.equal((await call('console_state')).history.undo, 'Record automation');
  await call('console_history', { action: 'undo' });
  assert.equal((await get()).total, 0);
  assert.equal((await call('console_parameters', { track: 'master', key: 'pan' })).total, 0);
  await call('console_history', { action: 'redo' });
  assert.deepEqual((await get()).points, gain.points);
  await act('play');
  await fail('console_transport', { action: 'pause', ifPlaybackId: id }, 'STALE_PLAYBACK');
  await act('mode', { ...mode('master', 'write'), allowWrite: true });
  await act('stop');
  assert.equal((await call('console_state')).tracks.at(-1).automationMode, 'read');
  ok();
});

test('an offline agent inspects, draws, adjusts and erases individual points without replacing neighboring points', async (t) => {
  const { call, file, fail, ok } = await workspace(t);
  await file();
  const track = '#1',
    key = 'pan',
    lane = { op: 'automation', track, key };
  await call('console_edit', edit({ ...lane, points: [pt(0, 8), pt(0.2, 15), pt(0.3, 0), pt(0.4, -5), pt(1, 90)] }));
  const original = await call('console_parameters', { track, key });
  const stroke = await call('console_edit', {
    operations: [
      { ...lane, mode: 'draw', points: [pt(0.2, -10), pt(0.4, 10)] },
      { ...lane, mode: 'shift', time: 0.2, seconds: 0.05, amount: 3 },
      { ...lane, mode: 'erase', time: 0.4 },
    ],
  });
  const target = { track, key, previewId: stroke.previewId };
  assert.deepEqual((await call('console_parameters', target)).points, [pt(0, 8), pt(0.25, -7), pt(1, 90)]);
  const page = await call('console_parameters', { ...target, range: { start: 0.25, end: 1 }, offset: 1, limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.controls[0].count, 3);
  assert.deepEqual(page.points, [pt(1, 90)]);
  await fail('console_edit', edit({ ...lane, time: 0, range: { start: 0, end: 1 }, mode: 'erase' }));
  await fail('console_edit', edit({ ...lane, time: 0.30001, mode: 'erase' }));
  await fail('console_parameters', { track, key, keys: [key] });
  assert.deepEqual((await call('console_parameters', { track, key })).points, original.points);
  await call('console_review', { action: 'discard', previewId: stroke.previewId });
  ok();
});

test('keyboard, layout, instrument preview, sample phrase and performance data are accessible through the same offline interface', async (t) => {
  const { page, call, fail, ok } = await workspace(t);
  const { phrase, automation } = await call('console_presets');
  assert.equal(phrase.orders.pulse, 'Euclidean');
  assert.equal(automation.touchReturnSeconds, 0.12);
  const kit = { op: 'add', kind: 'instrument', instrument: 'sampler', sample: 'break', alias: 'pads' };
  const s = await call(
    'console_edit',
    edit(
      kit,
      { op: 'add', kind: 'instrument', alias: 'synth' },
      { op: 'sample', track: '@pads', mode: 'slices', slice: { method: 'equal', count: 6 } },
    ),
  );
  const { pads: track, synth } = s.aliases;
  const view = await call('console_view', {
    track,
    keys: true,
    layout: 'both',
    pane: 'inserts',
    railWidth: 210,
    keysHeight: 98,
    rowHeight: 100,
    timelineRatio: 0.42,
    keyboard: { velocity: 108, typing: false, sustain: true, padPage: 0 },
  });
  assert.equal(view.focus.keyboard.velocity, 108);
  assert.equal(view.focus.keyboard.typing, false);
  assert.equal(view.focus.rowHeight, 100);
  assert.equal(view.focus.keysHeight, 98);
  assert.equal(view.focus.railWidth, 210);
  assert.equal(view.focus.timelineRatio, 0.42);
  await page.getByRole('group', { name: 'Slice pads' }).waitFor({ timeout: 3500 });
  const names = await page.locator('.midi-key-tools button[aria-pressed=true]').allTextContents();
  assert.ok(names.includes('Sustain'));
  const preset = { op: 'phrase', track, target: 'sequence', order: 'pulse', count: 8, fill: 3, repeats: 1, seed: 99 };
  await fail('console_edit', edit({ ...preset, fill: 10 }));
  await fail('console_edit', edit({ ...preset, track: synth }));
  const p = await call('console_edit', { operations: [preset, { op: 'phrase', track, target: 'original', start: 1 }] });
  const rolled = await call('console_notes', { track, previewId: p.previewId });
  assert.equal(rolled.total, 6);
  assert.equal(rolled.notes[0].start, 1);
  assert.equal((await call('console_notes', { track, previewId: p.previewId, performed: true })).total, 9);
  assert.equal((await call('console_notes', { track })).total, 0);
  const args = { action: 'keys', track, keys: [{ pad: 3, velocity: 78 }], duration: 1 };
  const played = await call('console_transport', args);
  assert.equal(played.keys.length, 1);
  assert.equal(played.keys[0].pad, 3);
  assert.equal(typeof played.keys[0].pitch, 'number');
  await fail('console_transport', { ...args, keys: [{ velocity: 40 }] });
  await fail('console_transport', { ...args, keys: [{ pitch: 60, pad: 7 }] });
  await call('console_transport', { action: 'keys', track, keys: [] });
  assert.deepEqual((await call('console_monitor')).auditions, []);
  await call('console_view', {
    track: synth,
    pane: 'mixer',
    keys: true,
    keyboard: { keyPosition: 38.5, sustain: false, bend: 0.21, modulation: 93 },
  });
  const details = await call('console_state');
  assert.equal(details.focus.keyboard.sustain, false);
  assert.equal(details.focus.keyboard.keyPosition, 38.5);
  assert.equal(details.focus.keyboard.modulation, 93);
  close(details.focus.keyboard.bend, 0.21);
  const audition = await call('console_transport', {
    track: synth,
    action: 'keys',
    keys: [{ pitch: 60 }, { pitch: 64 }],
    duration: 5,
  });
  assert.equal(audition.keys[0].velocity, 108);
  const expr = { action: 'expression', track: synth, auditionId: audition.auditionId, bend: -1.5, modulation: 41 };
  await fail('console_transport', { ...expr, auditionId: played.auditionId }, 'STALE_AUDITION');
  await call('console_transport', expr);
  const playedNow = (await call('console_monitor')).auditions;
  assert.equal(playedNow.length, 1);
  assert.equal(playedNow[0].modulation, 41);
  close(playedNow[0].bend, -1.5);
  close((await call('console_state')).focus.keyboard.bend, 0.21);
  await call('console_transport', { track: synth, action: 'keys', keys: [], auditionId: audition.auditionId });
  await fail('console_transport', expr, 'STALE_AUDITION');
  await call('console_view', { track: synth, keyboard: { bend: 0, modulation: 0 } });
  assert.equal(details.revision, s.revision);
  const probe = [{ pitch: 60, velocity: 92, start: 0.05, duration: 0.16 }];
  const rendered = await call('console_render', { track: synth, probe, kind: 'levels', range: { start: 0, end: 0.3 } });
  assert.ok(rendered.samplePeakDbfs > -80, JSON.stringify(rendered));
  assert.equal(rendered.probe, true);
  const audio = await call('console_render', {
    previewId: p.previewId,
    track,
    probe: [{ ...probe[0], pitch: 36 }],
    kind: 'audio',
    inline: false,
    range: { start: 0, end: 0.3 },
  });
  assert.ok(audio.resource.size > 1000);
  assert.equal((await call('console_notes', { track: synth })).total, 0);
  assert.equal((await call('console_notes', { track, previewId: p.previewId })).total, 6);
  assert.equal((await call('console_state')).revision, s.revision);
  await call('console_review', { action: 'apply', previewId: p.previewId });
  const meters = await call('console_view', { view: 'meters', monitorTrack: track });
  assert.equal(meters.focus.monitorTrack, track);
  assert.equal(meters.focus.consoleMeters, true);
  ok();
});

test('local pointer takes over a held fader without waiting for the client or releasing the local gesture', async (t) => {
  const { page, call, fail, ok } = await workspace(t);
  await call('open', { files: [{ name: 'take.wav', base64: wav(20, 0.15, 12000).toString('base64') }] });
  await call('console_view', { pane: 'mixer', layout: 'mixer' });
  const fader = page.getByLabel('Fader Master', { exact: true });
  await fader.scrollIntoViewIfNeeded({ timeout: 6000 });
  const r = await fader.boundingBox();
  const act = (action, a = {}) => call('console_transport', { action, ...a });
  await act('mode', { modes: ['master', '#1'].map((track) => ({ track, automationMode: 'touch' })) });
  await act('play');
  await time(page, 0.2);
  const moves = [move('master', 'gain', -3), move('#1', 'pan', 14)];
  const { gestureId } = await act('begin', { moves });
  await page.mouse.move(r.x + r.width / 2, r.y + r.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2, r.y + r.height * 0.82, { steps: 5 });
  const state = await call('console_state');
  assert.deepEqual(
    state.tracks.map((t) => t.writing),
    [[], ['gain']],
  );
  await fail('console_transport', { action: 'move', gestureId, moves }, 'STALE_GESTURE');
  const master = (await call('console_parameters', { track: 'master', key: 'gain' })).controls[0];
  assert.equal(master.writing, true);
  assert.ok(master.liveValue < -10, JSON.stringify(master));
  await page.mouse.up();
  const other = await act('begin', { moves });
  await act('mode', { track: '#1', automationMode: 'read' });
  await fail('console_transport', { action: 'release', gestureId: other.gestureId }, 'STALE_GESTURE');
  assert.deepEqual(
    (await call('console_state')).tracks.map((t) => t.writing),
    [[], []],
  );
  await act('pause');
  assert.equal((await call('console_state')).history.undo, 'Record automation');
  ok();
});

test('agent can focus and edit clips, exact points, markers, timeline range and two independent picture lanes', async (t) => {
  const { page, call, fail, ok } = await workspace(t);
  const { one, two } = await filmFixtures(page);
  await call('open', { files: [one, two].map((f) => ({ name: f.name, base64: f.buffer.toString('base64') })) });
  const before = await call('console_state');
  assert.equal(before.timeline.videos.length, 2);
  const ids = before.clips.map((c) => c.id);
  const track = before.clips[0].track;
  const source = before.timeline.videos[1].source;
  const change = await call(
    'console_edit',
    edit(
      { op: 'project', range: { start: 0.3, end: 1.1 } },
      { op: 'marker', name: 'Cue', time: 0.5 },
      { op: 'video', source, enabled: true, heightScale: 1.45 },
      { op: 'move', track: source, near: track, after: true },
      { op: 'automation', track, key: 'pan', points: [pt(0, 0), pt(1, 4)] },
    ),
  );
  const marker = change.results[1].id;
  const applied = await call('console_edit', edit({ op: 'marker', id: marker, name: 'Moved', time: 0.7 }));
  const updated = await call('console_state');
  assert.equal(updated.timeline.markers[0].id, marker);
  close(updated.timeline.markers[0].time, 0.7);
  assert.equal(updated.timeline.order[updated.timeline.order.indexOf(track) + 1], source);
  assert.equal(updated.timeline.videos.find((v) => v.source === source).heightScale, 1.45);
  assert.deepEqual(
    updated.timeline.videos.filter((v) => v.enabled).map((v) => v.source),
    [source],
  );
  const view = async (a) => (await call('console_view', a)).focus;
  const selection = await view({ clips: ids, multiple: true });
  assert.deepEqual(selection.clipIds, ids);
  assert.ok(selection.multiple);
  await page.locator('[data-video-lane="' + source + '"][data-video-enabled="true"]').waitFor({ timeout: 4500 });
  await fail('console_view', { clips: [ids[0], ids[0]] });
  await fail('console_view', { track, lane: 'pan', points: { start: 0.2, end: 0.2 } });
  const point = await view({ track, lane: 'pan', points: { start: 0, end: 0 } });
  assert.equal(point.points.start, 0);
  assert.equal(point.points.end, 0);
  const stretch = await view({ clip: ids[0], trackMode: 'stretch', stretchTool: 'pencil' });
  assert.equal(stretch.stretchClip, ids[0]);
  assert.equal(stretch.stretchTool, 'pencil');
  const clear = await view({ trackMode: 'arrange', clearSelection: true, multiple: false });
  assert.equal(clear.points, undefined);
  assert.equal(clear.multiple, false);
  assert.deepEqual(clear.clipIds, []);
  for (const [panel, arg, name] of [
    ['clip', { clip: ids[0] }, 'Clip settings'],
    ['range', {}, 'Time range'],
    ['marker', { marker }, 'Marker'],
  ]) {
    const shown = await view({ panel, ...arg });
    assert.equal(shown.panel, panel);
    const dialog = page.getByRole('dialog', { name, exact: true });
    await dialog.waitFor({ timeout: 4500 });
    if (panel === 'marker') assert.equal(shown.marker, marker);
    if (panel === 'clip') assert.equal(shown.clip, ids[0]);
    assert.equal((await view({ panel: 'close' })).panel, undefined);
    await dialog.waitFor({ state: 'hidden', timeout: 4500 });
  }
  assert.equal((await call('console_state')).revision, applied.revision);
  await call('console_history', { action: 'undo' });
  await call('console_history', { action: 'undo' });
  assert.deepEqual((await call('console_state')).timeline, before.timeline);
  ok();
});

test('native WebMCP, local fetch and the page share one proposal, live gesture and undo history', async (t) => {
  const { page, call, ok } = await workspace(t);
  if (!(await page.evaluate(() => !!(document.modelContext?.getTools && document.modelContext.executeTool))))
    return t.skip('Browser does not offer the WebMCP test registry.');
  await call('open', { files: [{ name: 'linked.wav', base64: wav(15, 0.2, 12000).toString('base64') }] });
  const result = await page.evaluate(async () => {
    const model = document.modelContext;
    const advertised = await model.getTools();
    const native = async (name, params = {}) => {
      const tool = advertised.find((t) => t.name === 'xpectrum_' + name);
      if (!tool) throw Error('Missing ' + name);
      const r = JSON.parse(await model.executeTool(tool, params));
      if (r.isError || !r.structuredContent) throw Error(name + ' failed');
      return r.structuredContent;
    };
    const post = (name, args) => xpectrum.fetch('/v1/' + name, { method: 'POST', body: JSON.stringify(args) });
    const state = await native('console_state');
    const manifest = await (await fetch('/.well-known/xpectrum.json')).json();
    const example = await (await fetch(manifest.console.automation.example)).json();
    const proposal = await native('console_edit', {
      ...example.find((step) => step.tool === 'console_edit').args,
      ifConsoleRevision: state.revision,
    });
    const query = { track: 'master', key: 'gain', at: 1.4 };
    const at = await (await post('console_parameters', { ...query, previewId: proposal.previewId })).json();
    await native('console_review', { action: 'apply', previewId: proposal.previewId });
    if (!(await post('console_history', { action: 'undo' })).ok) throw Error('Undo failed');
    const after = await native('console_parameters', query);

    const control = (action, params) => native('console_transport', { action, ...params });
    await control('mode', { track: 'master', automationMode: 'touch' });
    const { transport } = await control('play', { at: 0.1 });
    const fresh = { ifPlaybackId: transport.playbackId };
    const { gestureId } = await control('begin', { ...fresh, track: 'master', values: [{ key: 'gain', value: -1 }] });
    const move = await post('console_transport', {
      ...fresh,
      action: 'move',
      gestureId,
      track: 'master',
      values: [{ key: 'gain', value: -9 }],
    });
    const live = await native('console_monitor', { ...fresh, channels: [{ track: 'master', keys: ['gain'] }] });
    await xpectrum.call('console_transport', { ...fresh, action: 'release', gestureId });
    await control('pause', fresh);
    const stale = await post('console_transport', { ...fresh, action: 'release', gestureId });
    const end = await native('console_state');
    return {
      proposalDb: at.controls[0].current,
      afterUndo: after.controls[0].current,
      moved: move.ok,
      live: live.channels[0].controls[0],
      stale: stale.status,
      undo: end.history.undo,
    };
  });
  assert.equal(result.proposalDb, -6);
  assert.equal(result.afterUndo, 0);
  assert.equal(result.moved, true);
  assert.equal(result.live.current, -9);
  assert.equal(result.live.heldBy, 'self');
  assert.equal(result.stale, 409);
  assert.equal(result.undo, 'Record automation');
  ok();
});
