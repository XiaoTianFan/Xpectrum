import { recorder, session, useConsole } from '../../lib/console/session';
import { canRecord, modeFor } from '../../lib/console/automationRecorder';
import type { AutomationInput, AutomationMode } from '../../lib/console/automationTake';
import { automationModes } from '../../lib/console/automationTake';
import { touchReturn } from '../../lib/console/automationStroke';
import { check, type Job } from '../jobs';
import type { Args } from '../catalog';
import { findTrack, only, read, liveRevision } from './context';
import { liveValues } from './parameters';

type Control = Args<'console_transport'>;
type Gesture = {
  token: symbol;
  connection?: AbortSignal;
  controls: Map<string, AutomationInput>;
  timer?: number;
  expiresAt?: number;
};
const gestures = new Map<string, Gesture>();
const ownedModes = new Map<string, { connection: AbortSignal; previous: AutomationMode }>();
const watched = new WeakSet<AbortSignal>();
const lease = 30000;
export const automationInfo = {
  modes: automationModes,
  actions: ['mode', 'adjust', 'begin', 'move', 'release'],
  touchReturnSeconds: touchReturn,
  gestureTimeoutSeconds: lease / 1000,
  timing: 'Absolute control values for live moves and ride. Stored gain and pan points are trims.',
  maxPoints: 50000,
};

function forget(id: string, g: Gesture) {
  clearTimeout(g.timer);
  gestures.delete(id);
}
function release(id: string, g: Gesture) {
  forget(id, g);
  recorder.release(g.token);
}
function stillHeld(g: Gesture) {
  for (const [id, controls] of g.controls) {
    if (!canRecord(session(), id)) return false;
    for (const key in controls) if (recorder.owner(id, key) !== g.token) return false;
  }
  return true;
}
function renew(id: string, g: Gesture) {
  clearTimeout(g.timer);
  g.expiresAt = performance.now() + lease;
  g.timer = window.setTimeout(() => release(id, g), lease);
}
// Recover a dropped begin response, without disclosing another
// collaborator's gesture IDs or refreshing a lease on a read.
export function heldGestures(connection?: AbortSignal) {
  const now = performance.now();
  const held = new Map<
    symbol,
    { gestureId: string; expiresIn: number; channels: { track: string; keys: string[] }[] }
  >();
  for (const [gestureId, g] of gestures)
    if (connection === g.connection && stillHeld(g)) {
      held.set(g.token, {
        gestureId,
        expiresIn: Math.max(0, (g.expiresAt - now) / 1000),
        channels: Array.from(g.controls, ([track, values]) => ({ track, keys: Object.keys(values) })),
      });
    }
  return held;
}
// A local pointer can always take over a lane. Never re-grab it with
// a delayed move, a command from a previous pass or a different pairing.
useConsole.subscribe((s, old) => {
  if (s.rolling === old.rolling && s.modes === old.modes && s.project === old.project) return;
  for (const [id, g] of gestures) {
    if (!s.rolling) forget(id, g);
    else if (!stillHeld(g)) {
      forget(id, g);
      // A rebase can remove a held lane. Finish other linked touches
      // outside the store notification, without claiming the new owner.
      queueMicrotask(() => recorder.release(g.token));
    }
  }
  for (const id of ownedModes.keys()) {
    if (s.modes[id] !== old.modes[id] || !s.project.tracks.some((t) => t.id === id)) ownedModes.delete(id);
  }
});
function watch(connection?: AbortSignal) {
  if (!connection || watched.has(connection)) return;
  watched.add(connection);
  connection.addEventListener(
    'abort',
    () => {
      for (const [id, g] of gestures) if (g.connection === connection) release(id, g);
      const disarm = new Map<string, AutomationMode>();
      for (const [track, owner] of ownedModes)
        if (owner.connection === connection) {
          ownedModes.delete(track);
          disarm.set(track, owner.previous);
        }
      if (disarm.size) recorder.setModes(disarm);
    },
    { once: true },
  );
}
const required = ['action', 'ifConsoleRevision', 'ifPlaybackId'];
export function arm(a: Control, job: Job) {
  const c = read(a);
  only(a, ...required, 'track', 'automationMode', 'modes', 'allowWrite');
  if (a.modes) check(!a.track && !a.automationMode, 'Supply modes or one track and automationMode.');
  else check(a.track && a.automationMode, 'Specify track and automationMode.');
  const modes = new Map<string, AutomationMode>();
  const before = session();
  for (const option of a.modes ?? [a]) {
    const t = findTrack(c, option.track);
    check(!modes.has(t.id), 'Choose each track once.');
    if (before.rolling && option.automationMode === 'write' && modeFor(before, t.id) !== 'write')
      check(a.allowWrite, 'Set allowWrite to enter Write during playback and overwrite existing automation.');
    modes.set(t.id, option.automationMode);
  }
  watch(job.connection);
  // Preserve modes set by the local player across multiple remote
  // changes. Never re-arm a destructive Write on disconnect.
  const restore = new Map<string, AutomationMode>();
  if (job.connection)
    for (const [id, mode] of modes) {
      const current = modeFor(before, id);
      if (mode !== 'read' && mode !== current) {
        const previous = ownedModes.get(id)?.previous ?? current;
        restore.set(id, previous === 'write' ? 'read' : previous);
      }
    }
  const recordedAt = recorder.setModes(modes);
  for (const [id, previous] of restore) ownedModes.set(id, { connection: job.connection, previous });
  return {
    revision: liveRevision(),
    recordedAt,
    modes: Array.from(modes, ([track, automationMode]) => ({ track, automationMode })),
  };
}

