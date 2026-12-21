import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSpectrogramRenderer } from '../spectrogramRenderer';
import { BINS, BLOCK } from './kernel';

test('Editor overviews sample both sides of tile seams and zoom restores the original columns after an edit', () => {
  const uploads: { layer: number; rows: number; data: Uint8Array }[] = [];
  const depths: number[] = [];
  const gl = new Proxy(
    {
      texStorage3D(_target, _level, _type, _w, _h, depth) {
        depths.push(depth);
      },
      texSubImage3D(_target, _level, _x, _y, layer, _width, rows, _depth, _type, _format, input) {
        uploads.push({ layer, rows, data: input.slice(0, rows * BINS) });
      },
    },
    {
      get(target, key) {
        return target[key] || (() => true);
      },
    },
  );
  const canvas = { width: 2, height: 6, getContext: () => gl } as unknown as HTMLCanvasElement;
  const renderer = createSpectrogramRenderer(canvas);
  const tile = (bright: boolean) => ({
    levels: new Uint16Array(BLOCK * BINS).fill(bright ? 65535 : 0),
    peaks: new Float32Array(BLOCK),
    peakPower: 1,
  });
  const data = {
    tiles: [tile(true), tile(false), tile(false), tile(true)],
    peakPower: 1,
    frames: 4 * BLOCK,
    channels: 2,
  };
  const all = { startX: 0, endX: 1 };
  const zoom = { startX: (BLOCK - 2) / data.frames, endX: (BLOCK + 2) / data.frames };
  renderer.render(data, all);
  assert.deepEqual(depths, [1]);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].rows, 2);
  assert.ok(uploads[0].data.every((value) => value === 128));
  renderer.render(data, zoom);
  assert.deepEqual(depths, [1, 3]);
  assert.equal(uploads[1].rows, BLOCK + 1);
  assert.equal(uploads[1].data[BLOCK * BINS - 1], 255);
  assert.equal(uploads[1].data[BLOCK * BINS], 0);
  assert.equal(uploads[2].data[0], 0);
  data.tiles[1] = tile(true);
  renderer.render(data, zoom);
  assert.equal(uploads[3].data[BLOCK * BINS], 255);
  assert.equal(uploads[4].data[0], 255);
  renderer.render(data, all);
  assert.equal(uploads[5].data[0], 255);
  assert.equal(uploads[5].data[BINS], 128);
  renderer.render(data, zoom);
  assert.equal(uploads[6].data[BLOCK * BINS], 255);
  renderer.destroy();
});
