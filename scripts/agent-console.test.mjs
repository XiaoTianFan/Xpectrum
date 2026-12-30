import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspace, wav } from './agent-fixtures.mjs';

const edit = (operations, extra = {}) => ({ operations, ...extra });
const apply = (...ops) => edit(ops, { mode: 'apply' });
const add = (alias = 's', instrument = 'synth') => ({ op: 'add', kind: 'instrument', instrument, alias });
const lane = (track, key, ...pairs) => ({
  op: 'automation',
  track,
  key,
  points: pairs.map(([time, value]) => ({ time, value })),
});
const stage = { op: 'channel', track: '#1', gain: -3 };
test('local Console tools · atomic preview, routing, automation, media, review, undo and revision conflicts', async (t) => {
  const { call, file, page, fail, ok } = await workspace(t);
  const opened = await file();
  const state = await call('console_state');
  assert.equal(state.revision, opened.console.revision);
  assert.equal(state.media.length, 1);
  assert.equal(state.tracks[0].id, state.clips[0].track);
  const track = state.tracks[0].id;
  const rev = { ifConsoleRevision: state.revision };
  const p = await call('console_parameters', { track });
  assert.ok(p.controls.some((v) => v.key === 'fx.midHz'));
  const req = edit(
    [
      { op: 'add', kind: 'bus', alias: 'sum' },
      { op: 'add', kind: 'aux', alias: 'room' },
      { ...stage, output: '@sum', sends: [{ to: '@room', gain: -90 }], heightScale: 1.5 },
      { op: 'parameters', track, values: [{ key: 'send.@room.pre', value: true }] },
      lane(track, 'send.@room.gain', [0, -90], [2, -90]),
      lane(track, 'gain', [0, 0], [0.9, 0], [1, -6]),
      {
        op: 'parameters',
        track: '@sum',
        values: [
          { key: 'fx.bassShape', value: 'Bell' },
          { key: 'fx.compressorOn', value: false },
        ],
      },
    ],
    rev,
  );
  const a = await call('console_edit', req);
  assert.equal(a.applied, false);
  const preview = { previewId: a.previewId };
  assert.equal((await call('console_state')).tracks.length, 2);
  const pending = await call('console_state', preview);
  assert.equal(pending.tracks.length, 4);
  assert.equal(pending.tracks[0].output, a.aliases.sum);
  assert.equal(pending.tracks[0].heightScale, 1.5);
  assert.equal(pending.tracks[0].sends[0].pre, true);
  const send = (await call('console_parameters', { ...preview, track, key: 'send.@room.gain' })).controls[0];
  assert.equal(send.key, 'send.' + a.aliases.room + '.gain');
  assert.equal(send.count, 2);
  assert.equal((await call('console_parameters', { ...preview, track, key: 'gain', at: 1.2 })).controls[0].current, -9);
  const range = { start: 1.2, end: 1.85 };
  const levels = (args = {}) => call('console_render', { range, kind: 'levels', ...args });
  const before = await levels(),
    after = await levels(preview);
  assert.ok(Math.abs(before.samplePeakDbfs - after.samplePeakDbfs - 9) < 0.01);
  const png = await call('console_render', { kind: 'spectrogram', ...preview, range });
  assert.equal(Buffer.from(png.base64, 'base64').readUInt32BE(0), 0x89504e47);
  assert.equal(png.start, range.start);
  const wave = await call('console_render', { kind: 'waveform', ...preview, range, inline: false });
  assert.equal(wave.resource.mimeType, 'image/png');
  for (const kind of ['audio', 'waveform']) {
    const result = await page.evaluate(
      async (args) =>
        (
          await xpectrum.rpc({
            id: 57,
            jsonrpc: '2.0',
            method: 'tools/call',
            params: { name: 'xpectrum_console_render', arguments: args },
          })
        ).result,
      { kind, ...preview, range },
    );
    assert.equal(result.content[1].type, kind === 'audio' ? 'audio' : 'image');
    assert.ok(!('base64' in result.structuredContent));
  }
  const reject = (ops) => fail('console_edit', edit(ops, preview));
  await reject([stage, { op: 'channel', track: '@room', output: '@room' }]);
  await reject([stage, lane(track, 'mute', [0, 0.6])]);
  await reject([stage, lane(track, 'fx.enabled', [0, 'bad'])]);
  await reject([stage, lane(track, 'gain', [0, 0], [0, 0])]);
  // A large time shift can round very close points to one timestamp.
  await reject([
    lane(track, 'gain', [0, 0], [1e-14, -1]),
    { op: 'automation', mode: 'shift', track, key: 'gain', seconds: 3600 },
  ]);
  await reject([stage, { op: 'parameters', track, values: [{ key: '__proto__', value: true }] }]);
  assert.equal((await call('console_state', preview)).tracks[0].gain, -3);
  const result = await call('console_review', { ...preview, action: 'apply', ...rev });
  assert.notEqual(result.revision, state.revision);
  await fail('console_state', preview, 'STALE_PREVIEW');
  await fail('console_edit', edit([stage], rev), 'STALE_REVISION');
  assert.ok(Math.abs((await levels()).samplePeakDbfs - after.samplePeakDbfs) < 0.001);
  await call('console_history', { action: 'undo' });
  assert.equal((await call('console_state')).tracks.length, 2);
  await call('console_history', { action: 'redo' });
  const mode = (mode, extra = {}) => ({ op: 'automation', track, key: 'gain', mode, ...extra });
  await call('console_edit', apply(mode('disable')));
  const read = () => call('console_parameters', { track, key: 'gain', at: 1.2 });
  assert.equal((await read()).controls[0].automation, 'disabled');
  assert.ok(Math.abs((await levels()).samplePeakDbfs - before.samplePeakDbfs + 3) < 0.01);
  await call(
    'console_edit',
    apply(
      mode('resume'),
      mode('merge', {
        points: [
          { time: 1.2, value: -2 },
          { time: 0.9, value: -4 },
        ],
      }),
      mode('shift', { range: { start: 1, end: 1.1 }, amount: 1, seconds: 0.01 }),
    ),
  );
  assert.deepEqual((await read()).points.slice(1, 3), [
    { time: 0.9, value: -4 },
    { time: 1.01, value: -5 },
  ]);
  await call('console_edit', apply(mode('erase', { range: { start: 0.5, end: 1.14 } })));
  assert.deepEqual((await read()).points, [
    { time: 0, value: 0 },
    { time: 1.2, value: -2 },
  ]);
  await call('console_edit', apply(mode('clear')));
  assert.equal((await read()).points.length, 0);
  const draft = await call('console_edit', edit([stage]));
  await call('console_edit', apply({ op: 'channel', track, gain: 0 }));
  await fail('console_review', { previewId: draft.previewId, action: 'apply' }, 'STALE_PREVIEW');
  const out = await call('console_export', {
    range,
    level: 'true',
    levelDb: -3,
    channel: 'mid',
    depth: 16,
    dither: 'triangular',
  });
  assert.equal(out.outputChannels, 1);
  assert.equal(out.resource.size, Math.round((range.end - range.start) * 48000) * 2 + 44);
  const focus = await call('console_view', {
    track,
    pane: 'inserts',
    lane: 'fx.bassHz',
    zoom: 2,
    grid: 'bars',
    points: { start: 0.1, end: 0.5 },
  });
  assert.equal(focus.focus.lane, 'fx.bassHz');
  assert.equal(focus.focus.trackMode, 'automation');
  assert.equal(focus.focus.laneTool, 'select');
  assert.equal(focus.focus.points.start, 0.1);
  assert.equal(focus.focus.grid, 'bars');
  assert.equal(focus.focus.zoom, 2);
  const seek = await call('console_transport', { action: 'seek', at: 1.25 });
  assert.equal(seek.transport.seconds, 1.25);
  const printed = await call('console_print');
  assert.equal(printed.source, (await call('state')).activeTrack);
  assert.equal((await call('console_print')).reused, true);
  ok();
});

