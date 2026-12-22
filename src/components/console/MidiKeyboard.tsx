import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, KeyboardMusic, X } from 'lucide-react';
import { clamp, type Track } from '../../lib/console/model';
import { padPitch, type SamplerPatch } from '../../lib/console/sampler';
import { noteName, percussionName } from '../../lib/console/instrument';
import { lastPosition, typingBase, visibleKeys, whiteSpan } from '../../lib/console/keyLayout';
import {
  usePerformance,
  performanceState,
  performanceUpdate,
  noteOn,
  noteOff,
  sustainLocal,
  releaseKeys,
} from '../../lib/console/midiPerformance';
import { usePlayableKeys } from './usePlayableKeys';
import { adjust, useDesk } from './desk';
import { tapAfterDrag } from './Controls';
import { SizeHandle } from './SizeHandle';

const computer = 'AWSEDFTGYHUJKOLP';
const codeToPitch = new Map(Array.from(computer, (letter, i) => ['Key' + letter, i]));
const gestureKey = (modal: boolean) => (modal ? 'patch:' : 'roll:');

function baseFor(drums: boolean) {
  const { drumBase, keyPosition } = performanceState();
  return drums ? drumBase : typingBase(keyPosition);
}
function pageIndex(p: SamplerPatch, page: number) {
  return Math.min(page, Math.floor((p.slices.length - 1) / 16));
}
function octave(steps: number, drums: boolean, pads?: SamplerPatch) {
  if (pads) {
    performanceUpdate((s) => ({ padPage: pageIndex(pads, Math.max(0, pageIndex(pads, s.padPage) + steps)) }));
    return;
  }
  if (drums) performanceUpdate((s) => ({ drumBase: clamp(s.drumBase + steps * 12, 24, 72) }));
  else performanceUpdate((s) => ({ keyPosition: clamp(s.keyPosition + steps * 7, 0, lastPosition) }));
}
function enableKeyboard() {
  if (performanceState().keyboard) {
    releaseKeys('roll:pc:');
    releaseKeys('patch:pc:');
  }
  performanceUpdate((s) => ({ keyboard: !s.keyboard }));
}
export function useComputerKeys(track: Track, modal = false) {
  const pads = track.instrument.sampler?.mode === 'slices' ? track.instrument.sampler : undefined;
  const drums = !!pads || track.instrument.patch.kit !== 'off';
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
        (e.target instanceof Element &&
          e.target.closest('input,textarea,select,[contenteditable],[role=slider]:not([data-midi-wheel])'))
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
        const index = pads ? pageIndex(pads, performanceState().padPage) * 16 + offset : offset;
        if (!pads || index < pads.slices.length)
          noteOn(keyPrefix + e.code, pads ? padPitch(pads, index) : baseFor(drums) + offset, velocity, track.id);
      } else octave(e.code === 'KeyX' ? 1 : -1, drums, pads);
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
  }, [track.id, drums, modal, pads?.base, pads?.mapping, pads?.slices.length]);
}

