import { ride, useRide } from './liveControls';
import { useEffect, useRef, type PointerEvent } from 'react';
import { performanceState, playWheel, resetWheels, usePerformance } from '../../lib/console/midiPerformance';
import { wasHeld } from './laneGesture';
import { parameterReset } from '../parameterReset';

type Axis = 'bend' | 'modulation';
type Contact = { id: number; y: number; start: number; scale: number; pending?: Event };

function Wheel({ track, kind, offset }: { track: string; kind: Axis; offset: number }) {
  const raw = usePerformance((s) => s.wheels[kind]);
  const writing = useRide(track);
  const pitch = kind === 'bend';
  const label = pitch ? 'Pitch wheel' : 'Modulation wheel';
  const min = pitch ? -2 : 0;
  const max = pitch ? 2 : 127;
  const result = Math.max(min, Math.min(max, raw + offset));
  const value = writing ? result : raw;
  const amount = pitch ? (value > 0 ? '+' : '') + value.toFixed(2) : String(value);
  const held = useRef<Contact>();
  const keyboard = useRef('');
  useEffect(() => {
    // Global panic already restores the two values on page/window blur.
    // Forget any stale capture so subsequent pointer moves stay silent.
    function clear() {
      held.current = undefined;
      keyboard.current = '';
    }
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    return () => {
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clear);
    };
  }, []);

  function input(v: number) {
    const key = pitch ? 'synth.bendOffset' : 'synth.modOffset';
    const target = Math.max(min, Math.min(max, v));
    const mapped = pitch ? Math.round(target * 100) / 100 : Math.round(target);
    if (!ride(track, { [key]: mapped - raw })) playWheel(kind, v);
  }
  function releaseKey() {
    if (pitch && keyboard.current) input(0);
    keyboard.current = '';
  }
  function down(e: PointerEvent<HTMLSpanElement>) {
    // A secondary contact can operate the wheel while the first hand
    // plays a note, without entering the keyboard's two-finger pan.
    if (e.button !== 0 || held.current) return;
    e.preventDefault();
    const el = e.currentTarget;
    if (e.isPrimary) el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    const rail = el.querySelector('.synth-wheel-rail').getBoundingClientRect();
    const full = rail.height > 20;
    const range = max - min;
    const travel = full ? rail.height : 88;
    // A primary touch may turn into a context hold. Keep the raw MIDI
    // controller untouched until it moves or taps. A second finger can
    // still bend a note immediately while the first is playing the keys.
    const pending = e.pointerType !== 'mouse' && e.isPrimary ? e.nativeEvent : undefined;
    let start = value;
    if (full && !e.shiftKey) {
      const fraction = (rail.bottom - e.clientY) / travel;
      start = Math.min(max, Math.max(min, min + fraction * range));
      if (!pending) {
        input(start);
        if (!writing) start = performanceState().wheels[kind];
      }
    }
    held.current = { id: e.pointerId, y: e.clientY, start, scale: range / (e.shiftKey ? 4 * travel : travel), pending };
  }

  function up(e: PointerEvent<HTMLSpanElement>) {
    if (held.current?.id !== e.pointerId) return;
    const { pending, start } = held.current;
    held.current = undefined;
    if (pending) {
      if (e.type === 'pointerup' && !wasHeld(pending) && !pitch) input(start);
      return;
    }
    if (pitch || e.type !== 'pointerup') input(0);
  }
  return (
    <span
      role="slider"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={amount + (pitch ? ' semitones' : ' of 127')}
      className="synth-wheel"
      data-midi-wheel={kind}
      data-lane-key={pitch ? 'synth.bendOffset' : 'synth.modOffset'}
      tabIndex={0}
      title={
        (pitch ? 'Pitch bend · ±2 semitones · release to center' : 'Modulation · CC1 · double-tap to clear') +
        ' · Drag vertically or use arrow keys'
      }
      {...parameterReset(() => input(0))}
      onPointerDown={down}
      onPointerMove={(e) => {
        const contact = held.current;
        if (contact?.id !== e.pointerId || (contact.pending && wasHeld(contact.pending))) return;
        contact.pending = undefined;
        input(contact.start + (contact.y - e.clientY) * contact.scale);
      }}
      onPointerUp={up}
      onPointerCancel={up}
      onLostPointerCapture={up}
      onContextMenu={(e) => e.preventDefault()}
      onBlur={releaseKey}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey || held.current) return;
        const step = pitch ? (e.shiftKey ? 0.01 : 0.1) : 1;
        const page = pitch ? 1 : 10;
        const delta = {
          ArrowRight: step,
          ArrowUp: step,
          ArrowLeft: -step,
          ArrowDown: -step,
          PageUp: page,
          PageDown: -page,
        }[e.key];
        if (delta === undefined && !['Home', 'End', 'Enter', ' '].includes(e.key)) return;
        e.preventDefault();
        keyboard.current = e.key;
        input(delta !== undefined ? value + delta : e.key === 'End' ? max : e.key === 'Home' ? min : 0);
      }}
      onKeyUp={(e) => {
        if (e.key === keyboard.current) releaseKey();
      }}
    >
      <span>{pitch ? 'Pitch' : 'Mod'}</span>
      <span className="synth-wheel-rail">
        <span style={{ bottom: ((value - min) * 100) / (max - min) + '%' }} />
        {offset !== 0 && <i aria-hidden style={{ bottom: ((result - min) * 100) / (max - min) + '%' }} />}
      </span>
      <b>{amount}</b>
    </span>
  );
}

export function SynthWheels({ track, bend, mod }: { track: string; key?: string; bend: number; mod: number }) {
  useEffect(() => resetWheels, []);
  return (
    <span className="synth-wheels">
      <Wheel track={track} kind="bend" offset={bend} />
      <Wheel track={track} kind="modulation" offset={mod} />
    </span>
  );
}