test('MIDI, instruments, performed output, discrete choices, sessions and MIDI roundtrip', async (t) => {
  const { call, fail, file, page, ok } = await workspace(t);
  const opened = await file();
  const state = await call('console_state');
  const source = opened.tracks[0].id;
  const clip = state.clips[0].id;
  const presets = await call('console_presets');
  assert.ok(presets.synth.length > 16 && presets.sequence.presets.kit);
  const seq = { op: 'device', track: '@pads', device: 'sequence', preset: 'kit' };
  const p = await call(
    'console_edit',
    edit([
      add('keys'),
      add('pads', 'sampler'),
      add('bass'),
      {
        op: 'parameters',
        track: '@keys',
        values: [
          { key: 'synth.a', value: 'sine' },
          { key: 'synth.polyphony', value: 5 },
        ],
      },
      {
        op: 'notes',
        mode: 'append',
        track: '@keys',
        notes: [
          { start: 0.23, pitch: 64, duration: 0.33 },
          { start: 0.75, pitch: 67, duration: 0.13 },
        ],
      },
      { op: 'notes', mode: 'quantize', track: '@keys', division: 2 },
      { op: 'notes', mode: 'transpose', track: '@keys', range: { start: 0, end: 0.5 }, semitones: -2 },
      lane('@keys', 'synth.cutoff', [0, 550], [1, 8000]),
      lane('@keys', 'synth.a', [0, 'sine'], [0.5, 'triangle']),
      lane('@keys', 'midi.recorded', [0, true], [0.7, false]),
      { op: 'device', track: '@keys', device: 'progression', count: 4, progression: { seed: 91, repeats: 1 } },
      lane('@keys', 'midi.progression.strum', [0, -25], [4, 15]),
      { op: 'device', track: '@bass', device: 'sparks', guide: '@keys', sparks: { part: 'bass', seed: 99 } },
      lane('@bass', 'midi.melody.syncopation', [0, 5], [5, 75]),
      {
        op: 'sample',
        track: '@pads',
        clip,
        range: { start: 0.5, end: 1.5 },
        mode: 'slices',
        slice: { method: 'equal', count: 8 },
      },
      seq,
      lane('@pads', 'midi.sequence.swing', [0, 20], [1, 30]),
      lane('@pads', 'sampler.pad.1.gain', [0, -10], [1, -2]),
      { op: 'parameters', track: '@pads', values: [{ key: 'sampler.pad.1.reverse', value: true }] },
    ]),
  );
  const prev = { previewId: p.previewId };
  const recorded = await call('console_notes', { ...prev, track: '@keys' });
  assert.equal(recorded.notes[0].start, 0.25);
  assert.equal(recorded.notes[0].pitch, 62);
  const output = await call('console_notes', { ...prev, track: '@keys', performed: true });
  assert.ok(output.total >= 12);
  const performed = await call('console_notes', { ...prev, track: '@bass', performed: true });
  assert.ok(performed.total > 0);
  const control = (key, track = '@keys') => call('console_parameters', { ...prev, track, key, at: 1 });
  const ch = (await control('midi.progression.strum')).controls[0];
  assert.equal(ch.current, -25);
  assert.equal(ch.sampledAt, 0);
  assert.equal(ch.lane, -15);
  assert.equal((await control('synth.a')).controls[0].display, 'triangle');
  assert.equal((await control('sampler.pad.1.gain', '@pads')).controls[0].current, -2);
  await fail(
    'console_edit',
    edit([{ op: 'parameters', track: '@keys', values: [{ key: 'synth.cutoff', value: 1750 }] }], prev),
  );
  const next = await call(
    'console_edit',
    edit(
      [
        { op: 'parameters', track: '@keys', values: [{ key: 'synth.cutoff', value: 1750 }], bypassAutomation: true },
        { op: 'parameters', track: '@pads', values: [{ key: 'midi.sequence.variation', value: 80 }] },
        { op: 'device', track: '@pads', device: 'sequence', newSeed: true },
        { op: 'notes', track: '@bass', mode: 'print', alias: 'printed' },
      ],
      prev,
    ),
  );
  await fail('console_state', prev, 'STALE_PREVIEW');
  const proposal = { previewId: next.previewId };
  const current = await call('console_state', { ...proposal, track: '@pads' });
  const pads = current.tracks.find((t) => t.id === p.aliases.pads);
  assert.ok(pads.settings.patch.slices[0].reverse);
  assert.equal(pads.settings.patch.slices.length, 8);
  assert.ok(!JSON.stringify(current).includes('planes'));
  const levels = await call('console_render', { ...proposal, track: '@printed', kind: 'levels' });
  assert.ok(levels.samplePeakDbfs !== null);
  const mid = await call('console_export', { ...proposal, format: 'mid', track: '@keys' });
  assert.equal(mid.notes, output.total);
  const packed = await call('console_export', { ...proposal, format: 'xpectrum' });
  const midi = await call('read', { id: mid.resource.id });
  assert.equal(Buffer.from(midi.base64, 'base64').toString('ascii', 0, 4), 'MThd');
  assert.equal((await call('console_state')).tracks.length, 2);
  await call('console_review', { ...proposal, action: 'apply' });
  const key = p.aliases.keys;
  assert.equal(
    (await call('console_parameters', { track: key, key: 'synth.cutoff' })).controls[0].automation,
    'disabled',
  );
  await call(
    'console_edit',
    apply({
      op: 'sample',
      track: p.aliases.pads,
      pieces: [
        { clip, range: { start: 0.5, end: 0.75 } },
        { source, range: { start: 0.8, end: 1.2 } },
      ],
      roots: 'step',
    }),
  );
  assert.equal(
    (await call('console_state', { track: p.aliases.pads })).tracks.find((t) => t.id === p.aliases.pads).settings.patch
      .slices.length,
    2,
  );
  await call('open', { files: [{ name: 'out.mid', base64: midi.base64 }] });
  assert.equal((await call('console_state')).tracks.find((t) => t.name === 'out').notes, mid.notes);
  const bytes = await call('read', { id: packed.resource.id, length: 3 * 1024 * 1024 });
  assert.ok(bytes.done);
  const input = { files: [{ name: 'roundtrip.xpectrum', base64: bytes.base64 }] };
  await fail('open', input);
  await page.reload();
  await page.evaluate(() => xpectrum.ready);
  await call('open', input);
  const restored = await call('console_state', { track: key });
  assert.equal(restored.tracks.length, current.tracks.length);
  assert.deepEqual(restored.tracks.find((t) => t.id === key).disabledLanes, ['synth.cutoff']);
  assert.deepEqual(
    (await call('console_notes', { track: key, performed: true })).notes.map((n) => n.pitch),
    output.notes.map((n) => n.pitch),
  );
  ok();
});
test('Console timeline uses the same clip, region, stretch and marker semantics offline', async (t) => {
  const { call, file, fail, ok } = await workspace(t);
  await file();
  const {
    clips: [clip],
  } = await call('console_state');
  const changes = await call(
    'console_edit',
    apply(
      { op: 'project', bpm: 132, range: { start: 0.08, end: 0.38 }, loop: true },
      { op: 'add', kind: 'audio', alias: 'copy' },
      {
        op: 'clip',
        track: '@copy',
        source: clip.source,
        alias: 'x',
        start: 1,
        offset: 0.25,
        length: 1.5,
        gain: -2,
        fadeIn: 0.02,
      },
      { op: 'cut', clip: '@x', splitAt: 2, alias: 'right' },
      { op: 'stretch', clip: '@right', percent: 200 },
      { op: 'marker', name: 'cut', time: 2 },
      {
        op: 'region',
        action: 'copy',
        tracks: [clip.track],
        range: { start: 0, end: 0.5 },
        destination: '@copy',
        at: 4,
      },
      { op: 'move', track: '@copy', near: clip.track },
    ),
  );
  const s = await call('console_state');
  assert.equal(s.tracks[0].id, changes.aliases.copy);
  assert.equal(s.clips.length, 4);
  assert.equal(s.clips.find((x) => x.id === changes.aliases.right).duration, 1);
  assert.equal(s.timeline.markers[0].time, 2);
  assert.equal(s.timeline.loop, true);
  await fail(
    'console_edit',
    apply({
      op: 'stretch',
      clip: clip.id,
      pins: [
        { x: 0, y: 1 },
        { x: 1, y: 0 },
      ],
    }),
  );
  await call(
    'console_edit',
    apply(
      { op: 'region', action: 'delete', tracks: [changes.aliases.copy], range: { start: 4, end: 5 } },
      { op: 'marker', remove: s.timeline.markers[0].id },
    ),
  );
  assert.equal((await call('console_state')).clips.length, 3);
  ok();
});

