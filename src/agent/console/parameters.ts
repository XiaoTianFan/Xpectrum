import { pulse } from '../../lib/console/tempo';
import type { Args } from '../catalog';
import { check } from '../jobs';
import { type Context, read, findTrack, validRange, setTrack, changedStrip, only } from './context';
import { type Track, type Strip, type Point, stripFor, maxTime } from '../../lib/console/model';
import {
  type AutomationParameter,
  automationParameters,
  readingAt,
  parameterLabel,
  withLane,
  validLane,
} from '../../lib/console/automation';
import { firstPoint, mergePoints, splicePoints } from '../../lib/console/pointOps';
import { toneShapes } from '../../lib/console/rack';
import { sampleRange } from '../../lib/console/sampler';
import { windowNames, type Boundary, type SampleWindow } from '../../lib/console/samplerWindow';
import { filterKeys, loopKeys, triggerKeys } from '../../lib/console/samplerLanes';
import { session, recorder } from '../../lib/console/session';
import { monitorTrack, pendingLane } from '../../lib/console/automationRecorder';
import { transport } from '../../lib/console/transport';
import { deviceValues } from './devices';
import type { Op } from './schema';

const trim = (k: string) => k === 'gain' || k === 'pan';
export function matches(p: AutomationParameter, raw: number | string | boolean) {
  const n =
    typeof raw === 'number' ? raw : typeof raw === 'boolean' ? (p.toggle ? +raw : NaN) : p.choices?.indexOf(raw);
  check(
    Number.isFinite(n) && n >= p.min && n <= p.max && (!(p.discrete || p.toggle || p.choices) || Number.isInteger(n)),
    p.key +
      ' requires ' +
      (p.choices
        ? 'one of the listed choices'
        : p.toggle
          ? 'a boolean'
          : 'a value in ' + p.min + '…' + p.max + ' ' + p.unit) +
      '.',
  );
  return n;
}
export function resolveKey(c: Context, key: string) {
  const send = /^send\.([@#][^.]+)\.(gain|pre)$/.exec(key);
  return send ? 'send.' + findTrack(c, send[1]).id + '.' + send[2] : key;
}
export function findParameter(c: Context, t: Track, input: string) {
  const key = resolveKey(c, input);
  const p = automationParameters(t, stripFor(t, c.library), c.project.tracks).find((p) => p.key === key);
  check(p, 'Unknown control ' + key + ' for ' + t.name + '. Use console_parameters.', 'NOT_FOUND');
  return p;
}

export function parameters(a: Args<'console_parameters'>) {
  const base = read({ ifConsoleRevision: a.ifConsoleRevision, previewId: a.previewId });
  const original = findTrack(base, a.track);
  const c = a.includePending ? read(a, original.id) : base;
  const t = a.includePending ? findTrack(c, original.id) : original;
  const s = stripFor(t, c.library);
  const now = c.capturedAt?.time ?? recorder.position()?.time ?? transport().seconds;
  const at = a.at ?? now;
  const state = session();
  const monitor = !c.previewId && monitorTrack(state, t.id);
  const live = monitor && stripFor(monitor, c.library);
  check(!a.range || a.key, 'Use range with one parameter key.');
  check(!(a.key && a.keys), 'Choose key or keys.');
  if (a.range) validRange(a.range);
  const all = automationParameters(t, s, c.project.tracks);
  let list = all;
  if (a.key || a.keys) {
    const byKey = new Map(all.map((p) => [p.key, p]));
    list = (a.keys ?? [a.key]).map((input) => {
      const key = resolveKey(c, input);
      const p = byKey.get(key);
      check(p, 'Unknown control ' + key + ' for ' + t.name + '. Use console_parameters.', 'NOT_FOUND');
      byKey.delete(key);
      return p;
    });
  }
  const pending = (key: string) => live && pendingLane(state, t.id, key);
  if (!a.key)
    list = list.filter(
      (p) =>
        (!a.group || a.group === p.group) &&
        (!a.automatedOnly || s.curves[p.key]?.length || s.bypassed?.[p.key]?.length || pending(p.key)),
    );
  const one = a.key ? list[0] : undefined;
  const points = one && (s.bypassed?.[one.key] ?? s.curves[one.key] ?? []);
  const first = a.range ? firstPoint(points, a.range.start) : 0;
  const last = a.range ? firstPoint(points, a.range.end, true) : points?.length;
  const controls = (one ? [one] : list.slice(a.offset, a.offset + a.limit)).map((p) => {
    const { key, label, group, min, max, step, unit, toggle, choices, log, timing } = p;
    const ps = s.curves[key] ?? [];
    const { base, lane, current, sampledAt } = readingAt(t, s, p, pulse(c.project), at);
    return {
      key,
      label,
      group,
      min,
      max,
      step,
      unit,
      log,
      choices,
      base,
      current,
      display: parameterLabel(p, current),
      ...(pending(key) && {
        pending: true,
        liveValue: readingAt(monitor, live, p, pulse(c.project), now).current,
        writing: !!state.writing[t.id]?.includes(key),
      }),
      type: toggle ? 'boolean' : choices ? 'choice' : p.discrete || key.startsWith('midi.') ? 'integer' : 'number',
      interpolation: toggle || p.discrete || choices ? 'step' : 'linear',
      timing: timing ?? 'continuous',
      mode: trim(key) ? 'trim' : 'absolute',
      lane,
      sampledAt,
      automation: ps.length ? 'active' : s.bypassed?.[key]?.length ? 'disabled' : 'none',
      count: ps.length || s.bypassed?.[key]?.length || 0,
    };
  });
  return {
    revision: c.revision,
    previewId: c.previewId,
    track: t.id,
    at,
    controls,
    capturedAt: c.capturedAt,
    points: points?.slice(first + a.offset, Math.min(last, first + a.offset + a.limit)),
    total: points ? last - first : list.length,
    offset: a.offset,
  };
}

// Saved tracks are immutable during playback. Do not allocate hundreds of
// pad descriptions on every pointer-sized move. A changed strip (including
// switching to an edited print) must resolve the parameter set again.
const catalogs = new WeakMap<Track, { strip: Strip; controls: Map<string, AutomationParameter> }>();
export function liveCatalog(t: Track, strip: Strip) {
  const item = catalogs.get(t);
  if (item?.strip === strip) return item.controls;
  const controls = new Map(automationParameters(t, strip).map((p) => [p.key, p]));
  catalogs.set(t, { strip, controls });
  return controls;
}
// Validate the whole simultaneous gesture before any lane can punch in.
export function liveValues(c: Context, track: Track, values: Args<'console_transport'>['values']) {
  check(values?.length, 'Supply one or more controls to adjust.');
  const strip = stripFor(track, c.library);
  const list = liveCatalog(track, strip);
  const move: Record<string, number> = {};
  for (const item of values) {
    const key = resolveKey(c, item.key);
    const p = list.get(key);
    check(p && !Object.hasOwn(move, key), 'Unknown or duplicate control ' + key + '. Use console_parameters.');
    check(!strip.bypassed?.[key], 'Enable automation on ' + key + ' first.');
    move[key] = matches(p, item.value);
  }
  return move;
}

// The same catalog drives manual writes, readouts and lane edits. Resolve
// names before assigning fields and never traverse a user-supplied path.
export function manual(c: Context, a: Op<'parameters'>) {
  const t = findTrack(c, a.track);
  let s = stripFor(t, c.library);
  const list = new Map(automationParameters(t, s, c.project.tracks).map((p) => [p.key, p]));
  const next: Partial<Track> = {};
  let instr = t.instrument;
  const boundaries: Partial<SampleWindow> = {};
  const midi = new Map<string, number>();
  const changed: string[] = [];
  for (const { key: input, value } of a.values) {
    const key = resolveKey(c, input);
    const p = list.get(key);
    check(p, 'Unknown or duplicate control ' + key + ' on ' + t.name + '. Use console_parameters.');
    list.delete(key);
    const n = matches(p, value);
    const bypass = s.curves[key]?.length && (a.bypassAutomation || !trim(key));
    if (bypass) {
      check(a.bypassAutomation, 'Disable automation on ' + key + ' first, or set bypassAutomation.');
      s = withLane(s, key, s.curves[key], true);
    }
    const base = key === 'gain' || key === 'pan' ? s[key] : p.value;
    const v = p.toggle ? !!n : n;
    const [unit, name, pad, sub] = key.split('.');
    if (key === 'mute' || key === 'solo') next[key] = !!n;
    else if (unit === 'send') next.sends = (next.sends ?? t.sends).map((x) => (x.to === name ? { ...x, [pad]: v } : x));
    else if (unit === 'fx') s = { ...s, fx: { ...s.fx, [name]: p.choices ? toneShapes[n] : v } };
    else if (unit === 'synth') instr = { ...instr, patch: { ...instr.patch, [name]: p.choices ? p.choices[n] : n } };
    else if (unit === 'midi') midi.set(key, n);
    else if (unit === 'sampler') {
      const patch = instr.sampler;
      if (Object.hasOwn(windowNames, name)) {
        check(patch.mode === 'keys', 'Sample window controls require Chromatic mode.');
        boundaries[name as Boundary] = Math.round(n * instr.sample.rate);
      } else if (name === 'pad') {
        check(!!patch.slices[+pad - 1], 'Choose a mapped pad.');
        instr = {
          ...instr,
          sampler: { ...patch, slices: patch.slices.map((x, i) => (i === +pad - 1 ? { ...x, [sub]: v } : x)) },
        };
      } else {
        const choice =
          name === 'filter' ? filterKeys : name === 'loop' ? loopKeys : name === 'trigger' ? triggerKeys : undefined;
        instr = { ...instr, sampler: { ...patch, [name]: choice ? choice[n] : v } };
      }
    } else s = { ...s, [key]: v };
    changed.push(
      p.label + ' ' + parameterLabel(p, base) + ' → ' + parameterLabel(p, n) + (bypass ? ' (automation off)' : ''),
    );
  }
  if (Object.keys(boundaries).length) {
    const p = instr.sampler,
      start = boundaries.start ?? p.start,
      end = boundaries.end ?? p.end;
    check(end > start, 'Sample end must be after its start.');
    const v = sampleRange(p, start, end);
    const loopIn = boundaries.loopIn ?? v.loopIn,
      loopOut = boundaries.loopOut ?? v.loopOut;
    check(loopIn >= start && loopOut <= end && loopOut > loopIn, 'Set the loop inside the sample window.');
    instr = { ...instr, sampler: { ...v, loopIn, loopOut } };
  }
  if (instr !== t.instrument) next.instrument = instr;
  if (midi.size) next.midiDevices = deviceValues(c, { ...t, ...next }, midi);
  setTrack(c, t, { ...next, ...changedStrip(c, t, s) });
  return { track: t.id, summary: t.name + ' · ' + changed.join(', ') };
}
export function automate(c: Context, a: Op<'automation'>) {
  const { key: input, mode, ...args } = a;
  const t = findTrack(c, a.track);
  const s = stripFor(t, c.library);
  const p = findParameter(c, t, input);
  const key = p.key;
  const old = s.bypassed?.[key] ?? s.curves[key] ?? [];
  let points = old;
  let written: Point[] = [];
  let affected = old; // summarize only the touched span, even in a very long curve
  let lo = 0;
  let hi = old.length;
  let disabled = !!s.bypassed?.[key];
  const required = ['op', 'track'];
  if (mode === 'replace' || mode === 'merge' || mode === 'draw') {
    only(args, ...required, 'points');
    check(a.points?.length, 'Supply points for ' + mode + '.');
    points = a.points.map((pt) => ({ time: pt.time, value: matches(p, pt.value) })).sort((a, b) => a.time - b.time);
    check(
      points.every((pt, i) => !i || pt.time > points[i - 1].time),
      'Duplicate point times.',
    );
    written = points;
    affected = points;
    hi = points.length;
    if (mode === 'merge') points = mergePoints(old, points);
    if (mode === 'draw')
      points = splicePoints(old, firstPoint(old, points[0].time), firstPoint(old, points.at(-1).time, true), points);
    disabled = false;
  } else {
    check(old.length, 'No automation on ' + key + '.');
    if (mode === 'erase' || mode === 'shift') {
      only(args, ...required, 'time', 'range', ...(mode === 'shift' ? ['seconds', 'amount'] : []));
      check(!a.range || a.time === undefined, 'Choose an exact time or an interval.');
      if (a.range) validRange(a.range);
      const first = a.time !== undefined ? firstPoint(old, a.time) : a.range ? firstPoint(old, a.range.start) : 0;
      const end =
        a.time !== undefined
          ? firstPoint(old, a.time, true)
          : a.range
            ? firstPoint(old, a.range.end, true)
            : old.length;
      check(end > first, 'No points in that interval.');
      lo = first;
      hi = end;
      if (mode === 'erase') {
        check(a.range || a.time !== undefined, 'Supply a point time or range, or use clear.');
        points = splicePoints(old, first, end, []);
      } else {
        check(a.seconds || a.amount, 'Specify a time or value change.');
        const section = old
          .slice(first, end)
          .map((pt) => ({ time: pt.time + (a.seconds ?? 0), value: matches(p, pt.value + (a.amount ?? 0)) }));
        check(
          section[0].time >= 0 &&
            section.every((pt, i) => !i || pt.time > section[i - 1].time) &&
            section.at(-1).time <= maxTime &&
            (!first || section[0].time > old[first - 1].time) &&
            (end === old.length || section.at(-1).time < old[end].time),
          'Shift would cross another point or a timeline boundary.',
        );
        written = section;
        points = splicePoints(old, first, end, section);
        affected = points;
      }
    } else {
      only(args, ...required);
      if (mode === 'clear') points = [];
      else disabled = mode === 'disable';
    }
  }
  // Existing points are immutable and validated on creation or project
  // load. Recheck the destination and any values this operation writes.
  check(
    points.length <= 50000 && validLane(key, written, t),
    'Unsupported automation values or more than 50,000 points.',
  );
  setTrack(c, t, changedStrip(c, t, withLane(s, key, points, disabled)));
  const first = affected[lo],
    last = affected[hi - 1];
  const unit = (x: number) => Number(x.toFixed(4)) + ' s';
  const times = first === last ? unit(first.time) : unit(first.time) + '–' + unit(last.time);
  const details = [mode + ' ' + (hi - lo) + (hi - lo === 1 ? ' point' : ' points'), times];
  if (mode === 'shift') {
    if (a.seconds) details.push('move ' + unit(a.seconds));
    if (a.amount) details.push('change ' + (a.amount > 0 ? '+' : '') + a.amount + ' ' + (p.unit ?? ''));
  }
  if (mode === 'replace' || mode === 'merge' || mode === 'draw' || mode === 'shift') {
    if (hi - lo <= 3) {
      details.push(
        affected
          .slice(lo, hi)
          .map((pt) => parameterLabel(p, pt.value))
          .join(' → '),
      );
    } else {
      let min = first.value,
        max = first.value;
      for (let i = lo + 1; i < hi; i++) {
        min = Math.min(min, affected[i].value);
        max = Math.max(max, affected[i].value);
      }
      details.push(min === max ? parameterLabel(p, min) : parameterLabel(p, min) + ' to ' + parameterLabel(p, max));
    }
    if (mode === 'replace' && old.length) details.push('replaces ' + old.length);
    if (s.bypassed?.[key]) details.push('resumed');
  }
  return {
    track: t.id,
    key,
    count: points.length,
    cueAt: first.time,
    summary: [t.name, p.group, p.label + (trim(key) ? ' trim' : ''), ...details].join(' · '),
  };
}
