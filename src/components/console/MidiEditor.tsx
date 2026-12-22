import { adjust } from './desk';
import { tapAfterDrag } from './Controls';
import { lazy, Suspense, useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowDownUp,
  Cable,
  ChartNoAxesColumn,
  Circle,
  CopyPlus,
  Eraser,
  Hand,
  Maximize,
  Minus,
  Pencil,
  Piano,
  Plus,
  Square,
  SquareDashed,
  Trash2,
} from 'lucide-react';
import { InstrumentPanel } from './PianoRoll';
import { MidiGrid, type GridHandle, type Tool } from './MidiGrid';
import { MidiKeyboard, MidiMessage, KeyboardToggle, useComputerKeys } from './MidiKeyboard';
import { change, session, setSession, useConsole } from '../../lib/console/session';
import { type Track, clamp, editedSource, maxTime } from '../../lib/console/model';
import { useTransport, transport, recordingPhase } from '../../lib/console/transport';
import { toggleMidiTake, performanceUpdate, usePerformance } from '../../lib/console/midiPerformance';
import { type MidiNote, noteLimit, noteName, expressionLimit, noteSummary } from '../../lib/console/instrument';
import {
  duplicateNotes,
  editedNotes,
  moveNotes,
  resizeNotes,
  quantize,
  quantizeNotes,
} from '../../lib/console/midiNotes';

const Ports = lazy(() => import('./MidiPorts'));
const grids = [
  [0, 'Off'],
  [1, '1/1'],
  [2, '1/2'],
  [4, '1/4'],
  [6, '1/4 T'],
  [8, '1/8'],
  [12, '1/8 T'],
  [16, '1/16'],
  [24, '1/16 T'],
  [32, '1/32'],
  [64, '1/64'],
] as const;
const tools: { mode: Tool; name: string; icon: ReactNode; hint: string }[] = [
  {
    mode: 'draw',
    name: 'Draw',
    icon: <Pencil size={14} />,
    hint: 'Drag to create or move notes. Drag the right edge to resize.',
  },
  { mode: 'select', name: 'Select', icon: <SquareDashed size={15} />, hint: 'Drag a selection. Shift adds notes.' },
  { mode: 'erase', name: 'Erase', icon: <Eraser size={15} />, hint: 'Drag to erase notes.' },
  { mode: 'pan', name: 'Pan', icon: <Hand size={15} />, hint: 'Drag to pan. Pinch to zoom.' },
];
let clipboard: MidiNote[] = [];
const warning = (text: string) => performanceUpdate({ warning: text });

function Velocity({ value, update }: { value: number; update: (v: number) => void }) {
  const [text, setText] = useState<string>();
  function commit() {
    if (text && Number.isFinite(Number(text))) update(clamp(Math.round(Number(text)), 1, 127));
    setText(undefined);
  }
  return (
    <label className="midi-velocity">
      Velocity
      <input
        type="number"
        aria-label="Note velocity"
        min="1"
        max="127"
        step="1"
        value={text ?? value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setText(undefined);
        }}
      />
    </label>
  );
}