const deviceRig = () => [
  add('synth'),
  add('pads', 'sampler'),
  add('bass'),
  add('kit', 'sampler'),
  { op: 'device', track: '@synth', device: 'chords' },
  { op: 'device', track: '@synth', device: 'sparks', sparks: { part: 'melody', seed: 4 } },
  { op: 'device', track: '@bass', device: 'sparks', sparks: { part: 'bass', seed: 12 } },
  { op: 'device', track: '@kit', device: 'sparks', sparks: { part: 'percussion', seed: 7 } },
  { op: 'device', track: '@kit', device: 'sequence', preset: 'pulse' },
  { op: 'device', track: '@kit', device: 'progression', count: 3, progression: { repeats: 1, seed: 24 } },
  { op: 'sample', track: '@pads', mode: 'slices', slice: { method: 'equal', count: 4 } },
  { op: 'add', kind: 'aux', alias: 'room' },
  { op: 'channel', track: '@synth', sends: [{ to: '@room', gain: -6 }] },
];

test('every published control round-trips through manual and automated writes across device families', async (t) => {
  const { call, ok } = await workspace(t);
  const p = await call('console_edit', edit(deviceRig()));
  let previewId = p.previewId;
  const checked = new Set();
  for (const track of ['@synth', '@pads', '@bass', '@kit']) {
    const list = async () => (await call('console_parameters', { previewId, track, limit: 2048 })).controls;
    const controls = (await list()).filter((x) => !checked.has(x.key));
    for (const c of controls) {
      checked.add(c.key);
      assert.ok(c.base >= c.min && c.base <= c.max, JSON.stringify(c));
    }
    const ops = controls.map((c) => lane(track, c.key, [0, c.choices?.[c.base] ?? c.base]));
    const manual = controls.map((c) => ({ key: c.key, value: c.choices?.[c.base] ?? c.base }));
    previewId = (await call('console_edit', edit([{ op: 'parameters', track, values: manual }, ...ops], { previewId })))
      .previewId;
    const after = await list();
    for (const c of controls) {
      const x = after.find((x) => x.key === c.key);
      assert.equal(x?.base, c.base, c.key + ' manual');
      assert.equal(x?.current, c.base, c.key + ' automated');
      assert.equal(x?.automation, 'active', c.key);
    }
  }
  assert.ok(checked.has('midi.sequence.transpose'), 'Sparks percussion leaves sequencer transposition available');
  t.diagnostic('Unique parameter keys checked ' + checked.size);
  assert.ok(checked.size >= 239);
  const v = await call('console_export', { format: 'xpectrum', previewId });
  assert.ok(v.resource.size > 500);
  ok();
});

test('clip alignment, clip loudness and channel meters operate on the same staged mix offline', async (t) => {
  const { call, fail, ok } = await workspace(t);
  const level = wav(3);
  // Same recording 120 ms late and 6 dB quieter, with enough pre-roll to require moving the reference.
  const lag = 0.12;
  const delayed = wav(3, 0.5);
  const bytes = 4 * 48000 * lag;
  delayed.copyWithin(44 + bytes, 44);
  delayed.fill(0, 44, 44 + bytes);
  await call('open', {
    files: [level, delayed].map((v, i) => ({ name: 'take' + i + '.wav', base64: v.toString('base64') })),
  });
  const state = await call('console_state');
  const [ref, other] = state.clips;
  const ids = { reference: ref.id, clips: [other.id] };
  const time = { op: 'match', mode: 'time', ...ids, search: { center: lag, radius: 0.2 } };
  const loud = { op: 'match', mode: 'loudness', ...ids };
  await fail('console_edit', edit([{ ...time, clips: [ref.id] }]));
  await fail('console_edit', edit([{ ...loud, choices: [0] }]));
  const proposal = await call('console_edit', edit([time, loud]));
  const [alignment, levels] = proposal.results;
  const [, moved] = alignment.clips;
  assert.equal(moved.matched, true);
  assert.ok(moved.score > 0.9 && Math.abs(moved.offsetSeconds - lag) < 0.001, JSON.stringify(moved));
  assert.ok(moved.choices.length && Math.abs(alignment.clips[0].start - lag) < 0.001);
  assert.ok(Math.abs(levels.clips[1].gainDb - 6) < 0.4, JSON.stringify(levels));
  const query = { previewId: proposal.previewId, track: other.track, range: { start: 0.7, end: 1.7 }, kind: 'meters' };
  const reading = await call('console_render', {
    ...query,
    meters: ['spectrum', 'spread', 'correlation', 'pitch', 'levels'],
    settings: { correlation: { mode: 'bands' } },
  });
  assert.equal(reading.start, 0.7);
  assert.equal(reading.end, 1.7);
  assert.equal(reading.readings.spectrum.length, reading.spectrumHz.length);
  assert.equal(reading.readings.bandCorrelation.length + 1, reading.correlationEdgesHz.length);
  assert.equal(reading.readings.spread.length + 1, reading.spreadEdgesHz.length);
  assert.ok((await call('console_render', query)).readings.left);
  await fail('console_render', { ...query, meters: ['bad'] });
  assert.deepEqual((await call('console_state')).clips, state.clips);
  await call('console_review', { action: 'apply', previewId: proposal.previewId });
  const edited = await call('console_state');
  assert.equal(edited.clips[1].gain, levels.clips[1].gainDb);
  assert.ok(Math.abs(edited.clips[0].start - lag) < 0.001);
  await call('console_history', { action: 'undo' });
  assert.deepEqual((await call('console_state')).clips, state.clips);
  ok();
});

