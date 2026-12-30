import { createFolder, editFolder, getFolder, ungroup } from '../../lib/console/folders';
import { followAudio, followPlacements, setTempo, showTempo } from '../../lib/console/tempoEdit';
import type { ReviewChange } from '../linkState';
import type { Args } from '../catalog';
import { check, AgentError, type Job } from '../jobs';
import {
  type Context,
  bind,
  read,
  findTrack,
  instrument,
  validRange,
  editable,
  guard,
  publish,
  proposal,
  discard,
  liveRevision,
  supplied,
} from './context';
import { MASTER, removeTrack } from '../../lib/console/model';
import { moveLane } from '../../lib/console/trackLayout';
import { session, history } from '../../lib/console/session';
import { yieldToBrowser } from '../../lib/dsp/yield';
import { add, channel, clip, cut, region, stretch, video } from './arrangement';
import { patch, replaceInstrument, configureSample } from './instruments';
import { manual, automate } from './parameters';
import { device, phrase } from './devices';
import { ride } from './ride';
import { notes } from './notes';
import type { Operation } from './schema';

function perform(c: Context, a: Operation, job: Job) {
  switch (a.op) {
    case 'folder': {
      const { action, folder: ref, alias, busAlias, removeBus, summing, name, color, collapsed } = a;
      const key = ref?.startsWith('@') ? c.aliases.get(ref.slice(1)) : ref;
      check(action === 'create' ? !ref : !!key, 'Choose an existing folder when editing or ungrouping.');
      check(action === 'create' || summing === undefined, 'Only creating a folder sets its type.');
      check(action === 'ungroup' || removeBus === undefined, 'Only ungrouping can remove the bus.');
      if (action === 'ungroup') {
        check(
          !supplied({ alias, busAlias, name, color, collapsed, members: a.members }),
          'Specify only folder and removeBus to ungroup.',
        );
        const f = getFolder(c.project, key);
        c.project = ungroup(c.project, key, removeBus);
        return { id: key, summary: 'Ungroup · ' + f.name };
      }
      const members = a.members?.map((ref) => findTrack(c, ref).id);
      let id = key;
      if (action === 'create') {
        const result = createFolder(c.project, !!summing, { name, color, collapsed, members: members ?? [] });
        c.project = result.project;
        id = result.folder.id;
      } else c.project = editFolder(c.project, id, { name, color, collapsed, members });
      const f = getFolder(c.project, id);
      bind(c, alias, id);
      if (busAlias) {
        check(!!f.bus, 'A simple folder has no bus.');
        bind(c, busAlias, f.bus);
      }
      return {
        id,
        track: f.bus,
        summary: (f.bus ? 'Bus folder' : 'Folder') + ' · ' + f.name + ' · ' + f.members.length + ' tracks',
      };
    }
    case 'tempo': {
      check(a.points || a.visible !== undefined || a.flatten, 'Specify tempo points, visibility or flatten.');
      check(!(a.points && a.flatten), 'Choose points or flatten.');
      if (a.points || a.flatten) c.project = setTempo(c.project, c.library, a.points ?? c.project.bpm);
      if (a.visible !== undefined || a.points) c.project = showTempo(c.project, a.visible ?? true);
      return { summary: 'Tempo · ' + (c.project.tempo?.length ?? 1) + ' points' };
    }
    case 'audioTempo': {
      const t = findTrack(c, a.track);
      c.project = followAudio(
        c.project,
        c.library,
        t.id,
        a.mode === 'fixed' ? undefined : { mode: a.mode, bpm: a.sourceBpm ?? t.followTempo?.bpm ?? c.project.bpm },
      );
      return { track: t.id, summary: t.name + ' · Tempo follow · ' + a.mode };
    }
    case 'project': {
      const { op, ...values } = a;
      check(supplied(values), 'Specify tempo, transport or project settings.');
      if (values.range) validRange(values.range);
      if (values.bpm !== undefined) {
        const map = c.project.tempo;
        c.project = setTempo(
          c.project,
          c.library,
          map ? [{ ...map[0], bpm: values.bpm }, ...map.slice(1)] : values.bpm,
        );
      }
      c.project = { ...c.project, ...values };
      return {
        summary:
          'Session · ' +
          Object.entries(values)
            .map(
              ([k, v]) => k + ' ' + (k === 'range' && a.range ? a.range.start + '–' + a.range.end + ' s' : String(v)),
            )
            .join(', '),
      };
    }
    case 'marker': {
      const markers = c.project.markers;
      if (a.remove) {
        const m = markers.find((m) => m.id === a.remove);
        check(m && !a.id && !a.name && a.time === undefined, 'Specify the existing marker to remove.');
        c.project = { ...c.project, markers: markers.filter((x) => x !== m) };
        return { summary: 'Remove marker · ' + m.name };
      }
      if (a.id) {
        const prior = markers.find((m) => m.id === a.id);
        check(prior && (a.name || a.time !== undefined), 'Specify an existing marker and a new name or time.');
        const marker = { ...prior, name: a.name ?? prior.name, time: a.time ?? prior.time };
        c.project = {
          ...c.project,
          markers: markers.map((m) => (m === prior ? marker : m)).sort((a, b) => a.time - b.time),
        };
        return {
          id: marker.id,
          cueAt: marker.time,
          summary: 'Update marker · ' + marker.name + ' · ' + marker.time + ' s',
        };
      }
      check(a.time !== undefined && markers.length < 10000, 'Specify a time. Maximum 10,000 markers.');
      const marker = { id: crypto.randomUUID(), time: a.time, name: a.name ?? 'Marker ' + (markers.length + 1) };
      c.project = { ...c.project, markers: [...markers, marker].sort((a, b) => a.time - b.time) };
      return { id: marker.id, cueAt: marker.time, summary: marker.name + ' · ' + marker.time + ' s' };
    }
    case 'add':
      check(c.project.tracks.length < 512, 'Maximum 512 tracks.');
      return add(c, a, job);
    case 'remove': {
      const t = findTrack(c, a.track);
      check(t.id !== MASTER, 'The master cannot be removed.');
      c.project = removeTrack(c.project, t.id);
      return { track: t.id, summary: 'Remove ' + t.kind + ' · ' + t.name };
    }
    case 'move': {
      const lane = (ref: number | string) => {
        if (typeof ref === 'string') {
          const key = ref.startsWith('@') ? c.aliases.get(ref.slice(1)) : ref;
          return c.project.folders?.find((f) => f.id === key) ?? findTrack(c, ref);
        }
        check(
          c.project.videos?.some((v) => v.source === ref),
          'Missing video lane.',
        );
        return { id: ref, name: 'Picture ' + ref };
      };
      const t = lane(a.track),
        near = lane(a.near);
      check(t.id !== near.id, 'Choose a different neighboring track.');
      c.project = moveLane(c.project, t.id, near.id, a.after);
      return { track: t.id, summary: 'Move ' + t.name + (a.after ? ' after ' : ' before ') + near.name };
    }
    case 'channel':
      return channel(c, a);
    case 'match':
      return import('./match').then(({ match }) => match(c, a, job));
    case 'clip':
      return clip(c, a);
    case 'cut':
      return cut(c, a);
    case 'region':
      return region(c, a);
    case 'stretch':
      return stretch(c, a);
    case 'video':
      return video(c, a);
    case 'instrument': {
      const t = instrument(c, a.track);
      return patch(a.kind, a, job, t.instrument).then((i) => replaceInstrument(c, t, i));
    }
    case 'parameters':
      return manual(c, a);
    case 'automation':
      return automate(c, a);
    case 'ride':
      return ride(c, a);
    case 'phrase':
      return phrase(c, a);
    case 'device':
      return device(c, a);
    case 'notes':
      return notes(c, a);
    case 'sample':
      return configureSample(c, a, job);
  }
}
export async function edit(a: Args<'console_edit'>, job: Job) {
  const c = read(a);
  editable();
  const previous = a.previewId ? proposal(a.previewId) : undefined;
  const changes = previous?.changes.slice() ?? [],
    results = [];
  const n = a.operations.length;
  check(changes.length + n <= 1024, 'Review this proposal before adding more edits.');
  let time = performance.now();
  for (const [i, op] of a.operations.entries()) {
    job.signal.throwIfAborted();
    guard(c.revision);
    const step = (p: number, phase?: string) => job.update((i + p) / n, phase ?? 'Console · ' + op.op);
    step(0);
    try {
      const previous = c.project;
      const item = await perform(c, op, { signal: job.signal, update: step });
      c.project = followPlacements(previous, c.project, c.library);
      const { summary, cueAt, ...info } = item as typeof item & ReviewChange;
      check(c.project.clips.length <= 50000, 'Maximum 50,000 clips.');
      changes.push({ summary, cueAt });
      results.push({ op: op.op, ...info });
    } catch (e) {
      job.signal.throwIfAborted();
      throw new AgentError(
        e instanceof AgentError ? e.code : 'INVALID_ARGUMENT',
        'Operation ' + (i + 1) + ' (' + op.op + ') · ' + (e as Error).message,
        { index: i, op: op.op },
      );
    }
    if (performance.now() - time >= 10) {
      await yieldToBrowser();
      time = performance.now();
    }
  }
  if (previous) proposal(previous.id);
  const label =
    a.label ??
    previous?.label ??
    (changes.length === 1 ? changes[0].summary.slice(0, 120) : 'Agent · ' + changes.length + ' Console edits');
  return { ...publish(c, label, changes, a.mode === 'apply', c.revision, job), results };
}
export function review(a: Args<'console_review'>, job: Job) {
  guard(a.ifConsoleRevision);
  const p = proposal(a.previewId);
  if (a.action === 'apply') return { ...publish(p, p.label, p.changes, true, liveRevision(), job), action: a.action };
  discard();
  return { revision: liveRevision(), action: a.action, applied: false };
}
export function undo(a: Args<'console_history'>) {
  guard(a.ifConsoleRevision);
  editable();
  const s = session();
  const previous = a.action === 'undo';
  const e = (previous ? s.before : s.after).at(-1);
  check(e, 'Nothing to ' + a.action + '.');
  history(previous ? -1 : 1);
  return { revision: liveRevision(), action: a.action, label: e.label };
}
