import { meterPool } from './meterPool';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutomationClock } from './automationClock';
import { type Plan } from './graph';
import { MASTER, newStrip } from './model';
import { ConsoleProcessor, type Event, type Take } from './processor';
import { LivePeaks } from './peaks';
import { probe, roundTrip } from './latency';
import { constraints, inputChannels, devices, correction } from './devices';

function fixture() {
  const plan: Plan = {
    rate: 48000,
    frames: 1024,
    channels: [
      {
        id: MASTER,
        strip: newStrip(),
        muted: false,
        voices: [
          {
            first: 0,
            last: 1024,
            source: 1,
            delta: 0,
            gain: 1,
            fadeIn: 0,
            fadeOut: 0,
            fadeInElapsed: 0,
            fadeOutElapsed: 0,
          },
        ],
        routes: [],
      },
    ],
    bpm: 120,
    beats: 4,
    loop: false,
    click: false,
    start: 0,
    end: 1024,
  };
  const data = Float32Array.from({ length: 1024 }, (_, i) => i / 1024);
  const events: Event[] = [];
  const processor = new ConsoleProcessor(plan.rate, (e, transfer = []) =>
    events.push(structuredClone(e, { transfer })),
  );
  const load = () => processor.command({ type: 'load', plan, bank: new Map([[1, [data]]]) });
  load();
  const run = (length: number, start = 0) => {
    const out = [new Float32Array(length), new Float32Array(length)];
    processor.process(
      [Float32Array.from({ length }, (_, i) => start + i), Float32Array.from({ length }, (_, i) => -start - i)],
      out,
    );
    return out;
  };
  const take = (override: Partial<Take> = {}, blocks = 8) =>
    processor.command({
      type: 'take',
      pool: Array.from({ length: blocks }, () => [new Float32Array(512), new Float32Array(512)]),
      take: { origin: 0, lead: 0, correction: 0, inputs: [1, 0], length: 0, backing: true, ...override },
    });
  const pages = () => events.filter((e) => e.type === 'page');
  const recorded = (i: number) => pages().flatMap((e) => Array.from(e.page[i].slice(0, e.length)));
  return { processor, plan, data, events, load, run, take, pages, recorded };
}
test('cold startup cannot leak priming audio into effects, meters, capture or the first audible block', () => {
  for (const capture of [false, true]) {
    const render = (prime?: number) => {
      const { processor, data, events, plan, run, take, recorded } = fixture();
      events.length = 0;
      const { fx, curves } = plan.channels[0].strip;
      Object.assign(fx, {
        highpass: 80,
        bass: 3,
        room: 23,
        ratio: 4,
        threshold: -26,
        echo: 27,
        feedback: 18,
        delayMs: 2,
      });
      curves.gain = [
        { time: 0, value: -6 },
        { time: 0.01, value: 2 },
      ];
      processor.command({ type: 'tap', channel: MASTER });
      processor.command({ type: 'load', bank: new Map([[1, [data]]]), plan, prime });
      assert.deepEqual(
        events.map((e) => e.type),
        ['loaded'],
      );
      if (capture) take({ length: 1024 });
      else processor.command({ type: 'play', frame: 0 });
      const output = [run(99), run(372), run(553)];
      return { output, events, capture: recorded(0) };
    };
    assert.deepEqual(render(209), render());
  }
});
test('a mono input tap meters its own raw channel with monitoring off', () => {
  const { processor, take, run, events } = fixture();
  processor.command({ type: 'tap', channel: 'input/1', input: [1] });
  take({ backing: false });
  const out = run(2200);
  assert.ok(out.every((row) => row.every((value) => value === 0)));
  const tap = events.find((e) => e.type === 'tap');
  assert.ok(tap && tap.channel === 'input/1');
  assert.equal(tap.block[0][511], -511);
  assert.equal(tap.block[1][511], -511);
});
test('exact transport wrap even within a quantum, no accumulated error', () => {
  const { plan, processor, data, load, run } = fixture();
  plan.loop = true;
  plan.start = 54;
  plan.end = 143;
  load();
  processor.command({ type: 'play', frame: 54 });
  let at = 0;
  for (const n of [32, 127, 128, 600, 2048, 2307, 193]) {
    const out = run(n);
    for (const sample of out[0]) assert.equal(sample, data[54 + (at++ % 89)]);
  }
});
test('count-in, click, monitor and backing are excluded from the exact punched range', () => {
  const { plan, processor, take, events, load, run, recorded } = fixture();
  plan.click = true;
  load();
  processor.command({ type: 'monitor', level: 0.5, inputs: [0, 1] });
  take({ lead: 199, correction: 61, length: 523 });
  for (let i = 0; i < 900; i += 113) run(113, i);
  assert.deepEqual(
    recorded(0),
    Array.from({ length: 523 }, (_, i) => -260 - i),
  );
  assert.deepEqual(
    recorded(1),
    Array.from({ length: 523 }, (_, i) => 260 + i),
  );
  assert.equal(events.filter((e) => e.type === 'finished').length, 1);
});
test('headphones follow armed strip panning and gain while the two raw input channels remain identical', () => {
  const { plan, processor, take, load, run, recorded } = fixture();
  const strip = newStrip();
  strip.pan = -100;
  strip.gain = -6;
  plan.channels[0].voices = [];
  plan.channels.unshift({
    id: 'vox',
    strip,
    muted: false,
    voices: [],
    routes: [{ target: MASTER, level: 1, pre: false }],
  });
  load();
  processor.command({ type: 'monitor', level: 0.5, inputs: [0, 1] });
  take({ through: [{ track: 'vox', left: 1, right: 0 }] });
  run(128);
  const out = run(128, 128);
  assert.equal(out[0][0], Math.fround(-128 * 0.5 * 10 ** -0.3));
  assert.ok(out[1].every((x) => x === 0));
  processor.command({ type: 'monitor', level: 0, inputs: [0, 1] });
  run(128, 256);
  assert.ok(run(128, 384).every((row) => row.every((x) => x === 0)));
  processor.command({ type: 'finish' });
  assert.deepEqual(
    recorded(0),
    Array.from({ length: 512 }, (_, i) => -i),
  );
  assert.deepEqual(
    recorded(1),
    Array.from({ length: 512 }, (_, i) => i),
  );
});
test('manual stop flushes every sample including the final partial page exactly once', () => {
  const { processor, run, recorded, take, pages } = fixture();
  take({ lead: 27, correction: -10, backing: false });
  const out = run(1377);
  assert.ok(out[0].slice(27).every((x) => x === 0));
  processor.command({ type: 'finish' });
  processor.command({ type: 'finish' });
  assert.deepEqual(
    pages().map((e) => e.length),
    [512, 512, 336],
  );
  assert.deepEqual(
    recorded(1),
    Array.from({ length: 1360 }, (_, i) => i + 17),
  );
});
test('starved capture pool reports a partial take instead of splicing gaps', () => {
  const { take, run, events, recorded } = fixture();
  take({}, 1);
  run(600);
  assert.equal(recorded(1).length, 512);
  assert.match(events.find((e) => e.type === 'finished').warning, /could not store/);
});
test('tap sends unattenuated master to Meters and the device trim remains independent', () => {
  const { processor, run, plan, load, events } = fixture();
  plan.loop = true;
  load();
  processor.command({ type: 'tap', channel: MASTER });
  processor.command({ type: 'volume', level: 0.25 });
  processor.command({ type: 'play', frame: 0 });
  const out = run(2048);
  const tap = events.find((e) => e.type === 'tap');
  assert.equal(tap.block[1][512], 0.5);
  assert.equal(out[0][512], 0.125);
});
test('I/O defaults are unprocessed, explicit maps validate, and latency only affects overdubs', () => {
  const prefs = { ...devices(), rate: 48000, input: 'device', offsetMs: -5 };
  const c = constraints(prefs, ['0', '2,3']);
  assert.deepEqual(c.deviceId, { exact: 'device' });
  assert.deepEqual(c.channelCount, { ideal: 4 });
  assert.equal(c.autoGainControl, false);
  assert.equal(c.noiseSuppression, false);
  assert.equal(c.echoCancellation, false);
  assert.deepEqual(inputChannels('auto', 1), [0]);
  assert.throws(() => inputChannels('0,1', 1));
  const clock = { rate: 48000, base: 0.01, output: 0.01, input: 0.005, maxOutput: 2 };
  assert.equal(correction(prefs, clock, true), 960);
  assert.equal(correction(prefs, clock, false), -240);
});