test('automating an edited instrument asks before switching to live MIDI and undo restores the print', async (t) => {
  const { call, page, ok } = await workspace(t);
  const result = await call(
    'console_edit',
    apply(
      { ...add(), name: 'Printed keys' },
      { op: 'notes', track: '@s', mode: 'append', notes: [{ pitch: 65, start: 0, duration: 0.5 }] },
    ),
  );
  const track = result.aliases.s;
  const print = await call('console_print', { track });
  const editGain = await call('gain', { scope: 'all', gainDb: -6 });
  await call('apply', { previewId: editGain.previewId });
  await call('console_view', { track, layout: 'both', pane: 'mixer', keys: false });
  const channel = async () => (await call('console_state')).tracks.find((t) => t.id === track);
  assert.equal((await channel()).usingPrint, true);
  await page.getByRole('button', { name: 'Edit instrument · Printed keys' }).click();
  const dial = page.locator('dialog.synth [data-lane-key="synth.cutoff"] .device-dial');
  await dial.click({ button: 'right' });
  await page.getByRole('button', { name: 'Keep Editor audio' }).click();
  assert.equal((await channel()).usingPrint, true);
  await dial.click({ button: 'right' });
  await page.getByRole('button', { name: 'Use live MIDI and automate' }).click();
  const live = await channel();
  assert.equal(live.usingPrint, false);
  assert.ok(live.activeLanes.includes('synth.cutoff'));
  await call('console_history', { action: 'undo' });
  assert.equal((await channel()).usingPrint, true);
  assert.ok((await call('state')).tracks.some((t) => t.id === print.source));
  ok();
});

test('review shows the actual automation edits and cues each part without changing the live timeline', async (t) => {
  const { page, call, ok } = await workspace(t);
  await call('open', { files: [{ name: 'Two passages.wav', base64: wav(42, 0.35, 16000).toString('base64') }] });
  const initial = await call('console_state');
  await call('console_edit', {
    label: 'Adjust both passages',
    operations: [
      lane('master', 'gain', [4, 0], [9, -3]),
      { ...lane('master', 'gain', [21, -3], [23, 0]), mode: 'merge' },
      { op: 'parameters', track: '#1', values: [{ key: 'gain', value: -2 }] },
    ],
  });
  await page.getByRole('button', { name: 'Review agent preview' }).click();
  const region = page.getByRole('region', { name: 'Review Console changes' });
  const rows = region.getByRole('listitem');
  assert.match(await rows.nth(0).innerText(), /4 s–9 s.*0 dB → -3 dB/);
  assert.match(await rows.nth(1).innerText(), /21 s–23 s.*-3 dB → 0 dB/);
  assert.match(await rows.nth(2).innerText(), /Gain 0 dB → -2 dB/);
  const start = region.getByLabel('Excerpt start');
  assert.equal(Number(await start.inputValue()), 3.75);
  await region.getByRole('button', { name: /Review change 2/ }).click();
  assert.equal(Number(await start.inputValue()), 20.75);
  await region.getByRole('button', { name: 'Preview', exact: true }).click();
  await region.locator('button[aria-pressed="true"]').waitFor();
  await region.getByRole('button', { name: /Review change 1/ }).click();
  assert.equal(Number(await start.inputValue()), 3.75);
  await region.getByRole('button', { name: 'Discard' }).click();
  await region.waitFor({ state: 'hidden' });
  const current = await call('console_state');
  assert.equal(current.revision, initial.revision);
  assert.equal(current.transport.seconds, initial.transport.seconds);
  assert.equal(current.review, undefined);
  ok();
});

test('compact instruments, detail dialogs and the agent agree at sub-frame seek positions', async (t) => {
  const { call, page, file, ok } = await workspace(t);
  await file();
  const changes = await call(
    'console_edit',
    apply(
      { ...add('lead'), name: 'Synth test' },
      { ...add('keys', 'sampler'), name: 'Sampler test', sample: 'glass' },
      lane('@lead', 'synth.volume', [0, -16], [1, 4]),
      lane('@keys', 'sampler.gain', [0, -16], [1, 4]),
      lane('@keys', 'sampler.start', [0, 0], [1, 0.1]),
    ),
  );
  for (const [alias, key, name] of [
    ['lead', 'synth.volume', 'Synth test'],
    ['keys', 'sampler.gain', 'Sampler test'],
  ]) {
    const track = changes.aliases[alias];
    await call('console_view', { track, pane: 'inserts', layout: 'both', keys: false });
    const verify = async (panel, at) => {
      await call('console_transport', { action: 'seek', at });
      const result = await call('console_parameters', { track, key });
      const value = result.controls[0].current;
      assert.ok(Math.abs(value - (at * 20 - 16)) < 1e-6);
      const selector = panel + ' [data-lane-key="' + key + '"] .device-dial';
      await page.waitForFunction(
        ({ selector, value }) =>
          Math.abs(Number(document.querySelector(selector)?.getAttribute('aria-valuenow')) - value) < 1e-6,
        { selector, value },
        { timeout: 5000 },
      );
    };
    await verify('.device-lane', 0.137);
    await verify('.device-lane', 0.141);
    if (alias === 'keys') {
      const start = (await call('console_parameters', { track, key: 'sampler.start' })).controls[0].current;
      const source = (await call('console_state', { track })).tracks.find((t) => t.id === track).settings.sample;
      const x = Number(
        await page.locator('.device-lane [aria-label="Open Sampler"] svg rect').first().getAttribute('x'),
      );
      assert.ok(Math.abs((x * source.duration) / 240 - start) < 1e-6);
    }
    await page.getByRole('button', { name: 'Edit instrument · ' + name, exact: true }).click();
    await verify('dialog[open]', 0.563);
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  }
  ok();
});

