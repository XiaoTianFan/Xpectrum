import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { Rack, hasInsert } from './inserts';
import { newProject, newTrack, newStrip, type Insert, type Strip } from './model';
import { type InsertId, insertIds, insertTail, insertParameters, insertRange, toneShapes, resolveInsert } from './rack';
import { fftSize, observeRack, displayRack, RackScope, subscribeRack, type RackReading } from './rackMeter';
import { rackShape } from './rackSchema';
import { appendSend, sendAt, sendTargets } from './rackSends';
import { rackFrame, StereoSpectrum, transfer } from './rackDisplay';

const rate = 48000;
const fx = (options: Partial<Insert>): Insert => ({ ...newStrip().fx, ...options });
const point = (frame: number, value: number) => ({ time: frame / rate, value });
const configure = (options: Partial<Insert>, curves?: Strip['curves']) => {
  const rack = new Rack(rate);
  rack.configure(fx(options), true, curves);
  return rack;
};
const sample = (i: number) => Math.sin((i * 2 * Math.PI * 2023) / rate) * ((i % 940) / 950);
function render(rack: Rack, n = 9600, quantum = n) {
  const left = Float64Array.from({ length: n }, (_, i) => sample(i));
  const right = Float64Array.from({ length: n }, (_, i) => sample(i + 8) * -0.25);
  for (let i = 0; i < n; i += quantum)
    rack.process(left.subarray(i), right.subarray(i), Math.min(quantum, n - i), false, i);
  return { left, right };
}
function compare(a: Float64Array, b: Float64Array, eps = 0) {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++)
    if (!(Math.abs(a[i] - b[i]) <= eps)) assert.fail('Mismatch at frame ' + i + ' (' + a[i] + ' vs ' + b[i] + ')');
}
const order: InsertId[] = ['compressor', 'echo', 'reverb', 'eq'];
const complex = fx({
  order,
  bass: -3,
  body: 5,
  presence: -4,
  midHz: 314,
  mid: 5,
  lowpass: 12000,
  threshold: -22,
  ratio: 3,
  knee: 7,
  makeup: 1,
  blend: 80,
  echo: 42,
  delayMs: 12,
  feedback: 82,
  pingPong: 72,
  echoTone: 3900,
  room: 33,
  decay: 0.5,
  predelay: 13,
  roomWidth: 140,
  damping: 8000,
});
const curves = {
  'fx.eqAmount': [point(0, 60), point(4813, 7), point(7580, 100)],
  'fx.midHz': [point(11, 3500), point(3704, 380), point(4992, 15100)],
  'fx.compressorOn': [point(0, 1), point(3045, 0), point(4496, 1)],
  'fx.threshold': [point(0, -15), point(7094, -52)],
  'fx.delayMs': [point(225, 20), point(4205, 5)],
  'fx.room': [point(1201, 2), point(9003, 53)],
  'fx.predelay': [point(1003, 0), point(5100, 6)],
  'fx.damping': [point(10, 11000), point(7047, 700)],
  'fx.roomWidth': [point(2103, 0), point(8233, 200)],
};
test('legacy neutral settings bypass the rack, new controls are checked and described consistently', () => {
  const defaults = fx({});
  assert.equal(hasInsert(defaults), false);
  assert.equal(hasInsert(complex), true);
  assert.equal(hasInsert(defaults, { 'fx.room': [point(0, 10)] }), true);
  assert.equal(hasInsert(defaults, { gain: [point(0, 10)] }), false);
  assert.equal(hasInsert(fx({ ...complex, enabled: false })), false);
  assert.deepEqual(resolveInsert(defaults).order, insertIds);
  const pars = insertParameters(defaults);
  assert.equal(new Set(pars.map((p) => p.key)).size, pars.length);
  for (const p of pars) {
    const range = insertRange(p.key);
    assert.equal(range.initial, p.value, p.key);
    assert.ok(p.min <= p.value && p.value <= p.max);
  }
  const validation = z.object(rackShape);
  for (const valid of [defaults, complex, resolveInsert(defaults)]) assert.ok(validation.safeParse(valid).success);
  for (const invalid of [
    { order: [] },
    { order: ['eq', 'eq', 'echo', 'compressor'] },
    { order: ['eq', 'chorus', 'echo', 'compressor'] },
    { roomWidth: 201 },
    { eqAmount: true },
    { midShape: 'fuzz' },
    { trebleOn: 1 },
    { bodyHz: NaN },
  ])
    assert.equal(validation.safeParse(invalid).success, false);
});
test('automated filter topology matches all six Editor EQ responses with constant curves', () => {
  for (const shape of toneShapes)
    for (const gain of [-8, 9]) {
      const config = fx({ midShape: shape, mid: gain, midHz: 3200, midQ: 2.2, eqAmount: 89 });
      const fixed = render(configure(config), 2048);
      const moving = render(configure(config, { 'fx.midHz': [point(46, 3200)] }), 2048, 127);
      compare(fixed.left, moving.left, 1e-10);
      compare(fixed.right, moving.right, 1e-10);
    }
});
test('arming a lane at its existing value or clearing it preserves high-Q stereo history in both EQs', () => {
  for (const shape of toneShapes) {
    const manual = fx({
      highpass: 8,
      bassHz: 33,
      bass: 7,
      bassQ: 2.3,
      midShape: shape,
      midHz: 230,
      mid: 9,
      midQ: 12,
      lowpass: 11000,
      eqAmount: 83,
    });
    const longer = { 'fx.midHz': [point(0, 230), point(28000, 230), point(32000, 640)] };
    const input = Float64Array.from(
      { length: 26000 },
      (_, i) => 0.09 * Math.sin((i * 2 * Math.PI * 230) / rate) + 0.03 * Math.cos((i * 2 * Math.PI * 33) / rate),
    );
    const run = (edit: boolean) => {
      const rack = configure(manual);
      const l = input.slice(),
        r = input.map((v, i) => v * 0.4 - 0.012 * Math.sin(i * 0.008));
      const block = (t: number, n: number) => rack.process(l.subarray(t), r.subarray(t), n, false, t);
      block(0, 16027);
      if (edit) rack.configure(manual, false, longer);
      block(16027, 118);
      block(16145, 5019);
      if (edit) rack.configure(manual, false);
      block(21164, 4836);
      return { l, r };
    };
    const saved = run(false),
      updated = run(true);
    compare(saved.l, updated.l, 1e-8);
    compare(saved.r, updated.r, 1e-8);
  }
});