test('selected input peaks follow each arm independently and ignore pre-roll', () => {
  const { take, run, events } = fixture();
  take({ lead: 141, length: 430 });
  run(1024);
  const event = events.find((e) => e.type === 'clock' && e.captured === 430);
  assert.ok(event?.type === 'clock');
  assert.deepEqual(Array.from(event.recordPeaks), [570, 570]);
});
test('the recording overview visits only visible peak bins, including a partial last bin', () => {
  const peaks = new LivePeaks();
  for (let i = 0; i < 200013; i++) peaks.add(i === 200011 || i === 80000 ? 1 : 0.2);
  const seen: number[] = [];
  peaks.visible(0.001, 0, 201, (_x, _w, v) => seen.push(v));
  assert.ok(seen.length <= 402);
  assert.equal(seen.filter((v) => v === 1).length, 2);
  assert.equal(seen.at(-1), 1);
  let n = 0;
  peaks.visible(2, 79998 * 2, 8, () => n++);
  assert.equal(n, 4);
});

test('the worklet probes only the left output and measures a sample-delayed physical input', () => {
  const { processor, events } = fixture();
  const spec = probe(48000);
  const input = new Float32Array(spec.frames);
  const offset = 3091;
  const loop = new Float32Array(input.length + offset + 137);
  processor.command({ type: 'calibrate', probe: spec, input, channel: 1 });
  for (let i = 0; i < input.length; i += 137) {
    const out = [new Float32Array(137), new Float32Array(137)];
    processor.process([new Float32Array(137), loop.subarray(i, i + 137)], out);
    assert.ok(out[0].every((x) => Math.abs(x) < 0.031));
    assert.ok(out[1].every((x) => x === 0));
    loop.set(out[0], i + offset);
  }
  const result = events.find((e) => e.type === 'latency');
  assert.equal(roundTrip(48000, result.input), offset);
});

