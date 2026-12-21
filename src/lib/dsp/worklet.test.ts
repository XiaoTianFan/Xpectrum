import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PAGE_SIZE, PcmAudio, playbackUpdate } from './pcm';

test('the shipped worklet plays changed pages, undo, stereo tails and replacement files', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js', import.meta.url), 'utf8');
  const events: { type: string; samples: number; playedFrom?: number; session?: number }[] = [];
  const port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: data => events.push(data),
  };
  let processor: { process(inputs: unknown[], outputs: Float32Array[][]): void };
  runInNewContext(script, {
    AudioWorkletProcessor: class { port = port; },
    sampleRate: 44100,
    registerProcessor: (name, ctor) => {
      assert.equal(name, 'xpectrum-playback-processor');
      processor = new ctor();
    },
  });

  function send(data: unknown) {
    port.onmessage!({ data });
  }
  function update(before: PcmAudio | null, after: PcmAudio, type: string) {
    const { message, transfer } = playbackUpdate(before, after);
    assert.equal(message.type, type);
    send(structuredClone(message, { transfer }));
  }
  function render(offset: number) {
    send({ type: 'play', offsetSamples: offset });
    const output = [new Float32Array(128), new Float32Array(128)];
    processor.process([], [output]);
    return output;
  }

  const length = PAGE_SIZE * 8 + 31;
  const original = PcmAudio.fromChannels([
    new Float32Array(length).fill(0.125),
    new Float32Array(length).fill(-0.5),
  ], 44100);
  const offset = PAGE_SIZE - 7;
  const edited = original.withPatches([{ start: offset, samples: [null, new Float32Array(128).fill(0.75)] }]);
  update(null, original, 'load');
  assert.ok(render(offset)[1].every(sample => sample === -0.5));
  update(original, edited, 'patch');
  const [left, right] = render(offset);
  assert.ok(left.every(sample => sample === 0.125));
  assert.ok(right.every(sample => sample === 0.75));
  update(edited, original, 'patch');
  assert.ok(render(offset)[1].every(sample => sample === -0.5));
  const tail = render(length - 31)[1];
  assert.ok(tail.every((sample, i) => sample === (i < 31 ? -0.5 : 0)));
  assert.equal(events.at(-1)?.type, 'ended');
  assert.equal(events.at(-1)?.playedFrom, length - 31);

  // Seeks must not add the skipped region to the loudness measurement.
  send({ type: 'play', session: 7, offsetSamples: 10 });
  const output = [new Float32Array(128), new Float32Array(128)];
  for (let i = 0; i < 15; i++) processor.process([], [output]);
  send({ type: 'pause' });
  send({ type: 'seek', session: 8, offsetSamples: 0 });
  send({ type: 'pause' });
  send({ type: 'play', session: 9, offsetSamples: 3500 });
  processor.process([], [output]);
  send({ type: 'pause' });
  assert.deepEqual(events.filter(event => event.session).map(event => [event.session, event.playedFrom, event.samples]), [
    [7, 10, 10 + 14 * 128],
    [7, 10 + 14 * 128, 10 + 15 * 128],
    [9, 3500, 3628],
  ]);

  const next = PcmAudio.fromChannels([new Float32Array(length), new Float32Array(length).fill(1)], 44100);
  update(original, next, 'load');
  assert.ok(render(offset)[1].every(sample => sample === 1));
  send({ type: 'unload' });
  assert.ok(render(0)[1].every(sample => sample === 0));
  assert.equal(edited.read(1, offset, 1)[0], 0.75, 'transferring data must not detach history');
});

