import {
  MASTER,
  dbToGain,
  editedSource,
  newStrip,
  clipLength,
  type Point,
  type Library,
  type Project,
  type Strip,
  type Track,
  type Insert,
} from './model';

const destinations = (t: Track) => [t.output, ...t.sends.map((s) => s.to)].filter(Boolean);

// Keep feedback impossible even through a muted send or an inactive print.
// Routing menus and the project reader enforce the same graph invariant.
export function canRoute(tracks: Track[], from: string, to: string) {
  if (!to || from === MASTER || from === to) return false;
  const target = tracks.find((t) => t.id === to);
  if (!target || target.kind === 'audio') return false;
  const pending = [to],
    seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop();
    if (id === from) return false;
    if (seen.has(id)) continue;
    seen.add(id);
    const t = tracks.find((t) => t.id === id);
    if (t) pending.push(...destinations(t));
  }
  return true;
}

export function ordered(tracks: Track[]) {
  const tracksById = new Map(tracks.map((t) => [t.id, t])),
    pending = new Set<string>(),
    ready = new Set<string>(),
    order: Track[] = [];
  function visit(t: Track) {
    if (ready.has(t.id)) return;
    if (pending.has(t.id)) throw new Error('Routing feedback is not allowed.');
    pending.add(t.id);
    for (const id of destinations(t)) {
      const target = tracksById.get(id);
      if (!target || target.kind === 'audio') throw new Error('Missing bus or invalid output.');
      visit(target);
    }
    pending.delete(t.id);
    ready.add(t.id);
    order.push(t);
  }
  for (let i = tracks.length - 1; i >= 0; i--) visit(tracks[i]);
  return order.reverse();
}

export type Voice = {
  source: number;
  first: number;
  last: number;
  delta: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
};
export type Route = { target: string; level: number; pre: boolean };
export type Channel = {
  id: string;
  strip: Strip;
  voices: Voice[];
  routes: Route[];
  muted: boolean;
};
export type Plan = {
  rate: number;
  frames: number;
  channels: Channel[];
  bpm: number;
  beats: number;
  click: boolean;
  loop: boolean;
  start: number;
  end: number;
};

// Round both signs the same way. Math.round(-0.5) skips the first
// sample of a clip placed at +0.5 frames. The small tolerance absorbs
// the subtraction error in a split even on a 24-hour 96 kHz timeline.
export const samples = (time: number, rate: number) => {
  const frames = Math.round(Math.abs(time) * rate + 1e-5);
  return time < 0 && frames ? -frames : frames;
};
function tailOf(fx: Insert) {
  if (!fx.enabled) return 0;
  const taps = fx.feedback ? Math.ceil(Math.log(1e-4) / Math.log(fx.feedback / 100)) : 1;
  return (fx.echo ? Math.min(30, (taps * fx.delayMs) / 1000) : 0) + (fx.room ? fx.decay * 1.4 : 0);
}
export function neededMedia(plan: Plan | Revision) {
  const ids = new Set<number>();
  for (const ch of plan.channels) if (ch.voices) for (const v of ch.voices) ids.add(v.source);
  return ids;
}

function compileWindows(project: Project, lib: Library, rate: number) {
  const voices = new Map<string, Voice[]>();
  const ends = new Map<string, number>();
  let dry = 0;
  for (const clip of project.clips) {
    const source = lib.get(clip.source);
    if (!source || source.print) continue;
    const first = samples(clip.start, rate);
    const delta = samples(clip.offset - clip.start, rate);
    // Use one absolute rounding origin for both halves of a split.
    const length = clipLength(clip, lib);
    if (length <= 0) continue;
    const available = samples(source.buffer.duration, rate) - delta;
    const last = clip.length === null ? available : Math.min(samples(clip.start + length, rate), available);
    if (last <= first) continue;
    dry = Math.max(dry, last);
    if (clip.muted) continue;
    const group = voices.get(clip.track) ?? [];
    group.push({
      source: clip.source,
      first,
      last,
      delta,
      gain: dbToGain(clip.gain),
      fadeIn: Math.min(last - first, samples(clip.fadeIn, rate)),
      fadeOut: Math.min(last - first, samples(clip.fadeOut, rate)),
    });
    voices.set(clip.track, group);
    ends.set(clip.track, Math.max(last, ends.get(clip.track) ?? 0));
  }
  return { clips: project.clips, voices, dry, ends };
}