test('consecutive rack revisions before one callback transfer only the last audible bank', () => {
  const f = fx({ mid: 13, midHz: 78, midQ: 4 });
  const next = fx({ highpass: 3200, mid: 0.1, midHz: 35 });
  const measure = (staged: boolean, moving: boolean) => {
    const match = { 'fx.mid': [point(0, 13)] };
    const rack = configure(f, moving ? match : undefined);
    const l = Float64Array.from({ length: 8000 }, (_, i) => Math.sin((i * 78 * 2 * Math.PI) / rate));
    const r = l.slice();
    rack.process(l, r, 4356);
    if (staged) rack.configure(next, false);
    if (moving) rack.configure(f, false, match);
    else rack.configure(next, false, { 'fx.midHz': [point(0, 35)] });
    rack.process(l.subarray(4356), r.subarray(4356), 3644, false, 4356);
    return l;
  };
  for (const moving of [true, false]) compare(measure(true, moving), measure(false, moving), 1e-10);
});

test('actual signal follows insert order and per-slot bypass', () => {
  const source = fx({ body: 9, bodyHz: 2000, threshold: -25, ratio: 5 });
  const a = render(configure(source));
  const b = render(configure({ ...source, order }));
  assert.ok(a.left.some((v, i) => Math.abs(v - b.left[i]) > 0.01));
  const bypassed = render(configure({ ...complex, reverbOn: false, eqOn: false, compressorOn: false, echoOn: false }));
  const dry = render(configure({}));
  compare(bypassed.left, dry.left);
  compare(bypassed.right, dry.right);
  compare(render(configure({ ...source, eqOn: false })).left, render(configure({ ...source, body: 0 })).left);
});
test('automated EQ, compressor, delay, and reverb null across offline, irregular and device quanta and on reset', () => {
  const reference = render(configure(complex, curves));
  assert.ok(reference.left.every((v) => Number.isFinite(v) && Math.abs(v) < 10));
  for (const q of [1, 127, 128, 2048]) {
    const rack = configure(complex, curves);
    const result = render(rack, 9600, q);
    compare(result.left, reference.left);
    compare(result.right, reference.right);
    rack.reset();
    compare(render(rack, 9600, q + 3).left, reference.left);
  }
});
test('compressor is stereo-linked, follows the knee, and offers true dry/wet blend', () => {
  const run = (blend: number, knee: number) => {
    const rack = configure({ blend, knee, threshold: -20, ratio: 4, attack: 0.1 });
    const l = new Float64Array(4096).fill(0.1),
      r = new Float64Array(4096).fill(-0.02);
    rack.process(l, r, l.length);
    const i = l.length - 1;
    assert.ok(Math.abs(r[i] / l[i] + 0.2) < 1e-12);
    return l[i];
  };
  const hard = run(100, 0),
    soft = run(100, 12);
  assert.equal(hard, 0.1);
  assert.ok(Math.abs(soft - 0.1 * 10 ** ((-(12 / 8) * 0.75) / 20)) < 1e-12);
  assert.ok(Math.abs(run(50, 12) - (soft + hard) * 0.5) < 1e-12);
  assert.equal(run(0, 12), hard);
});
test('delay crossfeeds subsequent repeats and reverb pre-delay offsets the room without moving dry signal', () => {
  const impulse = (config: Partial<Insert>) => {
    const l = new Float64Array(5000),
      r = new Float64Array(5000);
    l[0] = 1;
    configure(config).process(l, r, l.length);
    return { l, r };
  };
  const ping = impulse({ echo: 100, delayMs: 10, feedback: 50, pingPong: 100 });
  assert.equal(ping.l[480], 1);
  assert.equal(ping.r[960], 0.5);
  assert.equal(ping.l[1440], 0.25);
  const base = impulse({ room: 60 });
  const room = impulse({ room: 60, predelay: 20 });
  assert.equal(room.l[0], 0.4);
  compare(base.l.subarray(1, -960), room.l.subarray(961));
  const mono = impulse({ room: 100, roomWidth: 0 });
  compare(mono.l, mono.r, 1e-13);
  const length = insertTail({
    ...newStrip(),
    fx: fx({ room: 50, decay: 2, predelay: 100 }),
    curves: { 'fx.decay': [point(10, 1), point(20, 3)] },
  });
  assert.ok(Math.abs(length - 4.3) < 1e-10);
});
test('only the visible plugin taps its own pre/post signal, including neutral strips', () => {
  const scope = new RackScope();
  const source = configure({ makeup: 6, mid: 5, order });
  const other = configure({});
  const nodes = new Map([
    ['voice', { rack: source }],
    ['piano', { rack: other }],
  ]);
  let called = 0;
  let data: RackReading;
  const close = subscribeRack((target) => {
    scope.watch(target);
    scope.attach(nodes);
  });
  const release = observeRack({ track: 'voice', insert: 'eq' }, (r) => {
    called++;
    data = r;
  });
  assert.equal(other.observing, false);
  assert.equal(source.observing, true);
  const { left, right } = render(source, 4097, 128);
  const pre = render(configure({ makeup: 6 }), 4097, 128);
  displayRack(scope.read());
  assert.equal(called, 1);
  for (let i = 0; i < fftSize; i++) {
    const j = (i + data.cursor) % fftSize;
    assert.equal(data.input[j], Math.fround(pre.left[i + 2049]));
    assert.equal(data.output[j], Math.fround(left[i + 2049]));
    assert.equal(data.output[fftSize + j], Math.fround(right[i + 2049]));
  }
  assert.equal(scope.read()?.frames, 0);
  assert.equal(scope.read(), undefined);
  const neutral = observeRack({ track: 'piano', insert: 'compressor' }, (r) => {
    data = r;
  });
  release();
  assert.equal(source.observing, false);
  assert.equal(other.observing, true);
  render(other, 128);
  displayRack(scope.read());
  assert.equal(data.input, undefined);
  assert.equal(data.peakOut, data.peakIn);
  assert.ok(data.peakIn > 0);
  neutral();
  assert.equal(other.observing, false);
  close();
});

