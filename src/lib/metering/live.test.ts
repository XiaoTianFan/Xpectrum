import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

interface Block {
  block: Float32Array[];
  mono: boolean;
}

test('live input leaves the output silent, transfers bounded blocks and recycles after a stall', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-live-input.js', import.meta.url), 'utf8');
  const messages: Block[] = [];
  const port = {
    onmessage: null as ((e: { data: Float32Array[] }) => void) | null,
    postMessage(data: Block, transfer: ArrayBuffer[]) {
      messages.push(structuredClone(data, { transfer }));
    },
  };
  let processor: { process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean };
  runInNewContext(script, {
    sampleRate: 48000,
    AudioWorkletProcessor: class { port = port; },
    registerProcessor(name, ctor) {
      assert.equal(name, 'xpectrum-live-input');
      processor = new ctor();
    },
  });
  const left = new Float32Array(128).fill(0.35);
  const right = new Float32Array(128).fill(-0.2);
  const out = new Float32Array(128);
  function feed(input: Float32Array[], count: number) {
    for (let i = 0; i < count; i++) assert.equal(processor.process([input], [[out]]), true);
    assert.ok(out.every(x => !x), 'a microphone must never feed back to the output');
  }
  feed([], 15);
  feed([left], 14);
  assert.equal(messages.length, 0);
  feed([left], 1);
  const first = messages[0];
  assert.equal(first.mono, true);
  assert.equal(first.block[0].length, 1920);
  assert.ok(first.block[0].every(value => value === left[0]));
  feed([left, right], 150);
  assert.equal(messages.length, 4, 'do not accumulate work while the UI is busy');
  assert.equal(messages[1].mono, false);
  assert.ok(messages[1].block[1].every(value => value === right[0]));
  port.onmessage!({ data: structuredClone(first.block, { transfer: first.block.map(s => s.buffer) }) });
  feed([right, left], 15);
  assert.equal(messages.length, 5);
  assert.ok(messages[4].block[0].every(value => value === right[0]));
  port.onmessage!({ data: [] }); // worker crashed with a transferred block
  feed([left], 15);
  assert.equal(messages.length, 6);
  assert.ok(messages[5].block[0].every(value => value === left[0]));
});

test('the live meter honors the chosen hardware channel without mixing in other inputs', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-live-input.js', import.meta.url), 'utf8');
  const messages: Block[] = [];
  const port = { postMessage: (data: Block) => messages.push(data) };
  runInNewContext(script, {
    sampleRate: 48000,
    AudioWorkletProcessor: class { port = port; },
    registerProcessor(_name, ctor) {
      const processor = new ctor({ processorOptions: { channels: [2] } });
      const signal = [0,1,2,3].map(i=>new Float32Array(1920).fill(i / 8));
      processor.process([signal]);
    },
  });
  assert.equal(messages[0].mono, true);
  assert.ok(messages[0].block.every(ch=>ch.every(x=>x===.25)));
});