// Connect a silent observer to the Console output in the same AudioContext.
// Measurements come from the worklet samples, independent of the UI clock.
async function observeMix(page, processor) {
  await page.evaluate((source) => {
    window.transitions = [];
    window.captured = 0;
    const probe = URL.createObjectURL(
      new Blob([source, "\nregisterProcessor('test-stereo', TestStereo)"], { type: 'text/javascript' }),
    );
    const add = Worklet.prototype.addModule,
      Node = window.AudioWorkletNode;
    const modules = new WeakMap();
    Worklet.prototype.addModule = function (...args) {
      if (!modules.has(this)) modules.set(this, add.call(this, probe));
      return Promise.all([add.apply(this, args), modules.get(this)]);
    };
    window.AudioWorkletNode = class extends Node {
      constructor(...args) {
        super(...args);
        if (args[1] !== 'xpectrum-console') return;
        window.captured++;
        const tap = new Node(this.context, 'test-stereo');
        tap.port.onmessage = ({ data }) => window.transitions.push(data);
        this.connect(tap).connect(this.context.destination);
      }
    };
  }, processor);
}

test('live automation and agent edits reach the running stereo worklet without a gap or instantaneous jump', async (t) => {
  const { page, call, ok } = await workspace(t);
  // A flat, low-amplitude stereo probe isolates the control envelopes from
  // the signal. The additional worklet is silent and observes real mix PCM.
  const buffer = wav(24, 0);
  for (let i = 44; i < buffer.length; i += 2) buffer.writeInt16LE(4096, i);
  await call('open', { files: [{ name: 'Probe.wav', base64: buffer.toString('base64') }] });
  await call('console_view', { track: '#1', pane: 'mixer', layout: 'mixer' });
  await observeMix(
    page,
    `
      class TestStereo extends AudioWorkletProcessor {
        n=0; last=0; l=0; r=0; peak=0; quiet=1; ramp=0
        process([[a,b]]){
          if(!a || !b) return true
          for(let i=0;i<a.length;i++){
            const l=a[i], r=b[i]
            if(!this.n && (l<.05 || r<.05))continue
            if(this.n++>sampleRate/10){
              this.peak=Math.max(this.peak,Math.abs(l-this.l),Math.abs(r-this.r))
              this.quiet=Math.min(this.quiet,Math.abs(l)+Math.abs(r))
              const state = l>.123 && r>.123 ? 3 : l>.123 && Math.abs(r)<.001 ? 1 : r>.123 && Math.abs(l)<.001 ? 2 : 0
              if (!state) this.ramp++
              if(state && state!==this.last){
                this.last=state
                this.port.postMessage({state, peak:this.peak, quiet:this.quiet, ramp:this.ramp, rate:sampleRate})
                this.ramp=0
              }
            }
            this.l=l;this.r=r
          }
          return true
        }
      }
    `,
  );
  await call('console_transport', { action: 'play' });
  const checkState = async (state) => {
    try {
      await page.waitForFunction((v) => window.transitions.at(-1)?.state === v, state, { timeout: 4000 });
    } catch (error) {
      t.diagnostic(JSON.stringify(await page.evaluate(() => window.transitions)));
      throw error;
    }
  };
  await checkState(3);
  const pan = page.getByLabel('Pan Probe', { exact: true });
  await pan.click({ button: 'right' });
  const menu = page.locator('dialog.lane-menu');
  await menu.getByRole('button', { name: 'Edit point value' }).click();
  await menu.getByLabel('Automation point value').fill('100');
  await menu.getByText('Set point', { exact: true }).click();
  await checkState(2);
  await pan.click({ button: 'right' });
  await menu.getByText('Disable automation', { exact: true }).click();
  await checkState(3);
  await pan.click({ button: 'right' });
  await menu.getByText('Resume automation', { exact: true }).click();
  await checkState(2);
  const current = await call('console_parameters', { track: '#1', key: 'pan' });
  assert.equal(current.points[0].value, 100);
  assert.ok(current.points[0].time > 0);
  await call('console_edit', { ...apply(lane('#1', 'pan', [0, -100])), ifConsoleRevision: current.revision });
  await checkState(1);
  await call('console_history', { action: 'undo' });
  await checkState(2);
  const { captured, transitions } = await page.evaluate(() => ({ captured, transitions }));
  assert.equal(captured, 1);
  assert.deepEqual(
    transitions.map((x) => x.state),
    [3, 2, 3, 2, 1, 2],
  );
  for (const sample of transitions.slice(1)) {
    assert.ok(sample.peak < 0.003 && sample.quiet > 0.11, JSON.stringify(sample));
    assert.ok(sample.ramp > sample.rate * 0.002 && sample.ramp < sample.rate * 0.005, JSON.stringify(sample));
  }
  await call('console_transport', { action: 'stop' });
  ok();
});

test('agent controls the held synth voice, EQ gain and bypass in one live mix', async (t) => {
  const { page, call, ok } = await workspace(t);
  const track = '#1';
  // The init patch is a simple sine. A ringing 440 Hz bell makes any lost
  // filter state visible, including when a new point precedes the playhead.
  await call(
    'console_edit',
    apply(
      { ...add(), preset: 'init' },
      { op: 'notes', track: '@s', mode: 'append', notes: [{ pitch: 69, start: 0, duration: 40, velocity: 105 }] },
      {
        op: 'parameters',
        track: '@s',
        values: [
          { key: 'synth.sustain', value: 100 },
          { key: 'fx.enabled', value: true },
          { key: 'fx.midHz', value: 440 },
        ],
      },
    ),
  );
  await call('console_view', { track, pane: 'inserts' });
  await observeMix(
    page,
    `
    class TestStereo extends AudioWorkletProcessor {
      n=0; last=0; energy=0; step=0; first=0; end=0; crossings=0; peak=0; started=false
      process([[a]]) {
        if (!a) return true
        for (let i=0;i<a.length;i++){
          const x=a[i]
          if(!this.started && x<.00002)continue
          this.started=true
          if(this.last<=0 && x>0) {
            this.end=this.n-this.last/(x-this.last)
            if(!this.crossings++) this.first=this.end
          }
          this.step=Math.max(this.step,Math.abs(x-this.last))
          this.peak=Math.max(this.peak,Math.abs(x))
          this.energy+=x*x
          this.last=x
          if(++this.n===2048){
            this.port.postMessage({
              hz:this.crossings>1 ? (this.crossings-1)*sampleRate/(this.end-this.first) : 0,
              db:10*Math.log10(this.energy/this.n),peak:this.peak,step:this.step,rate:sampleRate
            })
            this.n=this.energy=this.crossings=this.step=this.peak=0
          }
        }
        return true
      }
    }`,
  );
  await call('console_transport', { action: 'play' });
  const read = async (key, value) => {
    if (key) await call('console_edit', apply(lane(track, key, [0, value])));
    const start = await page.evaluate(() => window.transitions.length);
    await page.waitForFunction((n) => window.transitions.length >= n + 14, start, { timeout: 7000 });
    const recent = await page.evaluate(() => window.transitions.slice(-7));
    return recent.sort((a, b) => a.db - b.db)[3];
  };
  const dry = await read();
  const quiet = await read('synth.volume', -18);
  const bell = await read('fx.mid', 6);
  const bypass = await read('fx.eqOn', false);
  const bent = await read('synth.bendOffset', 1);
  const { windows, captured } = await page.evaluate(() => ({
    windows: window.transitions.slice(8),
    captured: window.captured,
  }));
  await call('console_transport', { action: 'stop' });
  assert.equal(captured, 1);
  assert.ok(Math.abs(dry.hz - 440) < 0.1);
  assert.ok(Math.abs(quiet.db - dry.db + 6) < 0.12);
  assert.ok(Math.abs(bell.db - quiet.db - 6) < 0.15);
  assert.ok(Math.abs(bypass.db - quiet.db) < 0.12);
  assert.ok(Math.abs(bent.hz - 440 * 2 ** (1 / 12)) < 0.15);
  const slope = (2 * Math.PI * 440 * dry.peak) / dry.rate;
  for (const w of windows) {
    assert.ok(w.db > quiet.db - 1, 'gap ' + JSON.stringify(w));
    assert.ok(w.step < slope * 1.8, 'step ' + JSON.stringify(w));
  }
  ok();
});