test('shape choices use named, integer lanes with the same static EQ as a selected shape', () => {
  const shape = insertRange('fx.midShape');
  assert.deepEqual(shape.choices, ['Bell', 'Low shelf', 'High shelf', 'Low cut', 'High cut', 'Notch']);
  for (const [index, type] of toneShapes.entries()) {
    const expected = render(configure({ midShape: type, mid: 4 }), 4096);
    const result = render(configure({ mid: 4 }, { 'fx.midShape': [point(0, index)] }), 4096, 91);
    compare(expected.left, result.left, 1e-10);
  }
});

test('rapid shape changes, colliding points, seeks and overlapping EQ lanes stay finite and deterministic', () => {
  const lane = {
    'fx.midShape': [point(19, 1), point(202, 2), point(202, 4), point(222, 0), point(314, 5), point(502, 3)],
    'fx.midQ': [point(0, 0.1), point(89, 18), point(120, 1.1), point(640, 3)],
    'fx.midHz': [point(9, 5000), point(122, 25), point(660, 10000)],
    'fx.eqOn': [point(30, 1), point(107, 0), point(255, 1)],
    'fx.enabled': [point(30, 1), point(244, 0), point(329, 1)],
  };
  const rack = configure({ mid: 10 }, lane),
    reference = render(rack, 4096, 128);
  assert.ok(reference.left.every((v) => Number.isFinite(v) && Math.abs(v) < 20));
  for (const q of [1, 111, 2048]) {
    rack.reset();
    const result = render(rack, 4096, q);
    compare(reference.left, result.left);
    compare(reference.right, result.right);
  }
  rack.reset();
  const l = Float64Array.from({ length: 1024 }, (_, i) => sample(i)),
    r = l.slice();
  rack.process(l, r, 1024, false, 999);
  const steady = configure({ mid: 10, midHz: 10000, midQ: 3, midShape: 'highpass' });
  compare(l, render(steady, 1024).left, 1e-10);
});