// Keep one window set per sample rate for the active immutable arrangement.
// Fader gestures and routing changes need neither PCM nor fresh clip lists.
type SessionPlan = { project: Project; windows: ReturnType<typeof compileWindows>; plan: Plan };
const recent = new WeakMap<Library, Map<number, SessionPlan>>();
export function sessionPlan(project: Project, lib: Library, rate: number) {
  let cache = recent.get(lib);
  if (!cache) {
    cache = new Map();
    recent.set(lib, cache);
  }
  const prior = cache.get(rate);
  if (prior?.project === project) return prior.plan;
  const windows = prior?.windows.clips === project.clips ? prior.windows : compileWindows(project, lib, rate);
  const plan = buildPlan(project, lib, rate, undefined, windows);
  cache.set(rate, { project, windows, plan });
  return plan;
}

// Channel revisions cross the MessagePort on every gesture. An unchanged
// timeline, insert rack or automation lane must never get cloned along
// with a fader value. Omission means "keep", an empty array means "clear".
type StripDelta = Partial<Omit<Strip, 'curves'>> & { curves?: Partial<Strip['curves']> };
type ChannelDelta = Pick<Channel, 'id'> &
  Partial<Pick<Channel, 'voices' | 'routes' | 'muted'>> & { strip?: StripDelta };
export type Revision = Omit<Plan, 'channels'> & { channels: ChannelDelta[]; order?: string[] };
const noClips: Voice[] = [];
function sameRoutes(before: Route[], next: Route[]) {
  return (
    before.length === next.length &&
    next.every((r, i) => {
      const a = before[i];
      return r.level === a.level && r.target === a.target && r.pre === a.pre;
    })
  );
}
function sameOrder(a: Channel[], b: Channel[]) {
  return a.length === b.length && a.every((c, i) => c.id === b[i].id);
}
function sameVoices(a: Voice[], b: Voice[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i],
      y = b[i];
    if (
      x.source !== y.source ||
      x.first !== y.first ||
      x.last !== y.last ||
      x.delta !== y.delta ||
      x.fadeIn !== y.fadeIn ||
      x.fadeOut !== y.fadeOut ||
      x.gain !== y.gain
    )
      return false;
  }
  return true;
}
export function planChanges(next: Plan, previous: Plan): Revision {
  const reorder = !sameOrder(next.channels, previous.channels);
  const before = reorder ? new Map(previous.channels.map((c) => [c.id, c])) : undefined;
  const channels: ChannelDelta[] = [];
  for (let i = 0; i < next.channels.length; i++) {
    const c = next.channels[i],
      old = reorder ? before.get(c.id) : previous.channels[i];
    if (!old) {
      channels.push(c);
      continue;
    }
    const voices = !sameVoices(c.voices, old.voices);
    const routes = !sameRoutes(old.routes, c.routes);
    if (!voices && !routes && c.muted === old.muted && c.strip === old.strip) continue;
    const delta: ChannelDelta = { id: c.id };
    if (voices) delta.voices = c.voices;
    if (routes) delta.routes = c.routes;
    if (c.muted !== old.muted) delta.muted = c.muted;
    if (c.strip !== old.strip) {
      const a = old.strip,
        b = c.strip;
      const strip: StripDelta = {};
      if (a.gain !== b.gain) strip.gain = b.gain;
      if (a.pan !== b.pan) strip.pan = b.pan;
      if (a.invert !== b.invert) strip.invert = b.invert;
      if (a.fx !== b.fx) strip.fx = b.fx;
      if (a.curves !== b.curves) {
        strip.curves = {};
        if (a.curves.gain !== b.curves.gain) strip.curves.gain = b.curves.gain;
        if (a.curves.pan !== b.curves.pan) strip.curves.pan = b.curves.pan;
      }
      delta.strip = strip;
    }
    channels.push(delta);
  }
  const delta: Revision = { ...next, channels };
  if (reorder) delta.order = next.channels.map((c) => c.id);
  return delta;
}
export function mergeChanges(previous: Plan, { order, channels: edits, ...timing }: Revision): Plan {
  const before = order ? new Map(previous.channels.map((c) => [c.id, c])) : undefined;
  const channels = order ? order.map((id) => before.get(id)) : previous.channels.slice();
  let index = 0;
  for (const edit of edits) {
    while (index < channels.length && (order?.[index] ?? channels[index].id) !== edit.id) index++;
    const old = channels[index];
    if (!old) channels[index] = edit as Channel;
    else {
      const strip = edit.strip
        ? {
            ...old.strip,
            ...edit.strip,
            curves: edit.strip.curves ? { ...old.strip.curves, ...edit.strip.curves } : old.strip.curves,
          }
        : old.strip;
      channels[index] = { ...old, ...edit, strip };
    }
    index++;
  }
  return { ...timing, channels };
}

