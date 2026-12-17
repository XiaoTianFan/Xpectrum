import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PAGE_SIZE, PcmAudio } from './pcm';
import { needsPlaybackWindow, PlaybackWindow } from './playbackWindow';

type Reply = { type: string; samples: number; playedFrom: number; session: number; channels?: Float32Array[] };

test('bounded long-form playback joins pages and reports only rendered samples across a seek and stall', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js', import.meta.url), 'utf8');
  const replies: Reply[] = [];
  const port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (data: Reply, transfer?: ArrayBuffer[]) => replies.push(structuredClone(data, { transfer })),
  };
  let run: (input: unknown[], output: Float32Array[][]) => boolean;
  runInNewContext(script, {
    sampleRate: 48000,
    AudioWorkletProcessor: class { port = port; },
    registerProcessor(_name, ctor) {
      const node = new ctor();
      run = node.process.bind(node);
    },
  });
  const length = PAGE_SIZE * 130 + 10;
  const left = Float32Array.from({ length }, (_, i) => Math.fround((i % 317 - 156) / 160));
  const right = left.map(value => -value);
  const original = PcmAudio.fromChannels([left, right], 48000);
  assert.equal(needsPlaybackWindow(PcmAudio.fromChannels([left], 48000)), false);
  const start = PAGE_SIZE * 4 - 7;
  const edited = original.withPatches([{ start, samples: [new Float32Array(256).fill(0.7), null] }]);
  assert.equal(needsPlaybackWindow(edited), true);
  const expected = [edited.read(0), right];
  const offset = 129;
  const feed = new PlaybackWindow(edited, offset);
  const send = (data: unknown, transfer?: ArrayBuffer[]) => port.onmessage!({ data: structuredClone(data, { transfer }) });
  let depth = 0;
  let allocated = 0;
  function queue(recycled?: Float32Array[]) {
    const block = feed.next(recycled);
    if (!block) return;
    const transfer = block.channels.map(c => c.buffer as ArrayBuffer);
    if (!recycled) for (const b of transfer) allocated += b.byteLength;
    assert.ok(++depth <= 8);
    send({ type: 'block', session: 2, ...block }, transfer);
  }
  send({ type: 'play', session: 1, offsetSamples: 0, streamLength: length });
  send({ type: 'seek', session: 2, offsetSamples: offset });
  send({ type: 'play', session: 2, offsetSamples: offset, streamLength: length });
  send({ type: 'block', session: 1, start: 0, channels: [new Float32Array(300)] });
  // A queued message from a previous play request must not be heard.
  const output = [new Float32Array(193), new Float32Array(193)];
  for (let i = 0; i < 30; i++) run!([], [output]);
  assert.equal(replies.length, 0);
  queue();
  queue();
  let cursor = offset;
  let reported = offset;
  let ended = false;
  while (cursor < length) {
    run!([], [output]);
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < output[c].length; i++) {
        if (output[c][i] !== (expected[c][cursor + i] ?? 0)) assert.fail(`PCM mismatch at ${cursor + i}`);
      }
    }
    cursor += output[0].length;
    for (const msg of replies) {
      assert.equal(msg.session, 2);
      if (msg.type === 'consumed') {
        depth--;
        queue(msg.channels);
      } else {
        assert.equal(msg.playedFrom, reported);
        assert.equal(msg.samples, Math.min(cursor, length));
        reported = msg.samples;
        if (msg.type === 'ended') ended = true;
        else queue();
      }
    }
    replies.length = 0;
  }
  assert.ok(ended);
  assert.equal(reported, length);
  assert.equal(depth, 0);
  assert.equal(allocated, 4 * 1024 * 1024);
  assert.equal(original.read(0, start, 1)[0], left[start]);
});
