import { TempoReadout, editTempo, toggleTempo } from './TempoTrack';
import { lazy, Suspense, useMemo, useState, useSyncExternalStore } from 'react';
import { RegionTools, TrackHeight, type LaneSize } from './TimelineTools';
import { DemoGuide } from './DemoGuide';
import {
  AudioLines,
  AudioWaveform,
  BookmarkPlus,
  ChevronDown,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Ellipsis,
  Gauge,
  Headphones,
  LayoutPanelTop,
  ListChecks,
  Minus,
  Plus,
  Redo2,
  Scissors,
  Trash2,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useAppStore } from '../../store';
import { pointAction } from './automationEdit';
import { clipLength } from '../../lib/console/model';
import { commit, history, useConsole } from '../../lib/console/session';
import { popup } from '../../lib/console/actions';
import { recordingPhase, stopConsole, useTransport } from '../../lib/console/transport';
import { Popover, NumberField, tapAfterDrag } from './Controls';
import { adjust, clipAction, marker, useDesk, zoom } from './desk';

export function Action({
  label,
  icon: Icon,
  run,
  disabled,
  active,
  small = false,
}: {
  label: string;
  icon: LucideIcon;
  run: (el: HTMLButtonElement) => void;
  disabled?: boolean;
  active?: boolean;
  small?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={small ? 'desk-action compact' : 'desk-action'}
      disabled={disabled}
      aria-pressed={active}
      onTouchStart={tapAfterDrag}
      onClick={(e) => run(e.currentTarget)}
    >
      <Icon size={small ? 16 : 19} strokeWidth={1.8} />
    </button>
  );
}
function Tempo() {
  const bpm = useConsole((s) => s.project.bpm);
  const tempo = useConsole((s) => s.project.tempo);
  const visible = useConsole((s) => !!s.project.tempo && !s.project.tempoHidden);
  const beats = useConsole((s) => s.project.beats);
  const click = useConsole((s) => s.project.click);
  const [anchor, set] = useState<DOMRect>();
  return (
    <>
      <button
        className="desk-button tempo-button"
        aria-haspopup="dialog"
        title="Tempo and metronome"
        aria-label={tempo?.length > 1 ? 'Tempo and metronome' : bpm + ' BPM'}
        data-on={click}
        onClick={(e) => set(e.currentTarget.getBoundingClientRect())}
      >
        <Gauge size={18} />
        <TempoReadout />
        <span>BPM</span>
        <ChevronDown size={15} />
      </button>
      {anchor && (
        <Popover title="Tempo and metronome" anchor={anchor} close={() => set(undefined)} className="tempo-options">
          <NumberField
            label={tempo?.length > 1 ? 'Initial tempo' : 'Tempo'}
            value={bpm}
            min={20}
            max={400}
            unit="BPM"
            update={(bpm) => editTempo(tempo ? [{ ...tempo[0], bpm }, ...tempo.slice(1)] : bpm)}
            neutral={120}
          />
          <NumberField
            label="Beats per bar"
            value={beats}
            min={1}
            max={16}
            precision={0}
            update={(beats) => commit('Meter', (p) => ({ ...p, beats }))}
            neutral={4}
          />
          <label>
            <input
              type="checkbox"
              checked={click}
              onChange={() => commit('Metronome', (p) => ({ ...p, click: !click }))}
            />
            Metronome
          </label>
          <div className="tempo-toggle">
            <button
              className="desk-button"
              onClick={() => {
                toggleTempo(!visible);
                set(undefined);
              }}
            >
              {visible ? 'Hide' : 'Show'} tempo track
            </button>
            {tempo?.length > 1 && (
              <button
                className="desk-button"
                title="Reset to initial tempo"
                onClick={() => {
                  editTempo([{ ...tempo[0] }]);
                  set(undefined);
                }}
              >
                Flatten
              </button>
            )}
          </div>
          <p className="studio-note">MIDI and the click follow tempo. Set Tempo follow on each audio channel.</p>
        </Popover>
      )}
    </>
  );
}