// A soloed return needs its upstream feeds, but their parallel dry paths
// must remain silent. A soloed source retains its downstream FX returns.
export function buildPlan(
  project: Project,
  lib: Library,
  rate: number,
  liveTarget?: string,
  arrangement = compileWindows(project, lib, rate),
): Plan {
  const sorted = ordered(project.tracks);
  const upstream = new Set(sorted.filter((t) => t.solo).map((t) => t.id));
  const downstream = new Set(upstream);
  const solo = upstream.size > 0;
  const replace = new Map(sorted.map((t) => [t.id, t.id === liveTarget ? undefined : editedSource(t, lib)]));
  for (const t of sorted) if (downstream.has(t.id)) for (const dest of destinations(t)) downstream.add(dest);
  for (let i = sorted.length - 1; i >= 0; i--) {
    const t = sorted[i];
    if (destinations(t).some((id) => upstream.has(id) && !replace.get(id))) upstream.add(t.id);
  }
  const ends = new Map<string, number>();
  const { voices, dry } = arrangement;
  const channels: Channel[] = [];
  for (const t of sorted) {
    const print = replace.get(t.id);
    const strip = print ? (t.edited ?? newStrip()) : t.mix;
    const incoming: Voice[] = print
      ? [
          {
            source: print.id,
            first: 0,
            last: samples(print.buffer.duration, rate),
            delta: 0,
            gain: 1,
            fadeIn: 0,
            fadeOut: 0,
          },
        ]
      : (voices.get(t.id) ?? noClips);
    let end = print ? incoming[0].last : Math.max(ends.get(t.id) ?? 0, arrangement.ends.get(t.id) ?? 0);
    if (end && project.tail === 'auto') end += samples(tailOf(strip.fx), rate);
    ends.set(t.id, end);
    const routes: Route[] = [];
    const connect = (target: string, pre: boolean, level: number) => {
      if (!target || replace.get(target)) return;
      ends.set(target, Math.max(ends.get(target) ?? 0, end));
      if (!solo || downstream.has(t.id) || upstream.has(target)) routes.push({ target, pre, level });
    };
    connect(t.output, false, 1);
    for (const send of t.sends) connect(send.to, send.pre, dbToGain(send.gain));
    channels.push({
      id: t.id,
      strip,
      voices: incoming,
      routes,
      muted: t.mute || (solo && !upstream.has(t.id) && !downstream.has(t.id)),
    });
  }
  let frames = Math.max(dry, ends.get(MASTER) ?? 0);
  if (replace.get(MASTER) && !liveTarget) frames = ends.get(MASTER) ?? 0;
  else if (frames && project.tail !== 'auto') frames += samples(project.tail, rate);
  if (liveTarget) frames = Math.max(frames, ends.get(liveTarget) ?? 0);
  const start = samples(project.range?.start ?? 0, rate),
    end = Math.min(frames, samples(project.range?.end ?? frames / rate, rate));
  return {
    rate,
    frames,
    channels,
    bpm: project.bpm,
    beats: project.beats,
    click: project.click,
    loop: project.loop && end > start,
    start,
    end,
  };
}

// A return print does not need any dry or parallel path that cannot
// reach it. Work backwards through the already topologically sorted graph.
export function isolate(plan: Plan, id: string) {
  const relevant = new Set([id]);
  const channels: Channel[] = [];
  for (let i = plan.channels.length - 1; i >= 0; i--) {
    const ch = plan.channels[i];
    const routes = ch.routes.filter((r) => relevant.has(r.target));
    if (routes.length || relevant.has(ch.id)) {
      relevant.add(ch.id);
      channels.push({ ...ch, routes });
    }
  }
  return { ...plan, channels: channels.reverse() };
}

// Only values affecting the requested output count toward staleness.
// Changes to the cursor, loop, metronome, names or unrelated channels do not
// invalidate a print. Never include sample data in a revision token.
export function revisionOf(plan: Plan, lib: Library, id: string) {
  const relevant = new Set([id]);
  const keys: unknown[] = [plan.frames, plan.rate];
  for (let i = plan.channels.length - 1; i >= 0; i--) {
    const ch = plan.channels[i];
    const routes = ch.routes.filter((r) => relevant.has(r.target));
    if (!routes.length && !relevant.has(ch.id)) continue;
    relevant.add(ch.id);
    keys.push([
      ch.id,
      ch.strip,
      ch.muted,
      routes,
      ch.voices.map(({ source, ...window }) => [window, lib.get(source)?.version]),
    ]);
  }
  const text = JSON.stringify(keys);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

export function curveFrames(points: Point[], rate: number) {
  return points.map((p) => ({ time: samples(p.time, rate), value: p.value }));
}