test('automated bypass and filter switches start at the knot without a step in output', () => {
  for (const [key, config] of [
    ['fx.compressorOn', { makeup: 6 }],
    ['fx.echoOn', { echo: 100, delayMs: 500 }],
    ['fx.reverbOn', { room: 95 }],
    ['fx.eqOn', { highpass: 1000 }],
    ['fx.enabled', { makeup: 6, highpass: 1000 }],
    ['fx.midShape', { midHz: 1000, midShape: 'highpass' }],
  ] as const) {
    const change = 385;
    const rack = configure(config, { [key]: [point(0, key === 'fx.midShape' ? 3 : 1), point(change, 0)] });
    const l = new Float64Array(768).fill(0.5),
      r = l.slice();
    rack.process(l, r, l.length);
    assert.ok(Math.abs(l[change] - l[change - 1]) < 0.0001, key + ' stepped at bypass');
    for (let i = change; i < l.length; i++) assert.ok(Math.abs(l[i] - l[i - 1]) < 0.03, key + ' step at ' + i);
    assert.ok(Math.abs(l[l.length - 1] - 0.5) < 1e-10, key + ' bypass did not settle');
  }
});

test('live insert edits crossfade the audible state on a held signal, including the last lane leaving the rack', () => {
  const constant = (rack: Rack, start: number, n: number) => {
    const l = new Float64Array(n).fill(0.2),
      r = l.slice();
    rack.process(l, r, n, false, start);
    compare(l, r);
    return l;
  };
  for (const [key, patch, original, entry, target] of [
    ['fx.enabled', { makeup: 6 }, 1, 0, 0.2],
    ['fx.compressorOn', { makeup: 6 }, 1, 0, 0.2],
    ['fx.makeup', { makeup: 6 }, 6, -6, 0.2 * 10 ** (-6 / 20)],
    ['fx.echoOn', { echo: 100, delayMs: 500 }, 1, 0, 0.2],
    ['fx.reverbOn', { room: 95, predelay: 150 }, 1, 0, 0.2],
    ['fx.eqOn', { highpass: 1500 }, 1, 0, 0.2],
    ['fx.midShape', { midHz: 1250, midShape: 'highpass' }, toneShapes.indexOf('highpass'), 0, 0.2],
    ['fx.bass', { bass: 6, bassHz: 1200 }, 6, -6, 0.2 * 10 ** (-6 / 20)],
  ] as const) {
    const manual = fx(patch);
    const rack = configure(patch);
    const initial = constant(rack, 0, 2048).at(-1);
    const next = (time: number, value: number, curves?: Strip['curves']) => {
      rack.configure(manual, false, curves);
      const out = constant(rack, time, 1024);
      assert.ok(Math.abs(out[0] - last) < 1e-6, key + ' jumped from ' + last + ' to ' + out[0]);
      for (let i = 1; i < out.length; i++) assert.ok(Math.abs(out[i] - out[i - 1]) < 0.009, key + ' stepped at ' + i);
      last = out.at(-1);
      assert.ok(Math.abs(last - value) < 1e-5, key + ' settled at ' + last + ' expected ' + value);
    };
    let last = initial;
    const active = { [key]: [point(0, entry)] };
    next(2048, target, active);
    next(3072, initial, { [key]: [point(0, original)] });
    next(4096, target, active);
    next(5120, initial);
  }
});

