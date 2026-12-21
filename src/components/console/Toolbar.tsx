import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  AudioLines,
  BookmarkPlus,
  Cable,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Ellipsis,
  FilePlus,
  FolderOpen,
  Gauge,
  GitMerge,
  Headphones,
  LayoutPanelTop,
  ListChecks,
  Minus,
  Plus,
  Redo2,
  Save,
  Scissors,
  Trash2,
  Undo2,
  Mic,
  type LucideIcon,
} from 'lucide-react';
import { useAppStore } from '../../store';
import { clipLength } from '../../lib/console/model';
import { commit, history, insertTrack, useConsole } from '../../lib/console/session';
import { popup } from '../../lib/console/actions';
import { useTransport } from '../../lib/console/transport';
import { Popover, NumberField } from './Controls';
import { adjust, clipAction, marker, useDesk, zoom, insertSource } from './desk';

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
      onClick={(e) => run(e.currentTarget)}
    >
      <Icon size={small ? 16 : 19} strokeWidth={1.8} />
    </button>
  );
}
function AddTrack() {
  const [anchor, set] = useState<DOMRect>();
  const library = useConsole((s) => s.library);
  const add = (type: 'audio' | 'aux' | 'bus') => {
    insertTrack(type);
    set(undefined);
  };
  return (
    <>
      <button
        className="desk-button"
        aria-haspopup="dialog"
        onClick={(e) => set(e.currentTarget.getBoundingClientRect())}
      >
        <Plus size={17} />
        Add track
        <ChevronDown size={15} />
      </button>
      {anchor && (
        <Popover title="Add track" anchor={anchor} close={() => set(undefined)}>
          <button onClick={() => add('audio')}>
            <AudioLines />
            Audio track
          </button>
          <button onClick={() => add('bus')}>
            <GitMerge />
            Bus
          </button>
          <button onClick={() => add('aux')}>
            <Cable />
            Aux
          </button>
          <hr />
          <button
            onClick={() => {
              set(undefined);
              popup('record');
            }}
          >
            <Mic />
            Record audio <kbd>R</kbd>
          </button>
          <button
            onClick={() => {
              set(undefined);
              openFilePicker();
            }}
          >
            <FolderOpen />
            Open files
          </button>
          <button
            onClick={() => {
              set(undefined);
              popup('save');
            }}
          >
            <Save />
            Save session <kbd>⌘ S</kbd>
          </button>
          {!!library.size && (
            <>
              <hr />
              <small className="menu-group">Place at playhead</small>
            </>
          )}
          {Array.from(library.values())
            .filter((s) => !s.print)
            .map((s) => (
              <button
                key={s.id}
                className="menu-document"
                title={s.name}
                onClick={() => {
                  insertSource(s.id);
                  set(undefined);
                }}
              >
                <FilePlus />
                <span>{s.name}</span>
              </button>
            ))}
        </Popover>
      )}
    </>
  );
}

function openFilePicker() {
  (document.getElementById('workspace-file-input') as HTMLInputElement)?.click();
}

function Tempo() {
  const bpm = useConsole((s) => s.project.bpm);
  const beats = useConsole((s) => s.project.beats);
  const click = useConsole((s) => s.project.click);
  const [anchor, set] = useState<DOMRect>();
  return (
    <>
      <button
        className="desk-button tempo-button"
        aria-haspopup="dialog"
        title="Tempo and metronome"
        data-on={click}
        onClick={(e) => set(e.currentTarget.getBoundingClientRect())}
      >
        <Gauge size={18} />
        {bpm} BPM
        <ChevronDown size={15} />
      </button>
      {anchor && (
        <Popover title="Tempo and metronome" anchor={anchor} close={() => set(undefined)} className="tempo-options">
          <NumberField
            label="Tempo"
            value={bpm}
            min={20}
            max={400}
            unit="BPM"
            update={(bpm) => commit('Tempo', (p) => ({ ...p, bpm }))}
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
          <p className="studio-note">Tempo controls the grid and click. Audio keeps its original speed.</p>
        </Popover>
      )}
    </>
  );
}