test('dense lanes · partial pencil repaint matches a full trace, undo and context loss keep the lane', async (t) => {
  const { call, file, page, ok } = await workspace(t);
  await file();
  const track = '#1';
  const points = Array.from({ length: 20000 }, (_, i) => ({ time: i / 10000, value: -18 + 8 * Math.sin(i * 0.01) }));
  await call('console_edit', apply({ op: 'automation', track, key: 'gain', points }));
  const focus = (lane) => call('console_view', { track, lane, layout: 'both', zoom: 1 });
  await focus('gain');
  const selector = '.automation-plot canvas[data-current=true][data-curve=gain]';
  const trace = page.locator(selector);
  const painted = () =>
    page.waitForFunction(
      (s) => {
        const node = document.querySelector(s);
        return (
          node &&
          node.width > 320 &&
          node
            .getContext('2d')
            .getImageData(0, 0, node.width, node.height)
            .data.some((v, i) => i % 4 === 3 && v)
        );
      },
      selector,
      { timeout: 5000 },
    );
  await painted();
  await trace.evaluate((node) => {
    const g = node.getContext('2d');
    window.tracePixels = (canvas) => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return data.filter((_, i) => i % 4 === 3);
    };
    window.initialPixels = window.tracePixels(node);
    window.cleared = 0;
    const clear = g.clearRect.bind(g);
    g.clearRect = (x, y, w, h) => {
      window.cleared += w;
      clear(x, y, w, h);
    };
  });
  await call('console_edit', apply({ ...lane(track, 'gain', [0.72, -70]), mode: 'merge' }));
  await page.waitForFunction(() => window.cleared > 0, null, { timeout: 5000 });
  const ratio = await trace.evaluate((node) => {
    window.edited = window.tracePixels(node);
    return window.cleared / node.width;
  });
  assert.ok(ratio < 0.5, 'one point repainted ' + Math.round(ratio * 100) + '% of the lane');
  const same = (name) =>
    trace.evaluate((node, field) => {
      const data = window.tracePixels(node);
      return data.length === window[field].length && data.every((v, i) => v === window[field][i]);
    }, name);
  assert.equal(await same('initialPixels'), false);
  await focus('pan');
  await trace.waitFor({ state: 'detached' });
  await focus('gain');
  await painted();
  assert.equal(await same('edited'), true);
  await call('console_history', { action: 'undo' });
  await page.waitForFunction(
    (s) => {
      const data = window.tracePixels(document.querySelector(s));
      return data.length === window.initialPixels.length && data.every((v, i) => v === window.initialPixels[i]);
    },
    selector,
    { timeout: 5000 },
  );
  await trace.dispatchEvent('contextlost');
  await trace.waitFor({ state: 'detached' });
  const path = page.locator('.automation-plot:has(button[data-point]) path[data-current=true][data-curve=gain]');
  assert.ok((await path.getAttribute('d')).length > 1000);
  ok();
});

