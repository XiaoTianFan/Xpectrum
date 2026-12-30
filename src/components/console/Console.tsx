import { monitorProject } from '../../lib/console/automationRecorder';
import { useShallow } from 'zustand/react/shallow';
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react';
import { AddTracks } from './AddTracks';
import { stageConsole, stageInstruments, useTransport } from '../../lib/console/transport';
import { useConsole } from '../../lib/console/session';
import { clamp } from '../../lib/console/model';
import { adjust, shortcuts, useDesk } from './desk';
import { drag, useSize } from './Controls';
import { DeviceDialog } from './DeviceDialog';
import { AutomationMenu } from './AutomationMenu';
import { Inspector } from './Inspector';
import { Mixer, MixerHeader } from './Mixer';
import { Timeline } from './Timeline';
import type { LaneSize } from './TimelineTools';
import { Toolbar } from './Toolbar';
import { PianoRoll } from './PianoRoll';
import { KeyDock } from './MidiKeyboard';
import './console.css';
import './studio.css';

const Inserts = lazy(() => import('./Inserts'));

function Loading() {
  const percent = useTransport((s) => (s.phase === 'preparing' ? Math.round(s.progress * 100) : null));
  return percent === null ? null : (
    <div className="preparing-mix" role="status">
      Preparing mix · {percent}%
    </div>
  );
}

export default function Console() {
  const [size, setSize] = useState<LaneSize>({ height: 56, minimum: 56 });
  const library = useConsole((s) => s.library);
  useEffect(stageConsole, [library]);
  useEffect(stageInstruments, []);
  const pane = useDesk((s) => s.pane),
    ratio = useDesk((s) => s.ratio);
  const [ref, { height }] = useSize<HTMLDivElement>();
  const bottom = useDesk((s) => s.bottom);
  const reveal = useDesk((s) => s.reveal);
  // Track envelopes change on every pointer frame. Only panes that
  // display the instrument need its full state. Keep the shell, toolbar
  // and auxiliary dialogs independent of these high-rate changes.
  const { track, instrument } = useConsole(
    useShallow((s) => {
      const t = s.project.tracks.find((t) => t.id === s.track) ?? s.project.tracks[0];
      return { track: t?.id, instrument: t?.instrument ? t.id : undefined };
    }),
  );
  // An audio lane has no MIDI. Keep the last keyboard available while
  // arranging other tracks, without replacing the focused audio or its rack.
  const [lastKeys, setLastKeys] = useState<string>();
  useEffect(() => {
    if (instrument) setLastKeys(instrument);
  }, [instrument]);
  const showKeys = useDesk((s) => s.keys);
  const keys = useConsole(
    (s) =>
      instrument ??
      (bottom === 'piano'
        ? (
            s.project.tracks.find((t) => t.id === lastKeys && t.instrument) ??
            s.project.tracks.find((t) => t.instrument)
          )?.id
        : undefined),
  );
  const small = height > 0 && height < 345;
  const layout = small && pane === 'both' ? 'timeline' : pane;
  // A phone in landscape already swaps the two panels. Explicit expansion
  // frees the mixer switcher row, with the ruler button still available.
  const focusTimeline = small && pane === 'timeline';
  // At the initial split, leave enough room for both the keyboard and
  // editable notes, or for the last row of the device cards. A custom
  // divider position still takes precedence.
  const withKeys = showKeys && !!keys;
  const reserve =
    (ratio === 0.4 ? (bottom === 'inserts' ? 292 : bottom === 'piano' ? 177 : 192) : 140) + (withKeys ? 115 : 0);
  const split = clamp(
    Math.max(ratio === 0.4 ? 260 : 0, Math.round(height * ratio)),
    150,
    Math.max(150, height - reserve),
  );
  useLayoutEffect(() => {
    if (!reveal) return;
    const rows = ref.current?.querySelectorAll<HTMLElement>('[data-strip-id],[data-track-id],[data-folder-id]');
    rows?.forEach((el) => {
      if (el.dataset.stripId === reveal || el.dataset.trackId === reveal || el.dataset.folderId === reveal)
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    adjust({ reveal: undefined });
  }, [reveal, ref]);
  useEffect(() => {
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, []);
  return (
    <main className="console-desk" aria-label="Console">
      <Toolbar size={layout === 'mixer' ? undefined : size} />
      <div
        ref={ref}
        className={'desk-panels ' + layout + (focusTimeline ? ' expanded' : '')}
        style={{
          gridTemplateRows:
            layout === 'both'
              ? split + 'px 10px 40px minmax(0,1fr)'
              : layout === 'timeline'
                ? focusTimeline
                  ? 'minmax(0,1fr)'
                  : 'minmax(0,1fr) 40px'
                : '40px minmax(0,1fr)',
        }}
      >
        {layout !== 'mixer' && <Timeline reportSize={setSize} />}
        {layout === 'both' && (
          <div
            className="panel-divider"
            role="separator"
            aria-orientation="horizontal"
            tabIndex={0}
            aria-label="Resize timeline and mixer"
            aria-valuenow={Math.round(ratio * 100)}
            onDoubleClick={() => adjust({ ratio: 0.4 })}
            onKeyDown={(e) => {
              if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
              e.preventDefault();
              adjust({ ratio: clamp(ratio + (e.key === 'ArrowUp' ? -0.04 : 0.04), 0.12, 0.78) });
            }}
            onPointerDown={(e) => {
              const top = ref.current.getBoundingClientRect().top;
              drag(e, (event) => adjust({ ratio: clamp((event.clientY - top) / height, 0.12, 0.78) }));
            }}
          />
        )}
        <MixerHeader short={small} selected={bottom === 'piano' ? keys : track} instrument={!!keys} />
        {layout !== 'timeline' && <LowerPane selected={track} keyboard={keys} withKeys={withKeys} />}
      </div>
      <Loading />
      <Inspector />
      <DeviceDialog />
      <AutomationMenu />
    </main>
  );
}

function LowerPane({ selected, keyboard, withKeys }: { selected?: string; keyboard?: string; withKeys: boolean }) {
  const bottom = useDesk((s) => s.bottom);
  const track = useConsole((s) =>
    bottom === 'inserts' ? monitorProject(s).tracks.find((t) => t.id === selected) : undefined,
  );
  const keys = useConsole((s) =>
    keyboard && (withKeys || bottom === 'piano')
      ? s.project.tracks.find((t) => t.id === keyboard && t.instrument)
      : undefined,
  );
  return (
    <div className="desk-lower" data-keys={withKeys} data-view={bottom}>
      {bottom === 'piano' ? (
        keys ? (
          <PianoRoll track={keys} />
        ) : (
          <div className="piano-empty">
            <p>Choose an instrument to play and edit MIDI notes.</p>
            <AddTracks instrument />
          </div>
        )
      ) : bottom === 'inserts' && track ? (
        <Suspense
          fallback={
            <div className="midi-loading" role="status">
              Opening inserts…
            </div>
          }
        >
          <Inserts track={track} />
        </Suspense>
      ) : (
        <Mixer />
      )}
      {keys && (withKeys || bottom === 'piano') && <KeyDock key={keys.id} track={keys} visible={withKeys} />}
    </div>
  );
}