function Split() {
  const ids = useConsole((s) => s.selected);
  const clips = useConsole((s) => s.project.clips);
  const selected = useMemo(() => {
    const keys = new Set(ids);
    return clips.filter((c) => keys.has(c.id));
  }, [ids, clips]);
  const lib = useConsole((s) => s.library);
  const canSplit = useTransport((s) =>
    selected.some((c) => s.seconds > c.start && s.seconds < c.start + clipLength(c, lib)),
  );
  return <Action label="Split at playhead (S)" icon={Scissors} disabled={!canSplit} run={() => clipAction('split')} />;
}
const narrow = matchMedia('(max-width:1090px)');
const onNarrow = (refresh: () => void) => {
  narrow.addEventListener('change', refresh);
  return () => narrow.removeEventListener('change', refresh);
};
function More() {
  const [anchor, set] = useState<DOMRect>();
  const selected = useConsole((s) => s.selected[0]);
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
          <button disabled={!selected} onClick={() => act(() => clipAction('split'))}>
            <Scissors />
            Split at playhead
          </button>
          <button disabled={!selected} onClick={() => act(() => clipAction('duplicate'))}>
            <Copy />
            Duplicate clip
          </button>
          <button disabled={!selected} onClick={() => act(() => clipAction('copy'))}>
            <Copy />
            Copy clip
          </button>
          <button disabled={!clipboard} onClick={() => act(() => clipAction('paste'))}>
            <ClipboardPaste />
            Paste at playhead
          </button>
          <button disabled={!selected} onClick={() => act(() => clipAction('delete'))}>
            <Trash2 />
            Delete clip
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
          <button onClick={() => act(() => popup('io'))}>
            <Headphones />
            Audio I/O
          </button>
        </Popover>
      )}
    </>
  );
}
export function Toolbar() {
  const multiple = useDesk((s) => s.multiple);
  const count = useConsole((s) => s.selected.length);
  const compact = useSyncExternalStore(onNarrow, () => narrow.matches);
  const before = useConsole((s) => s.before.at(-1));
  const after = useConsole((s) => s.after.at(-1));
  const selected = useConsole((s) => s.selected[0]);
  const clipboard = useConsole((s) => s.clipboard);
  const snap = useConsole((s) => s.project.snap);
  const busy = useAppStore((s) => s.isProcessing);
  const hasAudio = useConsole((s) => s.duration > 0);
  const scale = useDesk((s) => s.zoom);
  const pane = useDesk((s) => s.pane);
  return (
    <fieldset disabled={busy} className="desk-toolbar" aria-label="Console tools">
      <AddTrack />
      <b />
      <Action
        label={'Undo' + (before ? ' · ' + before.label : '')}
        icon={Undo2}
        disabled={!before}
        run={() => history(-1)}
      />
      <Action
        label={'Redo' + (after ? ' · ' + after.label : '')}
        icon={Redo2}
        disabled={!after}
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
      {compact ? (
        <>
          <i />
          <More />
        </>
      ) : (
        <>
          <b />
          <Split />
          <Action label="Duplicate clip" icon={Copy} disabled={!selected} run={() => clipAction('duplicate')} />
          {clipboard && <Action label="Paste at playhead" icon={ClipboardPaste} run={() => clipAction('paste')} />}
          <Action label="Delete clip" icon={Trash2} disabled={!selected} run={() => clipAction('delete')} />
          <Action label="Add marker (M)" icon={BookmarkPlus} run={marker} />
          <b />
          <label className="desk-button snap-button">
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
          <button className="desk-button" onClick={() => popup('io')}>
            <Headphones size={17} />
            Audio I/O
          </button>
        </>
      )}
      <button className="desk-button desk-primary" onClick={() => popup('mixdown')} disabled={!hasAudio}>
        Mixdown
      </button>
    </fieldset>
  );
}
