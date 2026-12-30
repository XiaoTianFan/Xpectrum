import { test } from 'node:test';
import assert from 'node:assert/strict';
import { templates, buildTemplate } from './templates';
import { MASTER } from './model';
import { buildPlan, ordered } from './graph';
import { archive, readArchive } from './project';
import { Mixer } from './render';
import { inputChoices } from './devices';

const signal = new AbortController().signal;
const lib = new Map();
const idle = () => {};
for (const recipe of templates) {
  test(
    recipe.name + ' creates fresh, editable channels with valid routing and a lossless session round trip',
    async () => {
      const clean = await buildTemplate(recipe, recipe.bpm, false, signal);
      assert.equal(clean.range, null);
      assert.equal(clean.loop, false);
      assert.equal(buildPlan(clean, lib, 48000).frames, 0);
      assert.ok(!clean.tracks.some((t) => t.midiDevices || t.armed || t.mix.curves.pan.length));
      const bpm = 108;
      const project = await buildTemplate(recipe, bpm, true, signal);
      const ids = new Set(project.tracks.map((t) => t.id));
      assert.equal(ids.size, recipe.tracks.length + 1);
      assert.ok(clean.tracks.every((t) => t.id === MASTER || !ids.has(t.id)));
      assert.equal(project.tracks.at(-1).id, MASTER);
      assert.equal(ordered(project.tracks).length, project.tracks.length);
      assert.equal(project.bpm, bpm);
      for (const [i, channel] of recipe.tracks.entries()) {
        const t = project.tracks[i];
        assert.equal(t.name, channel.name);
        assert.equal(t.kind, channel.kind);
        assert.equal(t.armed, false);
      if (t.kind === 'audio') assert.ok(inputChoices(8).includes(t.input));
        assert.equal(project.tracks.find((dest) => dest.id === t.output)?.name, channel.output ?? 'Master');
        for (const send of t.sends) {
          const target = project.tracks.find((dest) => dest.id === send.to);
          assert.equal(target.kind, 'aux');
          assert.equal(send.gain, channel.sends[target.name]);
          assert.ok(target.mix.fx.echo === 100 || target.mix.fx.room === 100);
        }
        if (channel.kind === 'instrument' && 'preset' in channel)
          assert.equal(t.instrument.patch.preset, channel.preset);
        if (channel.kind === 'aux' && channel.delayBeats)
          assert.equal(t.mix.fx.delayMs, Math.round((60000 * channel.delayBeats) / bpm));
      }
      const file = await archive(project, lib, recipe.name, signal, idle);
      const { project: restored, title, imports } = await readArchive(file, signal, idle);
      assert.equal(title, recipe.name);
      assert.equal(imports.length, 0);
      assert.deepEqual(
        restored.tracks.map((t) => [t.id, t.output, t.sends, t.mix, t.midiDevices]),
        project.tracks.map((t) => [t.id, t.output, t.sends, t.mix, t.midiDevices]),
      );
      if (!recipe.bars) return;
      assert.equal(restored.loop, true);
      assert.deepEqual(restored.range, { start: 0, end: (recipe.bars * 4 * 60) / bpm });
      const plan = buildPlan(restored, lib, 24000);
      assert.ok(plan.frames > 0);
      const mixer = new Mixer(plan, lib);
      let peak = 0;
      for (let frame = 0; frame < 24000; frame += 512) {
        mixer.process(frame, 512);
        for (const channel of [mixer.master.left, mixer.master.right])
          for (let i = 0; i < 512; i++) peak = Math.max(peak, Math.abs(channel[i]));
      }
      assert.ok(peak > 0.001 && peak < 1, 'audible, unclipped first second: ' + peak);
    },
  );
}
test('template creation handles cancellation and rejects invalid tempo', async () => {
  await assert.rejects(buildTemplate(templates[0], 0, true, signal), /tempo/);
  await assert.rejects(buildTemplate(templates[0], NaN, true, signal), /tempo/);
  await assert.rejects(buildTemplate(templates.at(-1), 80, true, AbortSignal.abort()), { name: 'AbortError' });
});
