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
