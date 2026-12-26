import { mix, recorder, session, setSession, useConsole } from '../../lib/console/session';
import { clamp, mutedDb, valueAt, type Point, type Track } from '../../lib/console/model';
import { canRecord, monitorTrack, pendingLane } from '../../lib/console/automationRecorder';
import type { AutomationInput } from '../../lib/console/automationTake';

export function useRide(id: string) {
  return useConsole((s) => canRecord(s, id));
}
// Subscribing to an optional monitor would flip every mounted strip
// between undefined and its saved track on the first and last move.
// Return the stable source on both sides unless this strip changed.
export function useMonitor(source: Track, active = true) {
  return useConsole((s) => (active ? (monitorTrack(s, source.id) ?? source) : source));
}
export function usePendingLane(id: string, key: string) {
  return useConsole((s) => pendingLane(s, id, key));
}

// Resolve values from the control's typed update, not from pixel positions
// or formatted DOM text. Pointer ownership supplies Touch's release boundary.
// A tap on a menu, a long press, and scrolling never write by themselves.
type Gesture = { id: string; keys: string[]; token: symbol; timer?: number; stale?: boolean };
const held = new Map<number | string, Gesture>();
export function staleGesture(pointerId: number) {
  return held.get(pointerId)?.stale;
}
function address(target: EventTarget) {
  const el = target instanceof Element ? target.closest<HTMLElement>('[data-lane-key]') : undefined;
  const id = el?.closest<HTMLElement>('[data-lane-track]')?.dataset.laneTrack;
  if (!id || !el?.dataset.laneKey) return;
  return { id, keys: [el.dataset.laneKey, ...(el.dataset.otherKeys?.split(' ') ?? [])] };
}
export function canDrag(e: { target: EventTarget; isPrimary: boolean; pointerType: string }) {
  if (e.isPrimary) return true;
  const id = e.pointerType === 'touch' && address(e.target)?.id;
  return !!id && canRecord(session(), id);
}
export function ride(id: string, values: AutomationInput) {
  let token: symbol;
  for (const gesture of held.values()) {
    if (gesture.id === id && gesture.keys.some((key) => Object.hasOwn(values, key))) {
      // Finishing a pass with a finger still down must never turn its
      // remaining movement into a manual trim, or start another pass.
      if (gesture.stale) return true;
      token = gesture.token;
    }
  }
  if (!canRecord(session(), id)) return false;
  const active = session().writing[id];
  if (!recorder.input(id, values, token)) return false;
  const key = Object.keys(values)[0];
  const s = session();
  if (!active?.includes(key) && (s.automation[id] !== key || s.pointSelection?.track === id))
    setSession({
      automation: { ...s.automation, [id]: key },
      pointSelection: s.pointSelection?.track === id ? undefined : s.pointSelection,
    });
  return true;
}

// Pan and gain use additive trims in the project. All three surfaces
// follow the actual level during playback and expose the static base
// when stopped. In Read a manual adjustment still edits just the base.
export function useTrim(id: string, key: 'gain' | 'pan', base: number, points: Point[], time: number) {
  const rolling = useConsole((s) => s.rolling && !!points.length);
  const db = key === 'gain';
  const trim = valueAt(points, time, 0);
  const effective = db ? (base <= mutedDb || trim <= mutedDb ? mutedDb : base + trim) : clamp(base + trim, -100, 100);
  const round = (n: number) => (db ? clamp(Math.round(10 * n) / 10, mutedDb, 12) : clamp(Math.round(n), -100, 100));
  const update = (n: number) => {
    const target = round(n);
    if (ride(id, { [key]: target })) return;
    const relative = rolling && !(db && (target <= mutedDb || trim <= mutedDb));
    mix(id, { [key]: round(target - (relative ? trim : 0)) }, key + id);
  };
  return { value: rolling ? round(effective) : base, effective, update, rolling };
}

export function bindControlGestures() {
  const abort = new AbortController();
  const options = { signal: abort.signal, capture: true };
  function release(key: number | string) {
    const current = held.get(key);
    if (!current) return;
    clearTimeout(current.timer);
    held.delete(key);
    recorder.release(current.token);
  }
  function releaseAll() {
    for (const key of held.keys()) release(key);
  }
  function begin(key: number | string, target: EventTarget) {
    if (!session().rolling) return;
    const hit = address(target);
    if (!hit || !canRecord(session(), hit.id)) return;
    release(key);
    const entry: Gesture = { ...hit, token: Symbol() };
    held.set(key, entry);
    return entry;
  }
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.button) begin(e.pointerId, e.target);
    },
    options,
  );
  // Let the control handle a final tap, cancelled drag or spring-loaded
  // pitch wheel before we close its Touch interval. The timer covers
  // controls which consume the event before it reaches the document.
  const fallback = (key: number | string) => {
    const gesture = held.get(key);
    if (!gesture || gesture.timer !== undefined) return;
    gesture.timer = window.setTimeout(() => release(key), 0);
  };
  const bubble = { signal: abort.signal };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    document.addEventListener(type, (e) => fallback(e.pointerId), options);
    document.addEventListener(type, (e) => release(e.pointerId), bubble);
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') return releaseAll();
      if (!e.repeat && /^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End)$/.test(e.key)) begin(e.key, e.target);
    },
    options,
  );
  document.addEventListener('keyup', (e) => fallback(e.key), options);
  document.addEventListener('keyup', (e) => release(e.key), bubble);
  document.addEventListener(
    'wheel',
    (e) => {
      if (!e.deltaY || !(e.target instanceof Element)) return;
      const dial = e.target.closest('.device-dial');
      if (!dial || dial !== document.activeElement) return;
      const current = held.get('wheel');
      const lane = address(dial);
      const wheel =
        current && current.id === lane?.id && current.keys[0] === lane.keys[0] ? current : begin('wheel', dial);
      if (!wheel) return;
      clearTimeout(wheel.timer);
      wheel.timer = window.setTimeout(() => release('wheel'), 180);
    },
    { ...options, passive: true },
  );
  window.addEventListener('blur', releaseAll, options);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) releaseAll();
    },
    options,
  );
  const unsubscribe = useConsole.subscribe((s, previous) => {
    if (s.rolling === previous.rolling && s.modes === previous.modes) return;
    for (const gesture of held.values()) {
      if (!s.rolling || s.modes[gesture.id] !== previous.modes[gesture.id]) gesture.stale = true;
    }
  });
  return () => {
    unsubscribe();
    abort.abort();
    releaseAll();
  };
}
