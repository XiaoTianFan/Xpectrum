import { pulse } from '../../lib/console/tempo';
import { useRide } from './liveControls';
import type { Track } from '../../lib/console/model';
import { midiClock, midiMotion, midiSetting, type MidiMotion } from '../../lib/console/midiLanes';
import { useMemo } from 'react';
import { useReadout } from './laneReadout';
import { useConsole } from '../../lib/console/session';

// Read latched values at the same musical boundaries as the compiler.
// No React work on transport ticks when this device has no moving controls.
export function useMidiReadout(t: Track, unit: keyof MidiMotion) {
  const motion = midiMotion(t.mix.curves)[unit];
  const bpm = useConsole((s) => pulse(s.project));
  const d = t.midiDevices;
  // Return the latched settings, not a clock tick. Continuous transport
  // updates between notes and repeated values don't reconcile the grid.
  const values = useReadout<Record<string, unknown>>(
    useMemo(() => {
      if (!motion) return () => undefined;
      const clock = midiClock(d, unit, bpm, motion);
      let last = -Infinity;
      let fields: Record<string, unknown>;
      return (time: number) => {
        const slot = clock.slotAt(time);
        if (last === slot) return fields;
        const at = clock.time(slot, false),
          repeat = clock.time(slot, true);
        last = slot;
        fields = {};
        for (const { spec, cursor, name, key } of motion) {
          const v = Math.round(cursor.read(spec.timing === 'repeat' ? repeat : at, !!(spec.discrete || spec.toggle)));
          fields[name] = spec.offset ? v : midiSetting(key, v);
        }
        return fields;
      };
    }, [d, unit, bpm, motion]),
    Infinity,
  );
  const key = (k: string) => (unit === 'input' ? 'midi.recorded' : 'midi.' + unit + '.' + k);
  const writing = useRide(t.id);
  const active = useConsole((s) => s.writing[t.id]);
  const automated = (k: string) => !writing && !!t.mix.curves[key(k)]?.length;
  function value<T>(k: string, base: T): T {
    const id = key(k);
    if (active?.includes(id)) {
      const point = t.mix.curves[id]?.at(-1);
      const spec = motion?.find((item) => item.key === id)?.spec;
      if (point && spec) return (spec.offset ? point.value : midiSetting(id, point.value)) as T;
    }
    return (values?.[k] ?? base) as T;
  }
  function field<T>(k: string, base: T) {
    return { lane: key(k), automated: automated(k), value: value(k, base) };
  }
  return { key, value, automated, field };
}