export function perform(a: Control, job: Job) {
  const { action, gestureId, track, values, moves } = a;
  only(a, ...required, 'track', 'values', 'moves', 'gestureId');
  const ending = action === 'release';
  check(!!gestureId === (action === 'move' || ending), 'Use gestureId only to move or release a gesture.');
  const g = gestureId ? gestures.get(gestureId) : undefined;
  if (gestureId) {
    check(g && g.connection === job.connection, 'This gesture ended or belongs to another session.', 'STALE_GESTURE');
    if (!stillHeld(g)) {
      release(gestureId, g);
      check(false, 'The control changed hands or its mode changed. Begin a new gesture.', 'STALE_GESTURE');
    }
  }
  check(session().rolling, 'Start Console playback in Touch, Latch or Write before adjusting a control.');
  check(!moves || (!track && !values), 'Specify moves or one track and values.');
  const items = moves ?? (ending && !track && !values ? [] : [{ track, values }]);
  const c = read(a);
  const inputs = new Map<string, AutomationInput>();
  for (const move of items) {
    check(move.track, 'Supply a track.');
    const t = findTrack(c, move.track);
    check(canRecord(session(), t.id), 'Choose Touch, Latch or Write for ' + t.name + ' first.');
    check(!inputs.has(t.id), 'Group all controls on the same track together.');
    const changes = liveValues(c, t, move.values);
    for (const key in changes) {
      check(!g || Object.hasOwn(g.controls.get(t.id) ?? {}, key), 'Move only controls acquired by begin.');
      check(recorder.owner(t.id, key) === g?.token, 'Another gesture is holding ' + key + '.', 'BUSY');
    }
    inputs.set(t.id, changes);
  }
  const begin = action === 'begin';
  if (begin && gestures.size >= 32) {
    for (const [id, gesture] of gestures) if (!stillHeld(gesture)) release(id, gesture);
    check(gestures.size < 32, 'Release an existing gesture before starting another.', 'BUSY');
  }
  const id = begin ? crypto.randomUUID() : gestureId;
  const held: Gesture | undefined = begin ? { token: Symbol(), connection: job.connection, controls: inputs } : g;
  const recordedAt = recorder.perform(inputs, held?.token, ending);
  check(recordedAt, 'Playback stopped.', 'STALE_PLAYBACK');
  if (held) {
    if (ending) forget(id, held);
    else {
      watch(job.connection);
      gestures.set(id, held);
      renew(id, held);
    }
  }
  return {
    revision: liveRevision(),
    recordedAt,
    ...(held && { gestureId: id, holding: !ending, ...(!ending && { expiresIn: lease / 1000 }) }),
  };
}