test('native device review follows its track and survives orientation changes with a point menu open', async (t) => {
  const { page, call, fail, ok } = await workspace(t);
  await call(
    'console_edit',
    apply(
      add('keys'),
      add('kit', 'sampler'),
      { op: 'device', track: '@keys', device: 'sequence', preset: 'kit' },
      { op: 'device', track: '@keys', device: 'sparks', sparks: { seed: 123, part: 'percussion' } },
      { op: 'device', track: '@keys', device: 'progression', count: 4 },
    ),
  );
  const s = await call('console_state');
  const [first, second] = s.tracks.filter((t) => t.kind === 'instrument').map((t) => t.id);
  async function panel(track, panel, title) {
    const r = await call('console_view', { panel, track });
    assert.equal(r.focus.panel, panel === 'close' ? undefined : panel);
    assert.equal(r.focus.panelTrack, panel === 'close' ? undefined : track);
    if (title) {
      const w = page.getByRole('dialog', { name: title });
      await w.waitFor({ timeout: 5000 });
      assert.equal(await w.getAttribute('data-lane-track'), track);
      assert.equal(await page.locator('dialog.studio-dialog[open]').count(), 1);
      // A visible control should never open a missing or unrelated lane,
      // including when percussion and a pitched sequencer share a track.
      const tagged = await w
        .locator('[data-lane-key]')
        .evaluateAll((nodes) =>
          nodes.flatMap((el) => [el.dataset.laneKey, ...(el.dataset.otherKeys?.split(' ') ?? [])]).filter(Boolean),
        );
      const data = await call('console_parameters', { track, limit: 2048 });
      const keys = new Set(data.controls.map((p) => p.key));
      assert.deepEqual(
        tagged.filter((k) => !keys.has(k)),
        [],
        panel,
      );
      if (panel === 'sequence') assert.ok(tagged.includes('midi.sequence.transpose'));
    } else await page.locator('dialog.studio-dialog[open]').waitFor({ state: 'hidden' });
  }
  await call('console_view', { track: first, pane: 'inserts', layout: 'both' });
  await panel(first, 'instrument', /^Synthesizer/);
  const menu = page.getByRole('dialog', { name: 'Parameter automation' });
  await page.locator('dialog.synth [data-lane-key="synth.cutoff"] .device-dial').click({ button: 'right' });
  await menu.getByLabel('Edit point value').click();
  await menu.getByLabel('Automation point value').fill('867.1');
  await page.setViewportSize({ width: 844, height: 390 });
  await page.locator('.desk-lower').waitFor({ state: 'detached' });
  assert.equal(await menu.getByLabel('Automation point value').inputValue(), '867.1');
  await fail('console_view', { track: first, panel: 'channel' }, 'BUSY');
  await fail('console_edit', apply(lane(first, 'synth.cutoff', [0, 1250])), 'BUSY');
  await call('console_transport', { action: 'seek', at: 0.5 });
  assert.equal(await menu.getByLabel('Automation point value').inputValue(), '867.1');
  await menu.getByRole('button', { name: 'Set point' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('dialog.synth').waitFor();
  const cutoff = await call('console_parameters', { track: first, key: 'synth.cutoff' });
  assert.equal(cutoff.controls[0].current, 867.1);
  assert.equal(cutoff.points[0].time, 0);
  await page.setViewportSize({ width: 1160, height: 860 });
  for (const [name, title] of [
    ['sequence', /Step sequencer/],
    ['sparks', /Sparks/],
    ['chords', /Chord generator/],
    ['eq', /^Equalizer/],
    ['compressor', /^Compressor/],
    ['echo', /^Delay/],
    ['reverb', /^Reverb/],
    ['resonator', /^Resonator/],
    ['channel', /Instrument/],
    ['sends', /Instrument/],
    ['points', /Instrument/],
  ])
    await panel(first, name, title);
  await panel(second, 'instrument', /^Sampler/);
  await fail('console_view', { track: 'master', panel: 'instrument' });
  await fail('console_view', { track: second, panel: 'sparks' });
  assert.equal((await call('console_state')).focus.panelTrack, second);
  await panel(second, 'close');
  ok();
});

test('the agent catalog and context menus cover each other across instruments, sends, MIDI devices and inserts', async (t) => {
  const { call, page, ok } = await workspace(t);
  await page.setViewportSize({ width: 1550, height: 1050 });
  const { aliases } = await call('console_edit', apply(...deviceRig()));
  const published = new Set(),
    opened = new Set();
  const dialog = page.locator('dialog.studio-dialog[open]');
  const panels = {
    synth: ['channel', 'sends', 'eq', 'compressor', 'echo', 'reverb', 'resonator', 'instrument', 'chords', 'sparks'],
    pads: ['instrument'],
    bass: ['sparks'],
    kit: ['instrument', 'sparks', 'sequence', 'chords'],
  };
  for (const [alias, devices] of Object.entries(panels)) {
    const track = aliases[alias];
    const { controls } = await call('console_parameters', { track, limit: 2048 });
    const names = new Map(controls.map((c) => [c.key, c.label]));
    for (const key of names.keys()) published.add(key);
    async function visit(root) {
      // Run each group inside the browser to avoid several protocol round
      // trips per control. The pointer hit tests live in console-automation.
      const entries = await root.locator('[data-lane-key]:visible').evaluateAll(
        async (nodes, { id, checked }) => {
          const seen = new Set(checked),
            results = [];
          const menu = () => document.querySelector('dialog.lane-menu[open]');
          async function waitFor(open, key) {
            const start = performance.now();
            while (!!menu() !== open) {
              if (performance.now() - start > 3000)
                throw Error('Menu did not ' + (open ? 'open' : 'close') + ' for ' + key);
              await new Promise(requestAnimationFrame);
            }
          }
          for (const el of nodes) {
            const key = el.dataset.laneKey;
            if (el.closest('[data-lane-track]')?.dataset.laneTrack !== id || !key || seen.has(key)) continue;
            el.dispatchEvent(
              new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true, clientX: 180, clientY: 260 }),
            );
            await waitFor(true, key);
            const heading = menu().querySelector('.lane-heading');
            results.push([key, heading.querySelector('select')?.value ?? heading.querySelector('strong')?.textContent]);
            heading.querySelector('[aria-label="Dismiss automation menu"]').click();
            await waitFor(false, key);
            seen.add(key);
          }
          return results;
        },
        { id: track, checked: [...opened] },
      );
      for (const [key, target] of entries) {
        assert.ok(names.has(key), 'No agent address for ' + key);
        assert.ok(target === key || target === names.get(key), key + ' opened ' + target);
        opened.add(key);
      }
    }
    const view = { track, layout: 'both', pane: 'inserts' };
    if (alias === 'synth') {
      await call('console_view', view);
      await page.locator('[data-lane-key="midi.recorded"]').first().waitFor();
      await visit(page.locator('body'));
    }
    for (const panel of devices) {
      await call('console_view', { ...view, panel });
      await dialog.waitFor();
      if (alias === 'kit' && panel === 'instrument')
        await dialog.locator('[data-lane-key="sampler.loop"] select').selectOption('forward');
      await visit(dialog);
      if (panel === 'eq') {
        for (const band of await dialog.locator('.eq-bands button').all()) {
          await band.click();
          await visit(dialog);
        }
      }
      if (alias === 'pads' && panel === 'instrument') {
        for (const tab of await dialog.locator('[aria-label="Slice tools"] button').all()) {
          await tab.click();
          await visit(dialog);
          const next = dialog.getByLabel('Next slice');
          if (await next.isVisible()) {
            for (let i = 1; i < 4; i++) {
              await next.click();
              await visit(dialog);
            }
          }
        }
      }
      await call('console_view', { panel: 'close' });
      await dialog.waitFor({ state: 'hidden' });
    }
  }
  t.diagnostic('Distinct parameter menus opened ' + opened.size);
  assert.deepEqual(
    [...published].filter((k) => !opened.has(k)),
    [],
  );
  ok();
});

test('local Console tools · mode selection, live adjustment, protection of an unfinished pass and one undo', async (t) => {
  const { page, call, fail, ok } = await workspace(t);
  const later = (seconds) =>
    page.waitForFunction((time) => +document.querySelector('[aria-label="Console position"]')?.value > time, seconds);
  await call('open', { files: [{ name: 'probe.wav', base64: wav(26, 0.1, 16000).toString('base64') }] });
  const mode = (track, automationMode) => call('console_transport', { action: 'mode', track, automationMode });
  await call('console_edit', apply(lane('#1', 'pan', [0, 0], [5, 90])));
  await mode('master', 'latch');
  await mode('#1', 'write');
  const armed = await call('console_state');
  assert.deepEqual(
    armed.tracks.map((t) => t.automationMode),
    ['write', 'latch'],
  );
  await fail('console_transport', { action: 'play' });
  const adjust = { action: 'adjust', track: 'master', values: [{ key: 'gain', value: -9 }] };
  await fail('console_transport', adjust);
  await call('console_transport', { action: 'play', allowWrite: true });
  await later(0.16);
  await fail('console_transport', { ...adjust, values: [...adjust.values, { key: 'pan', value: 140 }] });
  assert.deepEqual((await call('console_state')).tracks.at(-1).writing, []);
  const current = await call('console_transport', adjust);
  assert.equal(current.revision, armed.revision);
  assert.equal(current.transport.automationPending, true);
  const live = await call('console_state');
  assert.deepEqual(
    live.tracks.map((t) => t.writing),
    [['pan'], ['gain']],
  );
  const level = await call('console_parameters', { track: 'master', key: 'gain' });
  assert.equal(level.controls[0].writing, true);
  assert.equal(level.controls[0].liveValue, -9);
  assert.equal(level.total, 0);
  await fail('console_edit', apply(stage), 'BUSY');
  await call('console_view', { pane: 'inserts', track: 'master', lane: 'gain' });
  await later(current.transport.seconds + 0.14);
  const result = await call('console_transport', { action: 'pause' });
  assert.notEqual(result.revision, armed.revision);
  assert.equal(result.transport.automationPending, false);
  const readback = await call('console_state');
  assert.equal(readback.history.undo, 'Record automation');
  assert.deepEqual(
    readback.tracks.map((t) => t.automationMode),
    ['read', 'latch'],
  );
  assert.deepEqual(
    readback.tracks.map((t) => t.writing),
    [[], []],
  );
  const points = await call('console_parameters', { track: 'master', key: 'gain' });
  assert.ok(points.points.some((p) => p.value === -9));
  await call('console_history', { action: 'undo' });
  assert.equal((await call('console_parameters', { track: 'master', key: 'gain' })).total, 0);
  assert.equal((await call('console_parameters', { track: '#1', key: 'pan' })).total, 2);
  ok();
});

