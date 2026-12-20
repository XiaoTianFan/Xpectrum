import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { SelectionArea } from '../../store';
import { PAGE_SIZE, PcmAudio } from './pcm';
import { PlaybackLoop, adjacentBoundary, selectionSpans, sharesTimeline } from './playbackLoop';
import { PlaybackWindow } from './playbackWindow';

function region(startX: number, endX: number, options: Partial<SelectionArea> = {}): SelectionArea {
  return { id: 'r', type: 'time', startX, endX, startY: 0, endY: 1, ...options };
}

test('loop spans merge overlaps and touching edges, skip gaps and use the entire time projection', () => {
  assert.deepEqual(selectionSpans([region(.12, .1201), region(.9999, 1)], 1000), [
    { start: 120, end: 121 }, { start: 999, end: 1000 },
  ]);
  assert.deepEqual(selectionSpans([region(0, 1)], 0), []);
  const points = [.6, .4, .8, .6].map(x => ({ x, y: .25 }));
  assert.deepEqual(selectionSpans([
    region(.96, .88), region(.60, .60, { type: 'lasso', points }),
    region(.19, .15), region(.06, .15, { type: 'rectangle' }), region(.09, .10),
  ], 1000), [{ start: 60, end: 190 }, { start: 400, end: 800 }, { start: 880, end: 960 }]);
  assert.deepEqual(selectionSpans([
    region(.60, .60, { type: 'brush', points, brushSizeXNorm: .1 }),
  ], 1000), [{ start: 350, end: 850 }]);
  for (const regions of [[], [region(.6, .6)], [region(.2, .3, { type: 'frequency' })]]) {
    assert.deepEqual(selectionSpans(regions, 1000), [{ start: 0, end: 1000 }]);
  }
});

test('the cursor maps a continuous audio clock to each selected interval, including at the file end', () => {
  const pcm = PcmAudio.fromChannels([new Float32Array(100)], 48000);
  const loop = new PlaybackLoop(pcm, [region(1, .96), region(.2, .23)]);
  assert.equal(loop.period, 7);
  assert.deepEqual([0, 2, 3, 6, 7, 10, 7000000001].map(n => loop.sampleAt(n)), [20, 22, 96, 99, 20, 96, 21]);
  assert.deepEqual([0, 21, 23, 50, 96, 99, 100].map(n => loop.offsetAt(n)), [0, 1, 0, 0, 3, 6, 0]);
});

type Message = { type: string; session: number; playedFrom: number; samples: number; channels?: Float32Array[] };

async function worklet() {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js', import.meta.url), 'utf8');
  const replies: Message[] = [];
  const port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (data: Message, transfer?: ArrayBuffer[]) => replies.push(structuredClone(data, { transfer })),
  };
  let processor: { process(inputs: unknown[], outputs: Float32Array[][]): void };
  runInNewContext(script, {
    sampleRate: 48000, AudioWorkletProcessor: class { port = port; },
    registerProcessor(_name, ctor) { processor = new ctor(); },
  });
  return {
    replies,
    send: (data: unknown) => port.onmessage!({ data: structuredClone(data) }),
    render(frames = 128) {
      const output = [new Float32Array(frames), new Float32Array(frames)];
      processor.process([], [output]);
      return output;
    },
  };
}