export function KeyboardToggle() {
  const enabled = usePerformance((s) => s.keyboard);
  return (
    <button
      className="midi-ops"
      onTouchStart={tapAfterDrag}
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

// A single dock owns live touches and typing across all three panels.
// Switching views must not release a held key or reattach keyboard listeners.
export function KeyDock({ track, visible }: { track: Track; visible: boolean; key?: string }) {
  useComputerKeys(track);
  return visible ? <MidiKeyboard track={track} /> : null;
}
export function MidiKeyboard({ track, modal = false, wheels }: { track: Track; modal?: boolean; wheels?: ReactNode }) {
  const pads = track.instrument.sampler?.mode === 'slices' ? track.instrument.sampler : undefined;
  const drums = !!pads || track.instrument.patch.kit !== 'off';
  const held = usePerformance((s) => s.held);
  const keys = usePerformance((s) => s.keyboard);
  const sustain = usePerformance((s) => s.sustain);
  const bank = usePerformance((s) => (pads ? pageIndex(pads, s.padPage) : 0));
  const position = usePerformance((s) => (drums ? s.drumBase : s.keyPosition));
  const base = drums ? position : typingBase(position);
  const { play, release, events } = usePlayableKeys(track.id, drums, gestureKey(modal) + 'touch:');
  const pitches = drums
    ? Array.from({ length: 16 }, (_, i) => ({
        pitch: pads ? padPitch(pads, bank * 16 + i) : base + i,
        left: 0,
        width: 1,
        black: false,
      }))
    : visibleKeys(position);
  const panel = useRef<HTMLDivElement>(null);
  const preference = useDesk((s) => s.keysHeight);
  const [space, setSpace] = useState({ available: 140, narrow: false, compact: false });
  useLayoutEffect(() => {
    if (modal) return;
    const element = panel.current;
    const dock = element.parentElement;
    const update = () => {
      const available = dock.clientHeight - 40; // octave bar, padding and border
      const narrow = element.clientWidth < 484;
      const compact = dock.clientHeight < 180;
      setSpace((s) =>
        s.available === available && s.narrow === narrow && s.compact === compact ? s : { available, narrow, compact },
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    update();
    return () => observer.disconnect();
  }, [modal]);
  const min = drums && space.narrow ? 84 : 48;
  const max = Math.max(min, space.available - 88);
  const size = clamp(preference ?? (drums && space.narrow ? 105 : 75), min, max);
  return (
    <div className="midi-keyboard" ref={panel}>
      <div className="midi-key-tools">
        <button
          className="midi-ops"
          onTouchStart={tapAfterDrag}
          title="Octave down · Z"
          aria-label={pads ? 'Previous pads' : 'Octave down'}
          onClick={() => octave(-1, drums, pads)}
          disabled={pads ? bank === 0 : position <= (drums ? 24 : 0)}
        >
          <ChevronDown size={14} />
        </button>
        <span>
          {pads ? 'Pads ' + (1 + bank * 16) + '–' + Math.min((bank + 1) * 16, pads.slices.length) : noteName(base)}
        </span>
        <button
          className="midi-ops"
          onTouchStart={tapAfterDrag}
          title="Octave up · X"
          aria-label={pads ? 'Next pads' : 'Octave up'}
          onClick={() => octave(1, drums, pads)}
          disabled={pads ? bank >= Math.floor((pads.slices.length - 1) / 16) : position >= (drums ? 72 : lastPosition)}
        >
          <ChevronUp size={14} />
        </button>
        {modal || space.compact ? (
          <span className="midi-key-gap">{wheels}</span>
        ) : (
          <SizeHandle
            label="Resize playable keys"
            orientation="horizontal"
            className="midi-key-resize"
            size={size}
            min={min}
            max={max}
            set={(keysHeight) => adjust({ keysHeight })}
          />
        )}
        <KeyboardToggle />
        <button
          className="midi-ops"
          onTouchStart={tapAfterDrag}
          aria-pressed={sustain}
          title="Hold notes until sustain is released"
          onClick={() => sustainLocal(!sustain)}
        >
          Sustain
        </button>
      </div>
      <div
        className={'midi-keys' + (drums ? ' drum-pads' : '')}
        role="group"
        aria-label={pads ? 'Slice pads' : drums ? 'Drum pads' : 'Play keys'}
        style={modal ? undefined : { height: size }}
        title={drums ? undefined : 'Slide with two fingers or drag with the right mouse button to change octaves'}
        {...events}
        onContextMenu={(e) => e.preventDefault()}
      >
        {pitches.map(({ pitch, black, left, width }, i) => {
          const pad = bank * 16 + i;
          if (pads && pad >= pads.slices.length) return <span key={pitch} className="empty-pad" />;
          const name = pads
            ? 'Slice ' + (pad + 1) + ' · ' + noteName(pitch)
            : drums
              ? percussionName(pitch)
              : noteName(pitch);
          const typed = keys ? computer[pads ? i : pitch - base] : '';
          return (
            <button
              key={pitch}
              type="button"
              data-midi-key={pitch}
              className={'midi-key' + (black && !drums ? ' black' : '')}
              aria-label={name}
              style={
                drums
                  ? undefined
                  : { left: ((left - position) * 100) / whiteSpan + '%', width: (width * 100) / whiteSpan + '%' }
              }
              title={name + (typed ? ' · ' + typed : '')}
              aria-pressed={held.some(
                (h) => h.track === track.id && (h.event.pitch === pitch || h.voices.some((v) => v.pitch === pitch)),
              )}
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
              {drums ? <span>{pads ? 'S' + (pad + 1) + ' ' + noteName(pitch) : name}</span> : null}
              <b>{typed || (pitch % 12 === 0 ? name : '')}</b>
            </button>
          );
        })}
      </div>
    </div>
  );
}