test('adding an EQ bypass point during playback preserves the ringing state and has no impact on a fresh render', () => {
  const boost = { 'fx.mid': [point(0, 6)] },
    off = { ...boost, 'fx.eqOn': [point(0, 0)] };
  const f = fx({ midHz: 440 }),
    rack = configure(f, boost);
  const tone = (i: number) => 0.1 * Math.sin((i * 440 * 2 * Math.PI) / rate);
  const block = (t: number, n: number) => {
    const l = Float64Array.from({ length: n }, (_, i) => tone(i + t));
    rack.process(l, l.slice(), n, false, t);
    return l;
  };
  const warm = block(0, 3840);
  rack.configure(f, false, off);
  const out = block(3840, 512);
  assert.ok(Math.abs(warm.at(-1) - out[0]) < 0.012, 'audible discontinuity');
  for (let i = 1; i < out.length; i++) assert.ok(Math.abs(out[i] - out[i - 1]) < 0.015, 'click at ' + i);
  assert.ok(Math.abs(out.at(-1) - tone(4351)) < 1e-9);
  rack.configure(f, false, boost);
  rack.reset();
  const compareFirst = block(0, 512);
  compare(compareFirst, warm.subarray(0, 512), 1e-12);
});

test('automating delay time live keeps old taps across control boundaries and yields to the next sweep', () => {
  const f = fx({ echo: 100, feedback: 0, delayMs: 5 });
  const varying = { 'fx.threshold': [point(0, -14), point(7000, -1)] };
  const rack = configure(f);
  const tone = (i: number) => Math.fround(0.1 * Math.sin((i * 500 * 2 * Math.PI) / rate));
  let t = 0;
  const run = (n: number) => {
    const l = Float64Array.from({ length: n }, (_, i) => tone(i + t));
    rack.process(l, l.slice(), n, false, t);
    t += n;
    return l;
  };
  run(2048);
  const change = (from: number, to: number, lane: boolean) => {
    rack.configure(f, false, lane ? { ...varying, 'fx.delayMs': [point(0, to)] } : undefined);
    const start = t;
    const out = Float64Array.from([...run(121), ...run(320)]);
    assert.ok(Math.abs(out[0] - tone(start - from * 48)) < 1e-9, 'jumped to new tap');
    for (let i = 1; i < out.length; i++)
      assert.ok(Math.abs(out[i] - out[i - 1]) < 0.008, 'delay switched abruptly at ' + i);
    assert.ok(Math.abs(out.at(-1) - tone(t - 1 - to * 48)) < 1e-9, 'delay did not settle');
  };
  change(5, 6, true);
  change(6, 7, true);
  change(7, 6, true);
  change(6, 5, false);
});