for (const streamed of [false, true]) {
  test((streamed ? 'streamed' : 'resident') + ' loops join samples across gaps and pages without silence or duplicate meter reports', async () => {
    const { replies, send, render } = await worklet();
    const n = PAGE_SIZE * 3;
    const left = Float32Array.from({ length: n }, (_, i) => (i + 1) / 65536);
    const right = left.map(x => -x);
    const pcm = PcmAudio.fromChannels([left, right], 48000);
    const a = PAGE_SIZE - 9;
    const loop = new PlaybackLoop(pcm, [region(1, (n - 5) / n), region(a / n, (a + 26) / n)]);
    const expected = [...left.slice(a, a + 26), ...left.slice(-5)];
    const offset = 29;
    const queue = new PlaybackWindow(loop, offset);
    function enqueue(recycled?: Float32Array[]) {
      const part = queue.next(recycled);
      assert.ok(part);
      send({ type: 'block', session: 9, ...part });
    }
    if (streamed) {
      send({ type: 'play', streamLength: loop.length, session: 9, offsetSamples: offset });
      assert.ok(render()[0].every(v => !v));
      enqueue();
      enqueue();
    } else {
      send({ type: 'load', channels: [left, right], length: n });
      send({ type: 'play', ranges: loop.ranges, session: 9, offsetSamples: offset });
    }
    let played = offset;
    let reported = offset;
    let messages = 0;
    for (let i = 0; i < 1051; i++) {
      const [l, r] = render(137);
      for (let j = 0; j < l.length; j++) {
        const value = expected[played++ % expected.length];
        if (l[j] !== value || r[j] !== -value) assert.fail('Incorrect sample ' + played);
      }
      for (const message of replies) {
        if (message.type === 'consumed') enqueue(message.channels);
        if (message.type === 'position') {
          assert.equal(message.playedFrom, reported);
          const slice = loop.read(0, reported, message.samples - reported);
          for (const sample of slice) assert.equal(sample, expected[reported++ % expected.length]);
          messages++;
        }
        assert.notEqual(message.type, 'ended');
      }
      replies.length = 0;
    }
    assert.ok(messages > 65 && messages < 80);
    send({ type: 'pause' });
    assert.equal(replies.at(-1)?.samples, played);
    assert.ok(render()[0].every(x => !x));
    if (!streamed) {
      send({ type: 'play', session: 10, offsetSamples: n - 2 });
      assert.deepEqual([...render(4)[0]], [...left.slice(-2), 0, 0]);
      assert.equal(replies.at(-1)?.type, 'ended');
    }
  });
}

test('a one-sample loop reuses its output storage and sends no per-wrap messages', async () => {
  const { send, render, replies } = await worklet();
  const signal = new Float32Array([.5, .75, -.125, -.25]);
  const loop = new PlaybackLoop(PcmAudio.fromChannels([signal], 48000), [region(.5, .75)]);
  const data = new Float32Array(65536);
  const block = loop.read(0, 351, data.length, data);
  assert.equal(block.buffer, data.buffer);
  assert.ok(block.every(s => s === -.125));
  send({ type: 'load', channels: [signal], length: signal.length });
  send({ type: 'play', session: 7, ranges: loop.ranges, offsetSamples: 0 });
  for (let i = 0; i < 15; i++) assert.ok(render()[0].every(s => s === -.125));
  assert.equal(replies.filter(r => r.type === 'position').length, 1);
});

test('a continuous switch requires the same source times and sample rate, even across different file lengths', () => {
  const a = PcmAudio.fromChannels([new Float32Array(1000)], 48000);
  const b = PcmAudio.fromChannels([new Float32Array(500)], 48000);
  const c = PcmAudio.fromChannels([new Float32Array(1000)], 44100);
  const loop = new PlaybackLoop(a, [region(.1, .2), region(.3, .4)]);
  assert.ok(sharesTimeline(a, b));
  assert.ok(!sharesTimeline(a, c));
  assert.ok(!sharesTimeline(a, loop));
  assert.ok(!sharesTimeline(loop, b));
  assert.ok(!sharesTimeline(loop, new PlaybackLoop(a, [region(.1, .2), region(.3, .41)])));
  assert.ok(sharesTimeline(loop, new PlaybackLoop(b, [region(.2, .4), region(.6, .8)])));
});

test('an A/B handoff uses the next audio sample and measures the unreported interval exactly once across loop cuts', async () => {
  const { replies, send, render } = await worklet();
  const a = Float32Array.from({ length: 2000 }, (_, i) => (i + 1) / 2048);
  const b = a.map(s => -s);
  const loop = (samples: Float32Array) => new PlaybackLoop(PcmAudio.fromChannels([samples], 48000),
    [region(.01, .023), region(.2, .25)]);
  const first = loop(a), second = loop(b);
  send({ type: 'load', length: a.length, channels: [a] });
  send({ type: 'play', ranges: first.ranges, session: 1, offsetSamples: 0 });
  // No position report has gone to the UI yet, but the audio is several
  // wraps ahead. Replacing a resident file must not rewind to zero.
  const [before] = render(913);
  assert.deepEqual(before, first.read(0, 0, 913));
  assert.equal(replies.filter(m => m.type === 'position').length, 0);
  const next = new PlaybackWindow(second, 0);
  send({ type: 'play', session: 2, continueSession: 1, compare: true, offsetSamples: 0,
    streamLength: Infinity, blocks: [next.next()] });
  assert.deepEqual(replies.filter(m => m.session === 2).map(m => [m.playedFrom, m.samples]), [[0, 913]]);
  const [left, right] = render(429);
  assert.deepEqual(left, second.read(0, 913, 429));
  assert.deepEqual(left, right);
  // The stream can be replaced again before the next regular position event.
  const again = new PlaybackWindow(first, 913);
  send({ type: 'play', session: 3, continueSession: 2, compare: true, offsetSamples: 913,
    streamLength: Infinity, blocks: [again.next()] });
  assert.deepEqual(render(140)[0], first.read(0, 1342, 140));
  send({ type: 'pause' });
  assert.deepEqual(replies.filter(m => m.type === 'position').map(m => [m.session, m.playedFrom, m.samples]),
    [[2, 0, 913], [3, 913, 1342], [3, 1342, 1482]]);
});

