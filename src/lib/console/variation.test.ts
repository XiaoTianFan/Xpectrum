import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presetOf, varySequence } from './variation';
import { starterSequence, starterNames, sequenceNotes } from './midiDevices';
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
