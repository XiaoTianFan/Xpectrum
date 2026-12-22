import { useEffect, useRef, type PointerEvent } from 'react';
import { ChevronDown, ChevronUp, KeyboardMusic, X, OctagonX } from 'lucide-react';
import { clamp, type Track } from '../../lib/console/model';
import { blackKey, noteName, percussionName } from '../../lib/console/instrument';
import {
  usePerformance,
  performanceState,
  performanceUpdate,
  noteOn,
  noteOff,
  sustainLocal,
  releaseKeys,
  panic,
} from '../../lib/console/midiPerformance';

const computer = 'AWSEDFTGYHUJKOLP';
const codeToPitch = new Map(Array.from(computer, (letter, i) => ['Key' + letter, i]));
const gestureKey = (modal: boolean) => (modal ? 'patch:' : 'roll:');

function baseFor(drums: boolean) {
  const base = performanceState().base;
  return drums ? clamp(base - 24, 24, 72) : base;
}
function octave(steps: number, drums: boolean) {
  performanceUpdate({ base: clamp(performanceState().base + steps * 12, drums ? 48 : 0, drums ? 96 : 108) });
}
function enableKeyboard() {
  if (performanceState().keyboard) {
    releaseKeys('roll:pc:');
    releaseKeys('patch:pc:');
  }
  performanceUpdate((s) => ({ keyboard: !s.keyboard }));
}
export function useComputerKeys(track: Track, modal = false) {
  const drums = track.instrument.patch.kit !== 'off';
  useEffect(() => {
    const keyPrefix = gestureKey(modal) + 'pc:';
    const keys = new Set<string>();
    function down(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing ||
        (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable],[role=slider]'))
      )
        return;
      const dialog = document.querySelector('dialog[open]');
      if (modal ? !dialog?.classList.contains('midi-voice') : !!dialog) return;
      const { keyboard, velocity } = performanceState();
      if (!keyboard) return;
      const offset = codeToPitch.get(e.code);
      if (offset === undefined && e.code !== 'KeyZ' && e.code !== 'KeyX') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat || keys.has(e.code)) return;
      if (offset !== undefined) {
        keys.add(e.code);
        noteOn(keyPrefix + e.code, baseFor(drums) + offset, velocity, track.id);
      } else octave(e.code === 'KeyX' ? 1 : -1, drums);
    }
    function up(e: KeyboardEvent) {
      if (!keys.delete(e.code)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      noteOff(keyPrefix + e.code);
    }
    const reset = () => keys.clear();
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', reset);
      releaseKeys(keyPrefix);
    };
  }, [track.id, drums, modal]);
}

export function KeyboardToggle() {
  const enabled = usePerformance((s) => s.keyboard);
  return (
    <button
      className="midi-ops"
      aria-pressed={enabled}
      aria-label="Play with computer keyboard"
      title="Computer keys A W S E D F T G Y H U J K O L P · Z / X octave"
      onClick={enableKeyboard}
    >
      <KeyboardMusic size={15} />
      <span>Typing</span>
    </button>
  );
}

export function MidiMessage() {
  const warning = usePerformance((s) => s.warning);
  return warning ? (
    <div role="alert" className="midi-warning">
      {warning}
      <button title="Dismiss" onClick={() => performanceUpdate({ warning: '' })}>
        <X size={14} />
      </button>
    </div>
  ) : null;
}

export function MidiKeyboard({ track, modal = false }: { track: Track; modal?: boolean }) {
  const drums = track.instrument.patch.kit !== 'off';
  const held = usePerformance((s) => s.held);
  const keys = usePerformance((s) => s.keyboard);
  const sustain = usePerformance((s) => s.sustain);
  const base = usePerformance((s) => (drums ? clamp(s.base - 24, 24, 72) : s.base));
  const pointers = useRef(new Map<number, number>());
  const prefix = gestureKey(modal) + 'touch:';
  useEffect(
    () => () => {
      releaseKeys(prefix);
      pointers.current.clear();
    },
    [prefix, track.id],
  );
  function play(id: number, pitch: number) {
    const key = prefix + id;
    const active = pointers.current.get(id);
    if (pitch === active) return;
    if (active !== undefined) noteOff(key);
    pointers.current.set(id, pitch);
    noteOn(key, pitch, performanceState().velocity, track.id);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(e.pointerId)) return;
    const key = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-midi-key]');
    if (key && e.currentTarget.contains(key)) play(e.pointerId, Number(key.dataset.midiKey));
  }
  function release(id: number) {
    if (pointers.current.delete(id)) noteOff(prefix + id);
  }
  const count = drums ? 16 : Math.min(25, 128 - base);
  const whites = Array.from({ length: count }, (_, i) => i).filter((i) => !blackKey(i)).length;
  let before = 0;
  return (
    <div className="midi-keyboard">
      <div className="midi-key-tools">
        <button
          className="midi-ops"
          title="Octave down · Z"
          aria-label="Octave down"
          onClick={() => octave(-1, drums)}
          disabled={base <= (drums ? 24 : 0)}
        >
          <ChevronDown size={14} />
        </button>
        <span>{noteName(base)}</span>
        <button
          className="midi-ops"
          title="Octave up · X"
          aria-label="Octave up"
          onClick={() => octave(1, drums)}
          disabled={base >= (drums ? 72 : 108)}
        >
          <ChevronUp size={14} />
        </button>
        <hr />
        <KeyboardToggle />
        <button
          className="midi-ops"
          aria-pressed={sustain}
          title="Hold notes until sustain is released"
          onClick={() => sustainLocal(!sustain)}
        >
          Sustain
        </button>
        <button className="midi-ops" title="All live notes off" aria-label="All live notes off" onClick={panic}>
          <OctagonX size={15} />
        </button>
      </div>
      <div
        className={'midi-keys' + (drums ? ' drum-pads' : '')}
        role="group"
        aria-label={drums ? 'Drum pads' : 'Play keys'}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const key = (e.target as HTMLElement).closest<HTMLElement>('[data-midi-key]');
          if (!key) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          play(e.pointerId, Number(key.dataset.midiKey));
        }}
        onPointerMove={move}
        onPointerCancel={(e) => release(e.pointerId)}
        onPointerUp={(e) => release(e.pointerId)}
        onLostPointerCapture={(e) => release(e.pointerId)}
        onContextMenu={(e) => e.preventDefault()}
      >
        {Array.from({ length: count }, (_, i) => {
          const pitch = base + i;
          const black = blackKey(i);
          const x = before - (black ? 0.31 : 0);
          if (!black) before++;
          const name = drums ? percussionName(pitch) : noteName(pitch);
          const typed = keys ? computer[i] : '';
          return (
            <button
              key={pitch}
              type="button"
              data-midi-key={pitch}
              className={'midi-key' + (black && !drums ? ' black' : '')}
              aria-label={name}
              style={
                drums ? undefined : { left: (x * 100) / whites + '%', width: ((black ? 0.62 : 1) * 100) / whites + '%' }
              }
              title={name + (typed ? ' · ' + typed : '')}
              aria-pressed={held.some((h) => h.track === track.id && h.event.pitch === pitch)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (!e.repeat) play(-pitch - 1, pitch);
                }
              }}
              onKeyUp={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  release(-pitch - 1);
                }
              }}
              onBlur={() => release(-pitch - 1)}
            >
              {drums ? <span>{name}</span> : null}
              <b>{typed || (i % 12 === 0 ? name : '')}</b>
            </button>
          );
        })}
      </div>
    </div>
  );
}
