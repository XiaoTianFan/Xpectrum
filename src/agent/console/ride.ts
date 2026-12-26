import { AutomationTake, type Punch } from '../../lib/console/automationTake';
import { automationParameters, parameterLabel } from '../../lib/console/automation';
import { stripFor, maxTime } from '../../lib/console/model';
import { check } from '../jobs';
import { findTrack, validRange, type Context } from './context';
import { resolveKey, matches } from './parameters';
import type { Op } from './schema';

// Run the recorder on a project-time clock. Each lane is independent;
// decisions about trim, return, smoothing and thinning stay in the same
// engine as live automation. An uncommitted batch never arms the desk.
export function ride(c: Context, a: Op<'ride'>) {
  const t = findTrack(c, a.track);
  const s = stripFor(t, c.library);
  const { start, end } = validRange(a.range);
  const at = (time: number): Punch => ({ time, lap: 0, start: 0, end: maxTime });
  const { mode, lanes } = a;
  check(
    mode !== 'write' || a.allowWrite,
    'Write overwrites every enabled lane on this track. Set allowWrite to confirm.',
  );
  check(mode === 'write' || a.allowWrite === undefined, 'Only Write uses allowWrite.');
  check(lanes.length || mode === 'write', 'Specify at least one lane for this ride.');
  check(lanes.reduce((n, lane) => n + lane.points.length, 0) <= 50000, 'Limit a ride to 50,000 input points.');
  const parameters = new Map(automationParameters(t, s, c.project.tracks).map((p) => [p.key, p]));
  const take = new AutomationTake(c.project, c.library);
  if (mode === 'write') take.write(t.id, at(start));
  const detail: string[] = [];
  let cueAt = mode === 'write' ? start : end;
  for (const lane of lanes) {
    const key = resolveKey(c, lane.key);
    const p = parameters.get(key);
    check(p, 'Unknown or duplicate control ' + key + '. Use console_parameters.');
    parameters.delete(key);
    check(!s.bypassed?.[key], 'Enable automation on ' + key + ' first.');
    check(lane.releaseAt === undefined || mode === 'touch', 'releaseAt only applies to Touch.');
    const release = lane.releaseAt ?? end;
    const first = lane.points[0];
    check(
      first.time >= start && first.time < release && release <= end,
      'Start inside the punch and leave time before releasing ' + key + '.',
    );
    cueAt = Math.min(cueAt, first.time);
    const token = mode === 'touch' ? Symbol() : undefined;
    let last = -1;
    let lo = Infinity,
      hi = -Infinity;
    for (const pt of lane.points) {
      check(pt.time > last + 1e-7 && pt.time <= release, 'Use increasing project times up to release on ' + key + '.');
      const n = matches(p, pt.value);
      lo = Math.min(lo, n);
      hi = Math.max(hi, n);
      // Write starts all enabled lanes at the in point. Until this
      // control first moves it must hold its punch-in value.
      take.input(t.id, mode, at(pt.time), { [key]: n }, token, last < 0 && mode === 'write' ? 'hold' : lane.shape);
      last = pt.time;
    }
    if (token) take.release(at(release), token);
    detail.push(p.label + ' ' + parameterLabel(p, lo) + (lo === hi ? '' : ' to ' + parameterLabel(p, hi)));
  }
  take.punchOut(at(end));
  check(!take.limited, 'Ride exceeds the 50,000 point lane limit. Shorten or simplify it before retrying.');
  const project = take.view;
  const next = stripFor(
    project.tracks.find((v) => v.id === t.id),
    c.library,
  );
  const keys = Object.keys(next.curves).filter((key) => s.curves[key] !== next.curves[key]);
  check(keys.length, 'This ride would leave all lanes unchanged.');
  c.project = project;
  const label = mode === 'write' ? 'Write all enabled lanes' : mode === 'latch' ? 'Latch' : 'Touch';
  return {
    track: t.id,
    mode,
    keys,
    cueAt,
    range: a.range,
    summary: [t.name, label, start + '–' + end + ' s', ...detail].join(' · '),
  };
}