export default function MidiEditor({ track }: { track: Track }) {
  const active = useTransport((s) => s.midi);
  const busy = useTransport((s) => recordingPhase(s.phase));
  const rendered = useConsole((s) => !!editedSource(track, s.library));
  const bpm = useConsole((s) => s.project.bpm);
  const velocity = usePerformance((s) => s.velocity);
  const external = usePerformance((s) => !!s.device);
  const notes = track.instrument.notes;
  const [mode, setMode] = useState<Tool>('draw');
  const [keyboard, setKeyboard] = useState(true);
  const [ports, setPorts] = useState(false);
  const [velocityLane, setVelocityLane] = useState(false);
  const [division, setDivision] = useState(() => session().project.snap || 16);
  const [selection, select] = useState(new Set<string>());
  const [rows, setRows] = useState(false);
  const grid = useRef<GridHandle>(null);
  const items = useMemo(() => notes.filter((n) => selection.has(n.id)), [notes, selection]);
  const ids = useMemo(() => new Set(items.map((n) => n.id)), [items]);
  const snap = division ? 240 / (bpm * division) : 0;
  useComputerKeys(track);
  const locked = active || busy;
  const editing = items.length > 0 && !locked;
  const update = useCallback(
    (removed: Set<string>, added: MidiNote[], label: string) => {
      if (transport().midi || recordingPhase(transport().phase)) return false;
      const current = session().project.tracks.find((t) => t.id === track.id)?.instrument;
      if (!current) return false;
      const next = editedNotes(current.notes, removed, added);
      if (next.length > noteLimit) {
        warning('This edit would exceed 50,000 notes on this track.');
        return false;
      }
      if (noteSummary(next).expressions > expressionLimit) {
        warning('This edit would exceed this track’s MIDI expression capacity. Try a smaller selection.');
        return false;
      }
      if (added.some((n) => n.start < 0 || n.start + n.duration > maxTime + 1e-8)) {
        warning('These notes extend past the timeline.');
        return false;
      }
      change(track.id, { instrument: { ...current, notes: next } }, label);
      select(new Set(added.map((n) => n.id)));
      warning('');
      return true;
    },
    [track.id],
  );
  function add(added: MidiNote[], label: string) {
    if (!added.length) {
      warning('These notes extend past the timeline.');
      return false;
    }
    const changed = update(new Set(), added, label);
    if (changed) grid.current?.center(added);
    return changed;
  }
  function modify(added: MidiNote[], label: string, focus = false) {
    if (!editing) return;
    if (update(ids, added, label) && focus) grid.current?.center(added);
  }
  function duplicate() {
    if (editing) add(duplicateNotes(items), 'Duplicate notes');
  }
  function quantizeSelection() {
    if (locked || !snap || !notes.length) return;
    const target = items.length ? items : notes;
    update(new Set(target.map((n) => n.id)), quantizeNotes(target, snap), 'Quantize notes');
  }
  function setVelocity(v: number) {
    performanceUpdate({ velocity: v });
    if (editing)
      modify(
        items.map((n) => ({ ...n, velocity: v })),
        'Note velocity',
      );
  }
  function chooseMode(next: Tool) {
    setMode(next);
    grid.current?.focus();
  }
  function commands(e: KeyboardEvent<HTMLCanvasElement>) {
    if (e.altKey || locked) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const step = snap || 0.01;
    if (mod && key === 'a') select(new Set(notes.map((n) => n.id)));
    else if (mod && (key === 'c' || key === 'x') && editing) {
      clipboard = items;
      if (key === 'x') modify([], 'Cut notes');
    } else if (mod && key === 'v' && clipboard.length)
      add(duplicateNotes(clipboard, quantize(transport().seconds, snap)), 'Paste notes');
    else if (mod && key === 'd') duplicate();
    else if (mod) return;
    else if (key === 'escape') select(new Set());
    else if (key === 'delete' || key === 'backspace') modify([], 'Delete notes');
    else if (key === 'q') quantizeSelection();
    else if (key === '+' || key === '=') grid.current?.zoom(1.4);
    else if (key === '-') grid.current?.zoom(1 / 1.4);
    else if (key === 'arrowleft' || key === 'arrowright') {
      const delta = step * (key === 'arrowleft' ? -1 : 1);
      if (e.shiftKey) modify(resizeNotes(items, delta), 'Resize notes', true);
      else modify(moveNotes(items, delta, 0), 'Move notes', true);
    } else if (key === 'arrowup' || key === 'arrowdown') {
      const pitch = (key === 'arrowup' ? 1 : -1) * (e.shiftKey ? 12 : 1);
      modify(moveNotes(items, 0, pitch), 'Transpose notes', true);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const count = items.length ? items.length + ' / ' + notes.length : notes.length;
  const descriptor =
    items.length === 1
      ? noteName(items[0].pitch) + ' · ' + Math.round(items[0].duration * 1000) + ' ms'
      : count + ' note' + (notes.length === 1 ? '' : 's');
  return (
    <section className="midi-roll" data-keys={keyboard} aria-label="Piano roll">
      <div className="midi-roll-bar">
        <InstrumentPanel track={track} />
        {track.midiDevices &&
          (!track.midiDevices.recorded ||
            track.midiDevices.sequence?.enabled ||
            track.midiDevices.melody?.enabled ||
            track.midiDevices.chords?.enabled) && (
            <button
              className="roll-sources"
              aria-label="Open MIDI chain"
              title="Purple outlines show insert output. Print MIDI in Inserts to edit the generated notes."
              onClick={() => {
                if (session().track !== track.id) setSession({ track: track.id, selected: [] });
                adjust({ bottom: 'inserts' });
              }}
            >
              {track.midiDevices.recorded ? 'MIDI out' : 'Roll muted'}
            </button>
          )}
        <button
          type="button"
          className="midi-record"
          onTouchStart={tapAfterDrag}
          aria-pressed={active}
          disabled={!active && busy}
          title="Record MIDI · R"
          onClick={() => toggleMidiTake(track)}
        >
          {active ? <Square fill="currentColor" size={11} /> : <Circle fill="currentColor" size={11} />}
          {active ? 'Stop' : 'Record'}
        </button>
        <button
          aria-label="Show playable keys"
          onTouchStart={tapAfterDrag}
          aria-pressed={keyboard}
          onClick={() => setKeyboard(!keyboard)}
          title="Show playable keyboard"
        >
          <Piano size={15} />
          <span>Keys</span>
        </button>
        <button
          aria-label="MIDI input and files"
          aria-pressed={external}
          title="MIDI input and .mid files"
          onClick={() => setPorts(true)}
        >
          <Cable size={15} />
          MIDI
        </button>
        {!keyboard && (
          <span className="midi-desktop-key">
            <KeyboardToggle />
          </span>
        )}
        <hr />
        {tools.map(({ mode: m, name, icon, hint }) => (
          <button
            key={m}
            aria-label={name + ' notes'}
            disabled={locked && m !== 'pan'}
            aria-pressed={mode === m}
            onClick={() => chooseMode(m)}
            title={name + ' · ' + hint}
          >
            {icon}
          </button>
        ))}
        <select
          value={division}
          aria-label="Piano roll snap"
          title="Snap notes to grid · Alt to bypass"
          onChange={(e) => setDivision(Number(e.target.value))}
        >
          {grids.map(([value, label]) => (
            <option value={value} key={value}>
              {label}
            </option>
          ))}
        </select>
        <button
          onClick={quantizeSelection}
          disabled={!snap || !notes.length || locked}
          title={items.length ? 'Quantize selected starts · Q' : 'Quantize all starts · Q'}
        >
          Quantize
        </button>
        <button aria-label="Duplicate notes" title="Duplicate selected notes" onClick={duplicate} disabled={!editing}>
          <CopyPlus size={15} />
        </button>
        <button
          aria-label="Delete notes"
          title="Delete selected notes"
          onClick={() => modify([], 'Delete notes')}
          disabled={!editing}
        >
          <Trash2 size={15} />
        </button>
        <hr />
        <button
          aria-label="Show velocity lane"
          title="Drag velocity bars"
          aria-pressed={velocityLane}
          onClick={() => setVelocityLane(!velocityLane)}
        >
          <ChartNoAxesColumn size={15} />
        </button>
        <Velocity value={editing ? items[0].velocity : velocity} update={setVelocity} />
        <hr />
        <button
          aria-label="Vertical note zoom"
          title="Adjust row height with + and −"
          aria-pressed={rows}
          onClick={() => setRows(!rows)}
        >
          <ArrowDownUp size={15} />
        </button>
        <button
          aria-label="Zoom out piano roll"
          title="Zoom out"
          onClick={() => (rows ? grid.current?.rows(1 / 1.3) : grid.current?.zoom(1 / 1.5))}
        >
          <Minus size={15} />
        </button>
        <button
          aria-label="Zoom in piano roll"
          title="Zoom in"
          onClick={() => (rows ? grid.current?.rows(1.3) : grid.current?.zoom(1.5))}
        >
          <Plus size={15} />
        </button>
        <button aria-label="Fit notes" title="Fit notes" onClick={() => grid.current?.fit()}>
          <Maximize size={14} />
        </button>
        <span className="midi-note-count">{descriptor}</span>
      </div>
      {!ports && <MidiMessage />}
      {rendered && (
        <p className="midi-printed">
          An edited return is playing. Switch to the live instrument in Channel to hear note edits.
        </p>
      )}
      <MidiGrid
        ref={grid}
        track={track}
        mode={mode}
        snap={snap}
        velocityLane={velocityLane}
        selected={ids}
        select={select}
        update={update}
        keys={commands}
      />
      {keyboard && <MidiKeyboard track={track} />}
      {ports && (
        <Suspense fallback={null}>
          <Ports
            track={track}
            close={() => setPorts(false)}
            showKeys={() => {
              setKeyboard(true);
              setPorts(false);
            }}
            add={(n) => add(n, 'Import MIDI')}
          />
        </Suspense>
      )}
    </section>
  );
}
