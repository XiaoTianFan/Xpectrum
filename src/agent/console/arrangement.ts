import { check, type Job } from '../jobs';
import {
  type Context,
  bind,
  findTrack,
  findClip,
  findSource,
  validRange,
  setTrack,
  changedStrip,
  supplied,
  only,
} from './context';
import {
  newClip,
  newTrack,
  addTrack,
  clipLength,
  splitClip,
  printFor,
  newStrip,
  stripFor,
  MASTER,
  maxTime,
} from '../../lib/console/model';
import { resizeLane } from '../../lib/console/trackLayout';
import { ordered } from '../../lib/console/graph';
import { warp } from '../../lib/console/project';
import { applyClipWarp, applyMidiWarp, durationOf, editForClip, midiWarp, newWarp } from '../../lib/console/timing';
import { adjustVideo, enableVideo } from '../../lib/console/video';
import { splitRegion, pasteRegion } from '../../lib/console/regions';
import { patch } from './instruments';
import type { Op } from './schema';

export async function add(c: Context, a: Op<'add'>, job: Job) {
  const { kind, alias, channels, name } = a;
  check(kind === 'instrument' || (!a.instrument && !a.sample && !a.preset), 'Only instrument tracks accept a patch.');
  const t = newTrack(kind, c.project.tracks.filter((x) => x.kind === kind).length + 1, name);
  if (channels) t.channels = channels;
  if (kind === 'audio' && channels) t.input = channels === 1 ? '0' : 'auto';
  if (t.instrument) t.instrument = await patch(a.instrument ?? (a.sample ? 'sampler' : 'synth'), a, job);
  bind(c, alias, t.id);
  c.project = addTrack(c.project, t);
  return { track: t.id, summary: 'Add ' + kind + ' · ' + t.name };
}
export function channel(c: Context, a: Op<'channel'>) {
  const { track, op, heightScale, gain, pan, invert, insertOrder, sends, output, ...values } = a;
  check(
    supplied({ heightScale, gain, pan, invert, insertOrder, sends, output, ...values }),
    'Supply channel settings.',
  );
  const original = findTrack(c, track);
  const master = original.kind === 'master';
  check(!values.armed || original.kind === 'audio', 'Only audio tracks can be armed.');
  check(
    !master || (!output && !sends && !values.solo && values.channels !== 1),
    'Master must be stereo and has no solo, output routing or sends.',
  );
  check(values.live === undefined || !!printFor(original, c.library), 'Live switching requires a linked print.');
  const t = { ...original, ...values };
  if (values.channels && t.kind === 'audio') t.input = values.channels === 1 ? '0' : 'auto';
  if (output) t.output = findTrack(c, output).id;
  if (sends) t.sends = sends.map((s) => ({ ...s, to: findTrack(c, s.to).id }));
  check(
    new Set(t.sends.map((s) => s.to)).size === t.sends.length &&
      t.sends.every((s) => s.to !== MASTER && s.to !== t.output),
    'Use distinct send targets other than the master or main output.',
  );
  if (supplied({ gain, pan, invert, insertOrder })) {
    const s = stripFor(t, c.library);
    check(!insertOrder || new Set(insertOrder).size === insertOrder.length, 'Include each insert exactly once.');
    const strip = {
      ...s,
      gain: gain ?? s.gain,
      pan: pan ?? s.pan,
      invert: invert ?? s.invert,
      ...(insertOrder && { fx: { ...s.fx, order: insertOrder } }),
    };
    Object.assign(t, changedStrip(c, t, strip));
  }
  setTrack(c, original, t);
  if (heightScale !== undefined) c.project = resizeLane(c.project, t.id, heightScale);
  if (output || sends) ordered(c.project.tracks);
  const description = Object.entries(a)
    .filter(([k]) => !['track', 'op'].includes(k))
    .map(([k, v]) =>
      k === 'sends'
        ? t.sends.length + ' sends'
        : k === 'output'
          ? 'output ' + findTrack(c, t.output).name
          : k + ' ' + String(v),
    )
    .join(', ');
  return { track: t.id, summary: original.name + ' · ' + description };
}

