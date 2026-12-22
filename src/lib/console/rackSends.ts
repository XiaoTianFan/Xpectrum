import { canRoute } from './graph';
import {
  addTrack,
  changeTrack,
  newTrack,
  valueAt,
  type Point,
  type Project,
  type Send,
  type Strip,
  type Track,
} from './model';

const candidate = (t: Track, d: Track) =>
  (d.kind === 'bus' || d.kind === 'aux') && d.id !== t.output && !t.sends.some((s) => s.to === d.id);
export function sendTargets(tracks: Track[], from: string) {
  const t = tracks.find((d) => d.id === from);
  return !t || t.kind === 'master' ? [] : tracks.filter((d) => candidate(t, d) && canRoute(tracks, from, d.id));
}

// Add the route and its new destination in a single undoable edit. Match
// the same channel and send counts supported by the session document.
export const canAddSend = (t: Track) => t.kind !== 'master' && t.sends.length < 128;
export const canAddAux = (tracks: Track[]) => tracks.length < 512;
export function appendSend(p: Project, from: string, to?: string): Project {
  const t = p.tracks.find((d) => d.id === from);
  if (!t || !canAddSend(t)) return p;
  if (to) {
    const d = p.tracks.find((track) => track.id === to);
    if (!d || !candidate(t, d) || !canRoute(p.tracks, from, to)) return p;
  } else {
    if (!canAddAux(p.tracks)) return p;
    let n = p.tracks.filter((track) => track.kind === 'aux').length + 1;
    const aux = newTrack('aux', n);
    while (p.tracks.some((track) => track.name === aux.name)) aux.name = 'Aux ' + ++n;
    p = addTrack(p, aux);
    to = aux.id;
  }
  return changeTrack(p, from, { sends: [...t.sends, { to, pre: false, gain: -12 }] });
}

function preValue(points: Point[], seconds: number) {
  let lo = 0,
    hi = points.length;
  while (lo + 1 < hi) {
    const i = (lo + hi) >>> 1;
    if (points[i].time <= seconds) lo = i;
    else hi = i;
  }
  return points[lo].value >= 0.5;
}
export function sendAt(send: Send, strip: Strip, time: number) {
  const key = 'send.' + send.to;
  const gainKey = key + '.gain',
    preKey = key + '.pre';
  const gain = strip.curves[gainKey],
    pre = strip.curves[preKey];
  return {
    gain: gain?.length ? valueAt(gain, time, send.gain) : send.gain,
    pre: pre?.length ? preValue(pre, time) : send.pre,
    levelLane: gain?.length ? gainKey : undefined,
    stageLane: pre?.length ? preKey : undefined,
  };
}
