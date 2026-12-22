import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyPosition, lastPosition, typingBase, visibleKeys, whiteSpan } from './keyLayout';
import { blackKey } from './instrument';

test('a sliding keyboard travels by white-key width without skipping, snapping or out-of-range notes', () => {
  assert.equal(typingBase(35), 60);
  assert.equal(keyPosition(35, -110, 600), 37.75);
  assert.equal(keyPosition(35, 280, 600), 28);
  assert.equal(keyPosition(0, 5, 600), 0);
  assert.equal(keyPosition(lastPosition, -5, 600), lastPosition);
  assert.equal(visibleKeys(0)[0].pitch, 0);
  assert.equal(visibleKeys(lastPosition).at(-1).pitch, 127);
  const pitches = new Set<number>();
  for (let position = 0; position <= lastPosition; position += 0.125) {
    const keys = visibleKeys(position);
    const white = keys.filter((k) => !k.black);
    assert.ok(white[0].left <= position && white.at(-1).left + 1 >= position + whiteSpan);
    for (const k of keys) {
      pitches.add(k.pitch);
      assert.equal(k.black, blackKey(k.pitch));
      assert.ok(k.left + k.width > position && k.left < position + whiteSpan);
    }
    const base = typingBase(position);
    assert.equal(base % 12, 0);
    for (let i = 0; i < 16; i++) assert.ok(keys.some((k) => k.pitch === base + i));
  }
  assert.equal(pitches.size, 128);
});