function Split() {
  const ids = useConsole((s) => s.selected);
  const region = useConsole((s) => s.region);
  const clips = useConsole((s) => s.project.clips);
  const selected = useMemo(() => {
    const keys = new Set(ids);
    return clips.filter((c) => keys.has(c.id));
  }, [ids, clips]);
  const lib = useConsole((s) => s.library);
  const canSplit = useTransport((s) =>
    selected.some((c) => s.seconds > c.start && s.seconds < c.start + clipLength(c, lib)),
  );
  return (
    <Action
      label={region ? 'Split at region edges (S)' : 'Split at playhead (S)'}
      icon={Scissors}
      disabled={!canSplit && !region}
      run={() => clipAction('split')}
    />
  );
}
// Full controls fit in tablet landscape and on wide phones. Keep the
// menu only where the row would otherwise shrink below usable targets.
const narrow = matchMedia('(width < 660px), (orientation: portrait) and (width < 840px)');
const onNarrow = (refresh: () => void) => {
  narrow.addEventListener('change', refresh);
  return () => narrow.removeEventListener('change', refresh);
};
function More({ recording }: { recording: boolean }) {
  const [anchor, set] = useState<DOMRect>();
  const region = useConsole((s) => s.region);
  const selected = useConsole((s) => s.selected[0]);
  const canEdit = !!selected || !!region;
  const curve = useConsole((s) => !!s.pointSelection);
  const clipboard = useConsole((s) => s.clipboard);
  const snap = useConsole((s) => s.project.snap);
  const scale = useDesk((s) => s.zoom);
  const pane = useDesk((s) => s.pane);
  const act = (fn: () => void) => {
    set(undefined);
    fn();
  };
  return (
    <>
      <Action icon={Ellipsis} label="More tools" run={(el) => set(el.getBoundingClientRect())} />
      {anchor && (
        <Popover title="Console tools" className="desk-more" anchor={anchor} close={() => set(undefined)}>
          <div className="tempo-row">
            <label>
              Snap
              <select
                aria-label="Snap"
                value={snap}
                onChange={(e) => commit('Snap', (p) => ({ ...p, snap: +e.target.value }))}
              >
                <option value={0}>Off</option>
                {[1, 2, 4, 8, 16, 32].map((n) => (
                  <option key={n} value={n}>
                    1/{n}
                  </option>
                ))}
              </select>
            </label>
            <Tempo />
          </div>
          <div className="zoom-row">
            <button aria-label="Zoom out" disabled={scale <= 1} onClick={() => zoom(scale / 2)}>
              <Minus />
            </button>
            <button onClick={() => zoom(1)}>Fit</button>
            <button aria-label="Zoom in" disabled={scale >= 65536} onClick={() => zoom(scale * 2)}>
              <Plus />
            </button>
          </div>
          <hr />
          <button disabled={!selected} onClick={() => act(() => adjust({ detail: selected }))}>
            <AudioLines />
            Clip settings
          </button>
          <button disabled={!canEdit} onClick={() => act(() => clipAction('split'))}>
            <Scissors />
            {region ? 'Split at edges' : 'Split at playhead'}
          </button>
          <button disabled={!canEdit} onClick={() => act(() => clipAction('duplicate'))}>
            <CopyPlus />
            Duplicate {region ? 'region' : 'clip'}
          </button>
          <button disabled={!canEdit} onClick={() => act(() => clipAction('copy'))}>
            <Copy />
            Copy {region ? 'region' : 'clip'}
          </button>
          <button disabled={!clipboard} onClick={() => act(() => clipAction('paste'))}>
            <ClipboardPaste />
            Paste at playhead
          </button>
          <button
            disabled={!canEdit && !curve}
            onClick={() => act(() => (curve ? pointAction('delete') : clipAction('delete')))}
          >
            <Trash2 />
            Delete {curve ? 'automation points' : region ? 'region' : 'clip'}
          </button>
          <hr />
          <button onClick={() => act(marker)}>
            <BookmarkPlus />
            Add marker
          </button>
          {pane !== 'both' && (
            <button onClick={() => act(() => adjust({ pane: 'both' }))}>
              <LayoutPanelTop />
              Timeline and mixer
            </button>
          )}
          <button disabled={recording} onClick={() => act(() => popup('io'))}>
            <Headphones />
            Audio I/O
          </button>
        </Popover>
      )}
    </>
  );
}
const ConsoleMatch = lazy(() => import('./ConsoleMatch').then((m) => ({ default: m.ConsoleMatch })));
export function Toolbar({ size }: { size?: LaneSize }) {
  const matching = useDesk((s) => s.matching);
  const clipsForMatch = useConsole((s) => s.project.clips);
  const mediaForMatch = useConsole((s) => s.library);
  const canMatch = useMemo(() => {
    let count = 0;
    for (const c of clipsForMatch) if (clipLength(c, mediaForMatch) > 0 && ++count === 2) return true;
    return false;
  }, [clipsForMatch, mediaForMatch]);
  const recording = useTransport((s) => s.phase === 'checking' || recordingPhase(s.phase) || s.midi);
  const multiple = useDesk((s) => s.multiple);
  const count = useConsole((s) => s.selected.length);
  const compact = useSyncExternalStore(onNarrow, () => narrow.matches);
  const pending = useConsole((s) => !!s.monitor);
  const before = useConsole((s) => s.before.at(-1));
  const after = useConsole((s) => s.after.at(-1));
  const region = useConsole((s) => s.region);
  const selected = useConsole((s) => s.selected[0]);
  const canEdit = !!selected || !!region;
  const curve = useConsole((s) => !!s.pointSelection);
  const clipboard = useConsole((s) => s.clipboard);
  const snap = useConsole((s) => s.project.snap);
  const busy = useAppStore((s) => s.isProcessing);
  const scale = useDesk((s) => s.zoom);
  const pane = useDesk((s) => s.pane);
  return (
    <fieldset
      disabled={busy}
      className="desk-toolbar"
      data-inline={!compact}
      data-region={!!(size && region)}
      aria-label="Console tools"
    >
      <DemoGuide disabled={!!recording} />
      <button
        type="button"
        title="Match clips"
        aria-label="Match"
        className="desk-button match-launch"
        disabled={!canMatch || recording}
        onClick={() => {
          stopConsole();
          adjust({ matching: true });
        }}
      >
        <AudioWaveform size={17} />
        <span>Match</span>
      </button>
      {matching && (
        <Suspense fallback={null}>
          <ConsoleMatch />
        </Suspense>
      )}
      <b />
      <Action
        label={pending ? 'Undo · Record automation' : 'Undo' + (before ? ' · ' + before.label : '')}
        icon={Undo2}
        disabled={!pending && !before}
        run={() => history(-1)}
      />
      <Action
        label={'Redo' + (after ? ' · ' + after.label : '')}
        icon={Redo2}
        disabled={pending || !after}
        run={() => history(1)}
      />
      <button
        aria-label="Select multiple clips"
        title="Select multiple clips · Ctrl or ⌘ click"
        className="desk-action multi-select"
        aria-pressed={multiple}
        onClick={() => adjust({ multiple: !multiple })}
      >
        <ListChecks size={18} />
        {count > 1 && <span>{count}</span>}
      </button>
      {size && <RegionTools />}
      {compact ? (
        <>
          <i />
          {size && <TrackHeight {...size} />}
          <More recording={recording} />
        </>
      ) : (
        <>
          <b />
          <Action
            label="Clip settings"
            icon={AudioLines}
            disabled={!selected}
            run={() => adjust({ detail: selected })}
          />
          <Split />
          <Action
            label={region ? 'Duplicate region' : 'Duplicate clip'}
            icon={CopyPlus}
            disabled={!canEdit}
            run={() => clipAction('duplicate')}
          />
          <Action
            label={region ? 'Copy region' : 'Copy clip'}
            icon={Copy}
            disabled={!canEdit}
            run={() => clipAction('copy')}
          />
          <Action
            label="Paste at playhead"
            icon={ClipboardPaste}
            disabled={!clipboard}
            run={() => clipAction('paste')}
          />
          <Action
            label={curve ? 'Delete automation points' : region ? 'Delete region' : 'Delete clip'}
            icon={Trash2}
            disabled={!canEdit && !curve}
            run={() => (curve ? pointAction('delete') : clipAction('delete'))}
          />
          <Action label="Add marker (M)" icon={BookmarkPlus} run={marker} />
          <b />
          <label className="desk-button snap-button" title="Snap to grid">
            <span>Snap</span>
            <select
              aria-label="Snap"
              value={snap}
              onChange={(e) => commit('Snap', (p) => ({ ...p, snap: +e.target.value }))}
            >
              <option value={0}>Off</option>
              {[1, 2, 4, 8, 16, 32].map((n) => (
                <option key={n} value={n}>
                  1/{n}
                </option>
              ))}
            </select>
          </label>
          <Tempo />
          <b />
          <Action label="Zoom out" icon={Minus} disabled={scale <= 1} run={() => zoom(scale / 2)} />
          <Action label="Zoom in" icon={Plus} disabled={scale >= 65536} run={() => zoom(scale * 2)} />
          <button className="desk-button" onClick={() => zoom(1)}>
            Fit
          </button>
          {pane !== 'both' && (
            <Action label="Timeline and mixer" icon={LayoutPanelTop} run={() => adjust({ pane: 'both' })} />
          )}
          <i />
          {size && <TrackHeight {...size} />}
          <button
            className="desk-button io-launch"
            disabled={recording}
            title="Audio I/O"
            aria-label="Audio I/O"
            onClick={() => popup('io')}
          >
            <Headphones size={17} />
            <span>Audio I/O</span>
          </button>
        </>
      )}
    </fieldset>
  );
}