export function clip(c: Context, a: Op<'clip'>) {
  const { op, id, track, source, alias, ...patch } = a;
  const old = id ? findClip(c, id) : undefined;
  const t = findTrack(c, track ?? old?.track);
  check(t.kind === 'audio', 'Clips require an audio track.');
  const src = findSource(c, source ?? old?.source);
  check(
    !old || source === undefined || source === old.source,
    'To replace a source, remove the clip and create a new one.',
  );
  const value = { ...(old ?? newClip(t.id, src.id)), ...patch, track: t.id };
  if (patch.fadeIn !== undefined) value.fadeInPhase = undefined;
  if (patch.fadeOut !== undefined) value.fadeOutPhase = undefined;
  const length = clipLength(value, c.library);
  check(
    length >= 1 / src.buffer.sampleRate - 1e-10 &&
      value.start + length <= maxTime &&
      (value.length === null || value.length <= length + 1 / src.buffer.sampleRate),
    'Clip must be within the source and timeline.',
  );
  check((patch.fadeIn ?? 0) <= length && (patch.fadeOut ?? 0) <= length, 'Fades must fit inside the clip.');
  const { clips } = c.project;
  c.project = { ...c.project, clips: old ? clips.map((x) => (x === old ? value : x)) : [...clips, value] };
  bind(c, alias, value.id);
  return {
    track: t.id,
    clip: value.id,
    length,
    cueAt: value.start,
    summary: t.name + ' · ' + (id ? 'Adjust' : 'Add') + ' clip at ' + value.start + ' s',
  };
}
export function cut(c: Context, a: Op<'cut'>) {
  check(!!a.remove !== (a.splitAt !== undefined), 'Choose remove or splitAt.');
  const x = findClip(c, a.clip);
  if (a.remove) {
    check(!a.alias, 'Removed clips cannot have an alias.');
    c.project = { ...c.project, clips: c.project.clips.filter((v) => v !== x) };
    return { clip: x.id, cueAt: x.start, summary: findTrack(c, x.track).name + ' · Remove clip at ' + x.start + ' s' };
  }
  const p = splitClip(c.project, c.library, x.id, a.splitAt);
  check(p !== c.project, 'Choose a time inside the clip.');
  c.project = p;
  const id = p.clips.at(-1).id;
  bind(c, a.alias, id);
  return {
    clip: id,
    left: x.id,
    cueAt: a.splitAt,
    summary: findTrack(c, x.track).name + ' · Split at ' + a.splitAt + ' s',
  };
}
export function region(c: Context, a: Op<'region'>) {
  const targets = a.tracks.map((k) => findTrack(c, k));
  const tracks = targets.map((t) => t.id);
  const r = { ...validRange(a.range), tracks };
  check(
    new Set(tracks).size === tracks.length && targets.every((t) => t.kind === 'audio' || t.instrument),
    'Choose distinct audio or instrument tracks.',
  );
  const part = splitRegion(c.project, c.library, r, a.action === 'move' ? 'delete' : a.action);
  check(part.copy.clips.length || part.copy.notes.size, 'No clips or recorded notes in range.');
  if (a.action === 'move' || a.action === 'copy') {
    const dest = a.destination && findTrack(c, a.destination);
    check(
      !dest || (tracks.length === 1 && dest.kind === targets[0].kind),
      'Destination must match a single source track type.',
    );
    check(a.at !== undefined, 'Specify the destination time.');
    c.project = pasteRegion(part.project, c.library, part.copy, a.at, dest?.id).project;
  } else {
    check(a.at === undefined && !a.destination, 'Destination only applies to copy and move.');
    c.project = part.project;
  }
  return {
    tracks,
    cueAt: a.at ?? r.start,
    summary:
      a.action +
      ' · ' +
      r.start +
      '–' +
      r.end +
      ' s' +
      (a.at === undefined ? '' : ' → ' + a.at + ' s') +
      ' · ' +
      targets.map((t) => t.name).join(', '),
  };
}
export function stretch(c: Context, a: Op<'stretch'>) {
  const { op, track, clip, reset, ...controls } = a;
  check(!!clip !== !!track, 'Supply a clip or a track.');
  const x = clip ? findClip(c, clip) : undefined;
  const t = findTrack(c, x?.track ?? track);
  const media = !x && !t.instrument && printFor(t, c.library);
  const initial = x
    ? editForClip(x, c.library)
    : t.instrument
      ? midiWarp(t)
      : media && (t.warp ?? newWarp(0, media.buffer.duration));
  check(initial, 'Choose an audio clip, instrument with notes or printed output.');
  if (reset) only(controls);
  else check(supplied(controls), 'Supply stretch settings.');
  const mode = controls.mode ?? (a.pins ? 'interval' : a.curve ? 'curve' : initial.mode);
  const edit = { ...initial, ...controls, mode };
  check(
    warp.safeParse(edit).success,
    'Invalid stretch. Provide ordered normalized endpoints and keep intervals between 12.5% and 800% or curves between 25% and 400%.',
  );
  if (x) {
    const next = applyClipWarp(x, edit, c.library, reset);
    c.project = { ...c.project, clips: c.project.clips.map((v) => (v === x ? next : v)) };
  } else if (t.instrument) setTrack(c, t, applyMidiWarp(t, edit, reset));
  else {
    const { sampleRate: rate, numberOfChannels } = media.buffer;
    check(durationOf(edit, rate) * rate * numberOfChannels <= 160000000, 'Shorten the print before stretching.');
    setTrack(c, t, { warp: reset ? undefined : edit, live: false, edited: t.edited ?? newStrip() });
  }
  return {
    track: t.id,
    clip: x?.id,
    cueAt: x?.start,
    summary: t.name + ' · ' + (reset ? 'Reset stretch' : 'Stretch · ' + edit.percent + '% · ' + mode),
  };
}
export function video(c: Context, a: Op<'video'>) {
  const v = c.project.videos?.find((v) => v.source === a.source);
  check(v, 'Missing video lane.');
  check((a.time !== undefined) === !!a.edge, 'Use edge and time together.');
  check(a.enabled !== undefined || a.edge || a.heightScale !== undefined, 'Supply a video setting.');
  if (a.heightScale !== undefined) c.project = resizeLane(c.project, a.source, a.heightScale);
  if (a.enabled || (a.enabled === false && v.enabled))
    c.project = enableVideo(c.project, a.enabled ? a.source : undefined);
  if (a.edge)
    c.project = {
      ...c.project,
      videos: c.project.videos.map((x) => (x.source === a.source ? adjustVideo(x, a.edge, a.time) : x)),
    };
  return { source: v.source, cueAt: v.start, summary: 'Adjust video · ' + findSource(c, v.source).name };
}