test('live room width change preserves the current stereo field at the boundary', () => {
  const f = fx({ room: 100, roomWidth: 145 });
  const room = configure(f);
  const control = configure(f);
  render(room, 6107);
  render(control, 6107);
  room.configure(f, false, { 'fx.roomWidth': [point(0, 0)] });
  const frame = (rack: Rack) => {
    const l = new Float64Array(900),
      r = l.slice();
    rack.process(l, r, l.length, false, 6107);
    return l.map((x, i) => x - r[i]);
  };
  const prior = frame(control),
    current = frame(room);
  assert.ok(Math.abs(prior[0]) > 0.0001);
  assert.ok(Math.abs(prior[0] - current[0]) < 1e-12, 'width jumped on the first sample');
  assert.ok(
    current.slice(384).every((v) => Math.abs(v) < 1e-12),
    'reverb did not reach mono',
  );
});

test('editing a future insert point preserves an in-flight sweep across partial callbacks', () => {
  const f = fx({ midHz: 340 });
  const run = (change: boolean) => {
    const curves = {
      'fx.mid': [point(0, -9), point(103, 12), point(503, 3)],
      'fx.makeup': [point(0, -5), point(182, 8), point(413, 0)],
    };
    const rack = configure(f, curves);
    const l = Float64Array.from({ length: 260 }, (_, i) => sample(i + 96));
    const r = l.slice();
    rack.process(l, r, 45);
    if (change) rack.configure(f, false, { ...curves, 'fx.mid': [...curves['fx.mid'], point(530, 6)] });
    rack.process(l.subarray(45), r.subarray(45), l.length - 45, false, 45);
    return l;
  };
  compare(run(true), run(false), 1e-10);
});

test('meter display uses calibrated stereo power even for opposite phase channels', () => {
  const ring = new Float32Array(fftSize * 2);
  const cursor = 1089;
  for (let i = 0; i < fftSize; i++) {
    const j = (i + cursor) % fftSize;
    const v = Math.sin((i * 23 * Math.PI * 2) / fftSize) * 0.5;
    ring[j] = v;
    ring[j + fftSize] = -v;
  }
  const meter = new StereoSpectrum();
  meter.analyse(ring, cursor, meter.input);
  assert.ok(Math.abs(meter.input[23] + 6.0206) < 1e-4);
  ring.fill(0, fftSize);
  meter.analyse(ring, cursor, meter.output);
  assert.ok(Math.abs(meter.output[23] + 9.0309) < 1e-4);
});
test('displayed compressor transfer matches measured steady output including knee and parallel blend', () => {
  const config = fx({ makeup: 1.5, threshold: -21, ratio: 3, knee: 12, blend: 73, attack: 0.2 });
  for (const db of [-60, -28, -27, -24, -21, -17, -15, -13, 0]) {
    const l = new Float64Array(4096).fill(10 ** (db / 20)),
      r = l.slice();
    configure(config).process(l, r, l.length);
    const level = 20 * Math.log10(l[l.length - 1]);
    assert.ok(Math.abs(level - transfer(db, resolveInsert(config))) < 1e-8);
  }
});

