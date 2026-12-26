import { ride } from './liveControls';
import { filterKeys, loopKeys, triggerKeys } from '../../lib/console/samplerLanes';
import { canRecord } from '../../lib/console/automationRecorder';
import { change, session } from '../../lib/console/session';
import type { Track } from '../../lib/console/model';
import { samplerPreset, type SamplerPatch, type SampleSource } from '../../lib/console/sampler';
import { performanceUpdate } from '../../lib/console/midiPerformance';

export function editSample(track: Track, patch: Partial<SamplerPatch>, gesture?: string, label = 'Edit sampler') {
  const instrument = session().project.tracks.find((t) => t.id === track.id)?.instrument;
  if (instrument?.sampler && canRecord(session(), track.id)) {
    const keys = Object.keys(patch);
    if (keys.length === 1) {
      const key = keys[0];
      const v =
        key === 'filter'
          ? filterKeys.indexOf(patch.filter)
          : key === 'loop'
            ? loopKeys.indexOf(patch.loop)
            : key === 'trigger'
              ? triggerKeys.indexOf(patch.trigger)
              : Number(patch[key]);
      if (Number.isFinite(v) && ride(track.id, { ['sampler.' + key]: v })) return;
    }
  }
  if (!instrument?.sampler || Object.entries(patch).every(([k, v]) => instrument.sampler[k] === v)) return;
  change(
    track.id,
    { instrument: { ...instrument, sampler: { ...instrument.sampler, ...patch } } },
    label,
    gesture ? 'sample:' + track.id + ':' + gesture : undefined,
  );
}
export function replaceSample(track: Track, sample: SampleSource, settings?: SamplerPatch) {
  const i = session().project.tracks.find((t) => t.id === track.id)?.instrument;
  if (!i?.sampler) return;
  const base = samplerPreset(i.sampler.preset, sample);
  const p = settings ?? {
    ...i.sampler,
    start: 0,
    end: sample.frames,
    loopIn: base.loopIn,
    loopOut: base.loopOut,
    slices: base.slices,
  };
  change(track.id, { instrument: { ...i, sample, sampler: p } }, 'Load ' + sample.name);
  performanceUpdate({ padPage: 0 });
}
export function chooseSound(t: Track, id: SamplerPatch['preset']) {
  const { sampler: p, sample: s } = t.instrument;
  editSample(t, samplerPreset(id, s, p), undefined, 'Change sampler preset');
}