test('pause resumes at the exact sample with effect history intact', () => {
  const { processor, plan, load, run, data } = fixture();
  Object.assign(plan.channels[0].strip.fx, { echo: 100, delayMs: 2, feedback: 0 });
  load();
  processor.command({ type: 'play', frame: 0 });
  run(315);
  processor.command({ type: 'pause' });
  assert.ok(run(87)[0].every((v) => !v));
  processor.command({ type: 'resume' });
  assert.equal(run(128)[0][0], data[315 - 96]);
});
test('a delayed meter worker does not interrupt the output or reset the loudness history', () => {
  const { processor, plan, data, load, events, run } = fixture();
  plan.loop = true;
  load();
  processor.command({ type: 'tap', channel: MASTER, pool: meterPool(plan.rate) });
  processor.command({ type: 'play', frame: 0 });
  for (let i = 0; i < 256; i++) {
    const output = run(1024);
    if (!i)
      assert.ok(
        events.find((e) => e.type === 'tap'),
        'first packet should leave immediately',
      );
    assert.deepEqual(output[0], data);
  }
  // Leave all packets outstanding for over five seconds, then drain.
  const packets = events.filter((e) => e.type === 'tap');
  assert.equal(packets.length, 256);
  for (const packet of packets) processor.command({ type: 'recycle', block: packet.block });
  for (let i = 0; i < 80; i++) run(1024);
  assert.equal(events.filter((e) => e.type === 'meterGap').length, 0);
  for (const rate of [44100, 48000, 88200, 96000, 192000]) {
    const pool = meterPool(rate);
    const frames = pool[0][0].length * pool.length;
    assert.ok(frames / rate >= (rate <= 48000 ? 6 : 2));
    assert.ok(frames * 8 <= 3 * 1024 * 1024);
  }
});

test('returning a meter block halfway through the next one preserves order and the tail', () => {
  const { processor, plan, load, run, events, data } = fixture();
  plan.loop = true;
  load();
  processor.command({ type: 'tap', channel: MASTER });
  processor.command({ type: 'play', frame: 0 });
  run(2181);
  const a = events.find((e) => e.type === 'tap');
  processor.command({ type: 'recycle', block: a.block });
  run(2000);
  processor.command({ type: 'pause' });
  const blocks = events.filter((e) => e.type === 'tap');
  assert.deepEqual(
    blocks.map((e) => e.block[0].length),
    [2048, 2048, 85],
  );
  for (const { block } of blocks.slice(1)) {
    for (let i = 0; i < block[0].length; i++) assert.equal(block[0][i], data[i % 1024]);
  }
});