test('quick sends create a complete route in one transaction and exclude duplicate outputs and feedback', () => {
  const p = newProject();
  const voice = newTrack('audio', 1),
    bus = newTrack('bus', 1),
    aux = newTrack('aux', 1, 'Aux 2');
  p.tracks.unshift(voice, bus, aux);
  voice.output = bus.id;
  const master = p.tracks.at(-1);
  assert.deepEqual(sendTargets(p.tracks, voice.id), [aux]);
  assert.equal(appendSend(p, voice.id, bus.id), p);
  assert.equal(appendSend(p, voice.id, master.id), p);
  assert.equal(appendSend(p, master.id), p);
  const shared = appendSend(p, bus.id, aux.id);
  assert.equal(appendSend(shared, bus.id, aux.id), shared);
  assert.equal(appendSend(shared, aux.id, bus.id), shared);
  assert.deepEqual(sendTargets(shared.tracks, aux.id), []);
  const extra = appendSend(shared, voice.id);
  const created = extra.tracks.at(-2);
  assert.equal(created.name, 'Aux 3');
  assert.deepEqual(extra.tracks[0].sends, [{ to: created.id, gain: -12, pre: false }]);
  assert.equal(shared.tracks[0].sends.length, 0);
  assert.equal(shared.tracks.length, 4);
});

test('send controls follow continuous gain and discrete pre-fader automation separately', () => {
  const s = { to: 'out', gain: -18, pre: true };
  const strip = newStrip();
  assert.equal(sendAt(s, strip, 0).gain, -18);
  strip.curves['send.out.gain'] = [point(64, -4), point(192, -12)];
  strip.curves['send.out.pre'] = [point(64, 0), point(159, 1), point(320, 0)];
  assert.equal(sendAt(s, strip, 0).pre, false);
  assert.equal(sendAt(s, strip, 128 / rate).gain, -8);
  assert.equal(sendAt(s, strip, 158 / rate).pre, false);
  assert.equal(sendAt(s, strip, 159 / rate).pre, true);
  assert.equal(sendAt(s, strip, 320 / rate).pre, false);
  assert.equal(sendAt(s, strip, 999 / rate).gain, -12);
  assert.equal(s.gain, -18);
});

test('extreme sweeps remain finite at phone, music and high sample rates', () => {
  const lanes = {
    'fx.trebleQ': [point(0, 18), point(3333, 0.1)],
    'fx.trebleHz': [point(0, 20000), point(31, 20), point(365, 20000), point(4001, 20)],
    'fx.treble': [point(0, -18), point(291, 18), point(2198, -18)],
    'fx.trebleShape': [point(0, 2), point(771, 1), point(1397, 3), point(2408, 5)],
  };
  for (const sampleRate of [8000, 44100, 48000, 96000]) {
    const rack = new Rack(sampleRate);
    rack.configure(fx({ bass: 2 }), true, lanes);
    const a = render(rack, 12288, 85);
    assert.ok(a.left.every(Number.isFinite));
    rack.reset();
    const b = render(rack, 12288, 2048);
    compare(a.left, b.left);
    compare(a.right, b.right);
  }
});

test('insert reports retain transients between display frames and isolate bypass, silence and track changes', () => {
  const controls = resolveInsert({ ...newStrip().fx, enabled: true, eqOn: true });
  const a: RackReading = {
    track: 'piano',
    insert: 'eq',
    rate: 48000,
    frames: 1280,
    cursor: 12,
    controls,
    input: new Float32Array([1]),
    peakIn: 0.9,
    peakOut: 0.2,
    reduction: 3,
  };
  const b: RackReading = { ...a, input: new Float32Array([0.4]), peakIn: 0.3, peakOut: 0.55, cursor: 56, reduction: 0 };
  const c = rackFrame(rackFrame(undefined, a), b);
  assert.equal(c.peakIn, a.peakIn);
  assert.equal(c.peakOut, b.peakOut);
  assert.equal(c.reduction, 3);
  assert.equal(c.input, b.input);
  assert.equal(c.cursor, 56);
  assert.equal(b.peakIn, 0.3);
  for (const next of [
    { ...b, frames: 0 },
    { ...b, track: 'lead' },
    { ...b, controls: { ...controls, enabled: false } },
    { ...b, controls: { ...controls, eqOn: false } },
  ]) {
    assert.equal(rackFrame(c, next), next);
  }
});