test('timed rides cover all device families and the full 64-pad map through archive and reopen', async (t) => {
  const { call, page, ok } = await workspace(t);
  const rig = await call(
    'console_edit',
    edit([
      ...deviceRig(),
      { op: 'sample', track: '@pads', mode: 'slices', slice: { method: 'equal', count: 64, snap: false } },
    ]),
  );
  const checked = new Set();
  const expected = new Map();
  const operations = [];
  for (const alias of ['synth', 'bass', 'kit', 'pads', 'room']) {
    const track = rig.aliases[alias];
    const { controls, total } = await call('console_parameters', { track, previewId: rig.previewId, limit: 2048 });
    assert.equal(controls.length, total);
    const lanes = [];
    for (const c of controls) {
      if (checked.has(c.key) || c.min === c.max) continue;
      checked.add(c.key);
      const amount = c.type === 'number' ? c.step : 1;
      const n = c.base + amount <= c.max ? c.base + amount : Math.max(c.min, c.base - amount);
      assert.ok(Number.isFinite(n) && n !== c.base, JSON.stringify(c));
      const value = c.type === 'boolean' ? !!n : (c.choices?.[n] ?? n);
      lanes.push({ key: c.key, points: [{ time: 0.2, value }] });
    }
    if (!lanes.length) continue;
    expected.set(
      track,
      lanes.map((l) => l.key),
    );
    for (let n = 0; n < lanes.length; n += 128)
      operations.push({
        op: 'ride',
        mode: 'latch',
        track,
        range: { start: 0, end: 0.8 },
        lanes: lanes.slice(n, n + 128),
      });
  }
  const result = await call('console_edit', edit(operations, { previewId: rig.previewId }));
  assert.equal(
    result.results.reduce((n, r) => n + r.keys.length, 0),
    checked.size,
  );
  const { resource } = await call('console_export', { format: 'xpectrum', previewId: result.previewId });
  const { done, base64 } = await call('read', { id: resource.id, length: 3 * 1024 * 1024 });
  assert.ok(done);
  await page.reload();
  await page.evaluate(() => xpectrum.ready);
  await call('open', { files: [{ name: 'rides.xpectrum', base64 }] });
  const mix = await call('console_state');
  for (const [track, keys] of expected) {
    const channel = mix.tracks.find((t) => t.id === track);
    assert.equal(channel.automationMode, 'read');
    assert.deepEqual(channel.activeLanes.sort(), keys.sort());
    const { controls } = await call('console_parameters', { track, automatedOnly: true, at: 0.4, limit: 2048 });
    for (const c of controls) {
      assert.equal(c.automation, 'active', c.key);
      assert.ok(c.count >= 2, c.key);
    }
  }
  t.diagnostic(
    checked.size +
      ' distinct controls, including ' +
      [...checked].filter((k) => k.startsWith('sampler.pad.')).length +
      ' pad controls',
  );
  assert.ok(checked.has('sampler.pad.64.pan'));
  assert.equal([...checked].filter((k) => k.startsWith('sampler.pad.')).length, 64 * 6);
  assert.ok(checked.size >= 239 + 60 * 6); // baseline with four pads plus the remaining sixty
  ok();
});

// Route otherwise identical test signals into opposite ears. A linked
// move that lands even one sample late on either track breaks the null.
for (const fallback of [false, true])
  test(
    'linked agent faders stay sample-aligned through Touch and return · ' + (fallback ? 'MessagePort' : 'shared queue'),
    async (t) => {
      const { page, call, ok } = await workspace(t);
      if (fallback) {
        await page.addInitScript(() => Object.defineProperty(window, 'crossOriginIsolated', { value: false }));
        await page.reload();
        await page.evaluate(() => xpectrum.ready);
      }
      assert.equal(await page.evaluate(() => window.crossOriginIsolated), !fallback);
      const files = ['Left', 'Right'].map((label, j) => {
        const data = wav(15, 0, 24000);
        for (let i = 44 + 2 * j; i < data.length; i += 4) data.writeInt16LE(4096, i);
        return { name: label + '.wav', base64: data.toString('base64') };
      });
      await call('open', { files });
      await call('console_view', { pane: 'mixer', layout: 'mixer' });
      await observeMix(
        page,
        `
    class TestStereo extends AudioWorkletProcessor {
      n=0; error=0; last=-1; stable=0; level=-1; low=1; high=0
      process([[l,r]]){
        if(!l||!r)return true
        for(let i=0;i<l.length;i++){
          if(!this.n && l[i]<0.1)continue
          if(this.n++<sampleRate/20)continue
          this.error=Math.max(this.error,Math.abs(l[i]-r[i]))
          this.low=Math.min(this.low,l[i],r[i])
          this.high=Math.max(this.high,l[i],r[i])
          const v=l[i]*8
          const level=Math.abs(v-1)<0.001 ? 0 : Math.abs(v-0.25118864)<0.001 ? -12 : Math.abs(v-0.501187)<0.001 ? -6 : 42
          if(this.level!==level){this.stable=0;this.level=level}
          if(++this.stable>sampleRate/100 && level!==42 && level!==this.last){
            this.last=level
            this.port.postMessage({level,n:this.n,error:this.error,low:this.low,high:this.high})
          }
        }
        return true
      }
    }
  `,
      );
      const act = (action, args = {}) => call('console_transport', { action, ...args });
      const tracks = ['#1', '#2'];
      await act('mode', { modes: tracks.map((track) => ({ track, automationMode: 'touch' })) });
      await act('play');
      const check = async (level) => {
        try {
          await page.waitForFunction((goal) => window.transitions.at(-1)?.level === goal, level, { timeout: 5500 });
        } catch (e) {
          t.diagnostic(JSON.stringify(await page.evaluate(() => window.transitions)));
          throw e;
        }
      };
      const moves = (value) => tracks.map((track) => ({ track, values: [{ key: 'gain', value }] }));
      await check(0);
      const { gestureId } = await act('begin', { moves: moves(-12) });
      await check(-12);
      await act('move', { gestureId, moves: moves(-6) });
      await check(-6);
      await act('release', { gestureId });
      await check(0);
      const last = await page.evaluate(() => window.transitions.at(-1));
      await act('pause');
      assert.ok(last.error < 1e-7 && last.low > 0.029 && last.high < 0.126, JSON.stringify(last));
      const left = await call('console_parameters', { track: '#1', key: 'gain' });
      const right = await call('console_parameters', { track: '#2', key: 'gain' });
      assert.ok(left.points.length >= 4);
      assert.deepEqual(left.points, right.points);
      t.diagnostic('Peak absolute stereo difference ' + last.error + ' over ' + last.n + ' rendered frames');
      ok();
    },
  );