test('a seek concurrent with natural end resumes from the requested frame and supersedes the earlier end event', () => {
  const { processor, run, events, data } = fixture();
  processor.command({ type: 'play', frame: 1010, serial: 5 });
  run(128);
  processor.command({ type: 'seek', frame: 110, playing: true, serial: 6 });
  const output = run(128);
  assert.deepEqual(output[0], data.slice(110, 238));
  const end = events.find((e) => e.type === 'end');
  const latest = events
    .slice()
    .reverse()
    .find((e) => e.type === 'clock');
  assert.equal(end.serial, 5);
  assert.equal(latest.serial, 6);
  assert.equal(latest.position, 110);
  assert.ok(latest.playing);
  processor.command({ type: 'pause', serial: 7 });
  processor.command({ type: 'seek', frame: 512, playing: false, serial: 8 });
  assert.ok(run(128)[0].every((x) => x === 0));
  processor.command({ type: 'resume', serial: 9 });
  assert.deepEqual(run(128)[0], data.slice(512, 640));
});

test('dry and post-insert input monitoring add no sample delay to an impulse and never color the recorded float data', () => {
  for (const through of [false, true]) {
    const { processor, events, take, recorded } = fixture();
    const plan = processor.mixer.plan;
    const strip = plan.channels[0].strip;
    strip.gain = -6;
    strip.fx.makeup = 3;
    strip.fx.ratio = 1;
    plan.channels[0].voices = [];
    processor.command({ type: 'load', plan, bank: new Map() });
    processor.command({ type: 'monitor', level: 0.5, inputs: [0, 1] });
    take({ inputs: [0, 1], length: 416, through: through ? [{ track: MASTER, left: 0, right: 1 }] : undefined });
    let frames = 0;
    const heard: number[] = [],
      raw: number[] = [];
    for (const count of [80, 128, 129, 79]) {
      const data = Float32Array.from({ length: count }, (_, i) => (i === count - 1 ? 1.2 : i === 0 ? -0.75 : 0));
      const out = [new Float32Array(count), new Float32Array(count)];
      processor.process([data, data], out);
      for (let j = 0; j < count; j++) {
        raw.push(data[j]);
        heard.push(out[0][j]);
        const expected = data[j] * (frames === 0 ? (j + 1) / count : 1) * 0.5 * (through ? 10 ** (-3 / 20) : 1);
        assert.ok(Math.abs(out[0][j] - expected) < 1e-6);
      }
      frames += count;
    }
    assert.deepEqual(recorded(0), raw);
    assert.deepEqual(recorded(1), raw);
    assert.equal(heard.length, 416);
    assert.ok(events.some((e) => e.type === 'finished' && !e.warning));
  }
});

test('the live automation cursor includes a partial final quantum and counts every short loop', () => {
  const { processor, plan, run, load } = fixture();
  const clock = new AutomationClock(true);
  const play = (serial: number, frame: number) => {
    clock.reset(serial, frame, 0, plan.rate);
    processor.command({ type: 'play', serial, frame, cursor: clock.cursor });
  };
  const cursor = () => {
    const { time, lap } = clock.read(plan, 0);
    return [Math.round(time * plan.rate), lap];
  };
  play(3, 576);
  run(255);
  assert.deepEqual(cursor(), [831, 0]);
  run(256);
  assert.deepEqual(cursor(), [1024, 0]);
  Object.assign(plan, { loop: true, start: 160, end: 400 });
  load();
  play(4, 222);
  run(989);
  assert.deepEqual(cursor(), [251, 4]);
  clock.reset(5, 300, 1, plan.rate);
  processor.command({ type: 'seek', frame: 300, serial: 5, playing: true });
  run(109);
  assert.deepEqual(cursor(), [169, 1]);
  processor.command({ type: 'pause', serial: 6 });
  run(224);
  assert.deepEqual(cursor(), [169, 1]);
});

test('a quick pause holds both the signal and its cursor before the port replies, then resumes the exact sample', () => {
  const { processor, plan, run, events } = fixture();
  const clock = new AutomationClock(true);
  clock.reset(3, 128, 0, plan.rate);
  processor.command({ type: 'play', serial: 3, frame: 128, cursor: clock.cursor });
  run(128);
  clock.hold();
  const held = clock.read(plan, 0);
  const previous = events.length;
  for (let i = 0; i < 16; i++) {
    assert.ok(run(128).every((p) => p.every((sample) => sample === 0)));
    assert.deepEqual(clock.read(plan, 0), held);
  }
  assert.equal(events.length, previous);
  processor.command({ type: 'pause', serial: 4 });
  clock.reset(5, 256, 0, plan.rate);
  processor.command({ type: 'resume', serial: 5 });
  const [out] = run(128);
  assert.equal(out[0], 0.25);
  assert.equal(Math.round(clock.read(plan, 0).time * plan.rate), 384);
});
