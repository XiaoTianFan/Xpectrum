import type { Track } from '../../lib/console/model';
import { midiMotion, midiSetting, type MidiMotion } from '../../lib/console/midiLanes';
import { useTransport } from '../../lib/console/transport';
import { useConsole } from '../../lib/console/session';

// Read latched values at the same musical boundaries as the compiler.
// No React work on transport ticks when this device has no moving controls.
export function useMidiReadout(t: Track, unit: keyof MidiMotion) {
  const motion = midiMotion(t.mix.curves)[unit];
  const bpm = useConsole((s) => s.project.bpm);
  const d = t.midiDevices;
  const clock = unit === 'sequence' ? d?.sequence : unit === 'melody' ? d?.melody : undefined;
  const phrase =
    (unit === 'progression' || unit === 'chords') && d?.chords?.mode === 'progression'
      ? d.chords.progression
      : undefined;
  const start = clock?.start ?? phrase?.start ?? 0;
  const period = (60 / bpm) * (clock ? 1 / clock.division : (phrase?.beats ?? 0));
  const count = phrase?.degrees.length ?? (unit === 'sequence' ? d?.sequence?.count : d?.melody?.tokens?.length) ?? 1;
  const limit = (clock?.repeats ?? phrase?.repeats ?? 1) * count;
  const slot = useTransport((s) =>
    !motion
      ? 0
      : period
        ? Math.max(0, Math.min(limit - 1, Math.floor((s.seconds - start) / period + 1e-8)))
        : Math.floor(s.seconds * 24) / 24,
  );
  const key = (k: string) => (unit === 'input' ? 'midi.recorded' : 'midi.' + unit + '.' + k);
  const automated = (k: string) => !!t.mix.curves[key(k)]?.length;
  function value<T>(k: string, base: T): T {
    const lane = motion?.find((l) => l.name === k);
    if (!lane) return base;
    const index = lane.spec.timing === 'repeat' ? Math.floor(slot / count) * count : slot;
    const time = period ? start + period * index : slot;
    const v = Math.round(lane.cursor.read(time, !!(lane.spec.discrete || lane.spec.toggle)));
    return (lane.spec.offset ? v : midiSetting(lane.key, v)) as T;
  }
  function field<T>(k: string, base: T) {
    return { lane: key(k), automated: automated(k), value: value(k, base) };
  }
  return { key, value, automated, field };
}