test('monitor gain is atomic on A/B, ramps on slider changes and reports post-gain peaks', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js', import.meta.url), 'utf8');
  const events: {peaks: Float32Array}[] = [];
  const port = { onmessage: null, postMessage: data => events.push(structuredClone(data)) };
  let player;
  runInNewContext(script, {
    AudioWorkletProcessor: class { port = port; },
    sampleRate: 48000,
    registerProcessor: (_,ctor) => { player = new ctor(); },
  });
  const send = data => port.onmessage({data});
  const render = (count: number) => {
    const out = [new Float32Array(count),new Float32Array(count)];
    player.process([], [out]);
    return out;
  };
  const block = (v: number) => [new Float32Array(12000).fill(v),new Float32Array(12000).fill(-v/2)];
  send({ type:'load', channels:block(.125), length:12000 });
  send({ type:'play',session:1,gain:4 });
  const a = render(1920);
  assert.ok(a[0].every(v => v === .5));
  assert.deepEqual([...events.at(-1).peaks],[.5,.25]);
  send({ type:'play',session:2,continueSession:1,offsetSamples:1920,gain:.5,
    streamLength:12000, blocks:[{start:0,channels:block(.5)}] });
  send({ type:'gain',session:1,gain:4 });
  const b = render(1920);
  assert.ok(b[0].every(v => v === .25));
  assert.deepEqual([...events.at(-1).peaks],[.25,.125]);
  send({ type:'gain',session:2,gain:0 });
  const down = [...render(128)[0], ...render(128)[0]];
  assert.ok(down[0] < .25 && down[0] > .24);
  assert.ok(down.every((v,i) => Math.abs(v - .25*Math.max(0,1-(i+1)/240)) < 1e-7));
  assert.ok(render(1920)[0].every(v => v === 0));
  render(1920);
  assert.deepEqual([...events.at(-1).peaks],[0,0]);
  send({ type:'gain',session:2,gain:3 });
  render(1920);
  assert.deepEqual([...events.at(-1).peaks],[1.5,.75]);
});

test('resident Console audio crosses slab and loop edges, changes and undoes private pages without writing shared history', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js', import.meta.url), 'utf8');
  const port = { onmessage: null, postMessage: () => {} };
  let player;
  runInNewContext(script, {
    AudioWorkletProcessor: class { port = port; },
    sampleRate: 48000,
    registerProcessor: (_, ctor) => { player = new ctor(); },
  });
  const send = (data, transfer: ArrayBuffer[] = []) => port.onmessage({ data: structuredClone(data, { transfer }) });
  const process = (n = 128) => {
    const out = [new Float32Array(n), new Float32Array(n)];
    player.process([], [out]);
    return out;
  };
  const size = PAGE_SIZE * 8;
  const length = size * 17 + 157;
  const input = new Float32Array(new SharedArrayBuffer(length * 4));
  for (let j = 0; j < length; j++) input[j] = (j % 497 - 227) / 512;
  const original = PcmAudio.fromChannels([input, input], 48000);
  const start = size - 7;
  const patch = new Float32Array(15).fill(0.75);
  const edit = original.withPatches([{ start, samples: [patch, null] }]);
  const { needsPlaybackWindow } = await import('./playbackWindow');
  assert.equal(needsPlaybackWindow(original), false);
  assert.equal(needsPlaybackWindow(edit), false);
  const initial = playbackUpdate(null, original);
  assert.equal(initial.transfer.length, 0);
  assert.equal(initial.message.type, 'load');
  assert.equal(initial.message.pages.length, 18);
  send(initial.message, initial.transfer);
  const ranges = [{ start, end: start + 17, offset: 0 }, { start: length - 11, end: length, offset: 17 }];
  send({ type: 'play', session: 1, ranges });
  const sequence = [...input.slice(start, start + 17), ...input.slice(length - 11)];
  const [loop] = process(151);
  assert.ok(loop.every((v, i) => v === sequence[i % sequence.length]));
  const delta = playbackUpdate(original, edit);
  assert.equal(delta.transfer.length, 2);
  send(delta.message, delta.transfer);
  send({ type: 'play', session: 2, offsetSamples: start - 4 });
  const [left, right] = process();
  assert.deepEqual(left, edit.read(0, start - 4, 128));
  assert.deepEqual(right, original.read(1, start - 4, 128));
  assert.equal(edit.read(0, start, 1)[0], 0.75);
  assert.notEqual(input[start], 0.75);
  // Undo via an atomic comparison switch. Adopt the exact unread
  // position and the new trim, even if the UI cursor is behind.
  const undo = playbackUpdate(edit, original);
  send({ ...undo.message, type: 'play', session: 3, continueSession: 2, offsetSamples: start, gain: 0.5 });
  assert.deepEqual(process()[0], original.read(0, start + 124, 128).map(x => x * 0.5));
  send({ type: 'play', session: 4, offsetSamples: length - 23 });
  const [last] = process();
  assert.deepEqual(last, original.read(0, length - 23, 128));
  send({ type: 'play', session: 5, streamLength: 1000, blocks: [
    { start: 0, channels: [new Float32Array(128).fill(-0.6)] },
  ] });
  assert.ok(process()[0].every(x => x === Math.fround(-0.6)));
  const extensive = original.withPatches([{ start: 0, samples: [new Float32Array(size * 6), null] }]);
  assert.equal(needsPlaybackWindow(extensive), true);
  assert.equal(playbackUpdate(original, extensive).message.type, 'load');
});
