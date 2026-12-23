import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patternFor, presetOf, varySequence, nextSequenceSeed } from './variation';
import { padIndex, samplerPreset, sliceAt, type SampleSource } from './sampler';
import { starterSequence, starterNames, sequenceNotes, melodyNotes, melodyDefault } from './midiDevices';
import { midiDevicesSchema } from './midiDevicesSchema';

test('sequencer seed changes are audible and reversible across presets, edits, serialization and muted steps', () => {
  for (const k of Object.keys(starterNames) as (keyof typeof starterNames)[]) {
    const preset = starterSequence(k);
    assert.equal(presetOf({ ...preset, preset: undefined }), k);
    const input = { ...preset, muted: [1, 14] };
    const before = JSON.stringify(input);
    const first = varySequence(input, 101);
    const second = varySequence(first, 102);
    assert.notDeepEqual(first.steps, input.steps);
    assert.notDeepEqual(sequenceNotes(first, 105), sequenceNotes(input, 105));
    assert.notDeepEqual(sequenceNotes(first, 105), sequenceNotes(second, 105));
    const devices = midiDevicesSchema.parse({ recorded: true, sequence: second });
    assert.deepEqual(varySequence(devices.sequence, 101).steps, first.steps);
    assert.deepEqual(varySequence(second, input.seed).steps, input.steps);
    assert.deepEqual(varySequence(second, 102, 0).steps, input.steps);
    assert.deepEqual(second.steps[1], input.steps[1]);
    assert.equal(JSON.stringify(input), before);
  }
});

test('sequencer presets, empty-grid variations and Sparks percussion fit the current pad map without double hits', () => {
  for (const count of [1, 2, 3, 8, 13, 64]) {
    for (const mapping of ['kit', 'keys'] as const) {
      const pads = {
        ...samplerPreset('kit', { frames: 120000 } as SampleSource),
        mapping,
        base: 53,
        slices: Array.from({ length: count }, (_, i) => sliceAt(i * 1000)),
      };
      for (const k of Object.keys(starterNames) as (keyof typeof starterNames)[]) {
        const input = patternFor(k, pads);
        const variant = varySequence(input, 789, 85, false, pads);
        const out = midiDevicesSchema.parse({ recorded: true, sequence: variant }).sequence;
        assert.equal(presetOf(out), k);
        assert.ok(out.steps.flat().length);
        for (const n of out.steps.flat()) assert.ok(pads.slices[padIndex(pads, n.pitch)]);
        assert.deepEqual(varySequence(out, input.seed, 85, false, pads).steps, input.steps);
      }
      const notes = melodyNotes(
        {
          ...melodyDefault,
          part: 'percussion',
          repeats: 1,
          tokens: [1],
          groove: [[0, 1, 2, 3, 4, 5, 6, 7].map((voice) => ({ voice, velocity: 70 + voice, delay: 0 }))],
        },
        { bpm: 120, beats: 4 },
        pads,
      );
      assert.equal(notes.length, Math.min(8, count));
      assert.equal(new Set(notes.map((n) => n.pitch)).size, notes.length);
      for (const n of notes) assert.ok(pads.slices[padIndex(pads, n.pitch)]);
    }
  }
});

test('New seed gives the grid a new rhythm, including a full run of hats or just a backbeat', () => {
  const hit = (pitch: number) => ({ pitch, length: 1, chance: 100, velocity: 90 });
  const kit = starterSequence('kit');
  const hats = { ...kit, steps: Array.from({ length: 16 }, () => [hit(42)]) };
  const anchors = { ...kit, steps: Array.from({ length: 16 }, (_, i) => (i % 4 ? [] : [hit(i % 8 ? 38 : 36)])) };
  const grid = (s: typeof kit) => s.steps.map((g) => g.map((h) => h.pitch).sort());
  for (const preset of [
    ...Object.keys(starterNames).map((k) => starterSequence(k as keyof typeof starterNames)),
    hats,
    anchors,
  ]) {
    let last = preset;
    for (let i = 0; i < 80; i++) {
      const seed = nextSequenceSeed(last, i);
      const next = varySequence(last, seed);
      assert.notDeepEqual(grid(next), grid(last));
      assert.deepEqual(next.steps, varySequence(preset, seed).steps);
      assert.equal(next.steps.length, preset.steps.length);
      if (preset === kit || preset === anchors || preset.preset === 'kit') {
        for (let j = 0; j < 16; j += 4) {
          for (const hit of preset.steps[j].filter((n) => n.pitch === 36 || n.pitch === 38))
            assert.ok(next.steps[j].some((n) => n.pitch === hit.pitch));
        }
      }
      last = next;
    }
  }
});
test('a step muted after a variation retains the actual hit when reseeded', () => {
  const first = varySequence(starterSequence('arp'), 19);
  const muted = first.steps.findIndex((g, i) => g[0]?.pitch !== first.origin.steps[i][0]?.pitch);
  assert.ok(muted >= 0);
  const second = varySequence({ ...first, muted: [muted] }, 29);
  assert.deepEqual(second.steps[muted], first.steps[muted]);
  assert.equal(varySequence(second, second.origin.seed).steps, first.origin.steps);
});
