import type { Track } from '../../lib/console/model';
import { midiClock, midiMotion, midiSetting, type MidiMotion } from '../../lib/console/midiLanes';
import { useTransport } from '../../lib/console/transport';
import { useConsole } from '../../lib/console/session';

// Read latched values at the same musical boundaries as the compiler.
// No React work on transport ticks when this device has no moving controls.
export function useMidiReadout(t: Track, unit: keyof MidiMotion) {
  const motion = midiMotion(t.mix.curves)[unit];
  const bpm = useConsole((s) => s.project.bpm);
  const d = t.midiDevices;
  const clock = motion && midiClock(d, unit, bpm, motion);
  const slot = useTransport((s) => (clock ? clock.slotAt(s.seconds) : 0));
  const key = (k: string) => (unit === 'input' ? 'midi.recorded' : 'midi.' + unit + '.' + k);
  const automated = (k: string) => !!t.mix.curves[key(k)]?.length;
  function value<T>(k: string, base: T): T {
    const lane = motion?.find((l) => l.name === k);
    if (!lane) return base;
    const time = clock.time(slot, lane.spec.timing === 'repeat');
    const v = Math.round(lane.cursor.read(time, !!(lane.spec.discrete || lane.spec.toggle)));
    return (lane.spec.offset ? v : midiSetting(lane.key, v)) as T;
  }
  function field<T>(k: string, base: T) {
    return { lane: key(k), automated: automated(k), value: value(k, base) };
  }
  return { key, value, automated, field };
}
