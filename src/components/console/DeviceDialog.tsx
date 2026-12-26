import { monitorProject } from '../../lib/console/automationRecorder';
import { lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useConsole } from '../../lib/console/session';
import { adjust, useDesk } from './desk';

const SamplerEditor = lazy(() => import('./SamplerEditor'));
const InstrumentEditor = lazy(() => import('./InstrumentEditor'));
const PatternEditor = lazy(() => import('./PatternEditor'));
const close = () => adjust({ device: undefined });

// The keyboard, instrument button, insert cards and local agents share
// one editor. Keep its state when the rack scrolls out or switches panes.
export function DeviceDialog() {
  const request = useDesk((s) => s.device);
  const track = useConsole((s) => request && monitorProject(s).tracks.find((t) => t.id === request.id));
  if (!request || !track?.instrument) return null;
  const { unit } = request;
  return createPortal(
    <Suspense fallback={null}>
      {unit === 'instrument' ? (
        track.instrument.sampler ? (
          <SamplerEditor track={track} close={close} />
        ) : (
          <InstrumentEditor track={track} close={close} />
        )
      ) : (
        track.midiDevices?.[unit] && <PatternEditor unit={unit} track={track} close={close} />
      )}
    </Suspense>,
    document.body,
    track.id + ':' + unit,
  );
}
