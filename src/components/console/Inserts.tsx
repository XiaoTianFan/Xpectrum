import type { Track } from '../../lib/console/model';
import { DeviceLane } from './DeviceLane';
import { MidiDevices } from './MidiDevices';

export default function Inserts({ track }: { track: Track }) {
  return (
    <DeviceLane key={track.id} track={track} before={track.instrument ? <MidiDevices track={track} /> : undefined} />
  );
}
