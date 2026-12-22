import { useEffect, useRef, type PointerEvent } from 'react';
import { keyPosition } from '../../lib/console/keyLayout';
import {
  performanceState,
  performanceUpdate,
  noteOn,
  noteOff,
  cancelKeyTouch,
  releaseKeys,
} from '../../lib/console/midiPerformance';

type Contact = { pitch: number; x: number; y: number; x0: number; y0: number; touch: boolean; started: number };
type Slide = { origin: number; width: number; panning: boolean };
type KeyPointer = PointerEvent<HTMLDivElement>;

export function usePlayableKeys(track: string, drums: boolean, prefix: string) {
  const fingers = useRef(new Map<number, Contact>()).current;
  const sounding = useRef(new Map<number, number>()).current;
  const slide = useRef<Slide>();
  const timer = useRef<number>();
  function clear() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }
  useEffect(() => {
    function reset() {
      clear();
      slide.current = undefined;
      fingers.clear();
      sounding.clear();
      releaseKeys(prefix);
    }
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', reset);
    return () => {
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', reset);
      reset();
    };
  }, [track, prefix, drums, fingers, sounding]);

  function play(id: number, pitch: number) {
    const active = sounding.get(id);
    if (pitch === active) return;
    if (active !== undefined) noteOff(prefix + id);
    sounding.set(id, pitch);
    noteOn(prefix + id, pitch, performanceState().velocity, track);
  }
  function release(id: number) {
    if (sounding.delete(id)) noteOff(prefix + id);
  }
  function playPending() {
    clear();
    if (slide.current?.panning) return;
    for (const [id, f] of fingers) play(id, f.pitch);
  }
  function down(e: KeyPointer) {
    const right = !drums && e.button === 2 && e.pointerType === 'mouse';
    const key = (e.target as HTMLElement).closest<HTMLElement>('[data-midi-key]');
    if (!key || (e.button !== 0 && !right)) return;
    e.preventDefault();
    const { pointerId: id, clientX: x, clientY: y } = e;
    const touch = e.pointerType === 'touch';
    e.currentTarget.setPointerCapture(id);
    fingers.set(id, { pitch: Number(key.dataset.midiKey), x, y, x0: x, y0: y, touch, started: performance.now() });
    if (slide.current?.panning) return;
    if (right || (!drums && fingers.size === 2 && [...fingers.values()].every((f) => f.touch))) {
      for (const f of fingers.values()) {
        f.x0 = f.x;
        f.y0 = f.y;
      }
      slide.current = { origin: performanceState().keyPosition, width: e.currentTarget.clientWidth, panning: right };
      clear();
      // Leave one short window for the second finger to move. Stationary
      // two-finger taps are chords, including taps shorter than this timer.
      if (!right) timer.current = window.setTimeout(playPending, 60);
    } else if (touch && !drums && fingers.size === 1) {
      timer.current = window.setTimeout(playPending, 14);
    } else {
      slide.current = undefined;
      playPending();
    }
  }
  function move(e: KeyPointer) {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    f.x = e.clientX;
    f.y = e.clientY;
    const s = slide.current;
    if (s) {
      const points = [...fingers.values()];
      if (points.length !== (points[0].touch ? 2 : 1)) return;
      const dx = points.reduce((sum, k) => sum + k.x - k.x0, 0) / points.length;
      if (!s.panning) {
        const dy = points.reduce((sum, k) => sum + k.y - k.y0, 0) / points.length;
        if (Math.abs(dx) < Math.max(5, Math.abs(dy)) || !points.every((k) => (k.x - k.x0) * Math.sign(dx) > 2)) return;
        s.panning = true;
        clear();
        for (const [id, contact] of fingers) {
          if (!sounding.delete(id)) continue;
          // Keep deliberately held notes made before the gesture.
          if (performance.now() - contact.started < 250) cancelKeyTouch(prefix + id);
          else noteOff(prefix + id);
        }
      }
      performanceUpdate({ keyPosition: keyPosition(s.origin, dx, s.width) });
      return;
    }
    const key = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-midi-key]');
    if (!key || !e.currentTarget.contains(key)) return;
    const pitch = Number(key.dataset.midiKey);
    if (f.pitch === pitch) return;
    playPending();
    f.pitch = pitch;
    play(e.pointerId, pitch);
  }
  function up(e: KeyPointer) {
    const id = e.pointerId;
    if (!fingers.has(id)) return;
    if (e.type === 'pointerup' && timer.current !== undefined) playPending();
    fingers.delete(id);
    release(id);
    // Never play a remaining finger when the pair lifts asynchronously.
    if (!fingers.size || !slide.current?.panning) slide.current = undefined;
    if (!fingers.size) clear();
  }
  return {
    play,
    release,
    events: {
      onPointerDown: down,
      onPointerMove: move,
      onPointerUp: up,
      onPointerCancel: up,
      onLostPointerCapture: up,
    },
  };
}