test('late switches recycle expired blocks, omit unheard samples from solo measurements and stop at a shorter end', async () => {
  const { replies, send, render } = await worklet();
  const samples = Float32Array.from({ length: 1024 }, (_, i) => (i + 1) / 2048);
  send({ type: 'load', length: 1024, channels: [samples] });
  send({ type: 'play', session: 11, offsetSamples: 0 });
  render(384);
  const block = (start: number, size: number) => ({ start, channels: [samples.slice(start, start + size)] });
  send({ type: 'play', continueSession: 11, session: 12, offsetSamples: 0, streamLength: 1024,
    blocks: [block(0, 128), block(128, 128)] });
  send({ type: 'block', session: 12, ...block(256, 128) });
  send({ type: 'block', session: 12, ...block(384, 512) });
  assert.deepEqual(render()[0], samples.slice(384, 512));
  assert.equal(replies.filter(r => r.session === 12 && r.type === 'consumed').length, 3);
  assert.deepEqual(replies.filter(r => r.session === 12 && r.type === 'position').map(r => [r.playedFrom, r.samples]),
    [[384, 384]]);
  send({ type: 'play', session: 13, continueSession: 12, offsetSamples: 384, streamLength: 456,
    blocks: [block(384, 72)] });
  assert.ok(render()[0].every(value => value === 0));
  assert.equal(replies.at(-1).type, 'ended');
  assert.equal(replies.at(-1).samples, 456);
});

test('source channel peaks follow disjoint playback intervals and wrap without including gaps', async () => {
  const {mixDecoded} = await import('./surround');
  const planes = Array.from({length:6},(_,i) => {
    const data = new Float32Array(4096).fill(1);
    data.fill(i/16,0,1024);
    data.fill((6-i)/16,2048,3072);
    return data;
  });
  const pcm = mixDecoded(planes,48000);
  const loop = new PlaybackLoop(pcm,[region(0,.25),region(.5,.75)]);
  const out = new Float32Array(6);
  pcm.sourcePeaks.read(loop,1800,2300,out);
  assert.deepEqual([...out].map(n => n*16),[6,5,4,3,4,5]);
  pcm.sourcePeaks.read(loop,2050,2070,out);
  assert.deepEqual([...out].map(n => n*16),[0,1,2,3,4,5]);
});

test('transport visits distinct starts and exits in either direction and wraps, independent of loop merging', () => {
  const areas = [
    region(.85, .75), region(.15, .35, { type: 'rectangle' }), region(.2, .4),
    region(.4, .43), region(.2, .4), region(.5, .6, { type: 'brush', brushSizeXNorm: .04 }),
    region(.9, .9, { type: 'lasso', points: [{ x: .89, y: .1 }, { x: .99, y: .2 }] }),
  ];
  const jump = (from: number, dir: -1 | 1) => adjacentBoundary(areas, 1000, from, dir);
  const stops = [150, 200, 350, 400, 430, 480, 620, 750, 850, 890, 990];
  assert.deepEqual(stops.map(n => jump(n - 1e-9, 1)), [...stops.slice(1), 150]);
  assert.deepEqual(stops.map(n => jump(n + 1e-9, -1)), [990, ...stops.slice(0, -1)]);
  assert.equal(jump(0, 1), 150);
  assert.equal(jump(1000, -1), 990);
  assert.equal(jump(215, 1), 350);
  assert.equal(jump(215, -1), 200);
  assert.equal(adjacentBoundary([], 1000, 400, 1), 1000);
  assert.equal(adjacentBoundary([], 1000, 400, -1), 0);
  assert.equal(adjacentBoundary([region(.1,.3,{type:'frequency'}), ...areas], 1000, 990, 1), 1000);
});
