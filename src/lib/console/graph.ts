import { pulse, type TempoPoint } from './tempo';
import {
  MASTER,
  dbToGain,
  editedSource,
  newStrip,
  clipLength,
  clipSourceDuration,
  type ClipWarp,
  type Point,
  type Library,
  type Project,
  type Strip,
  type Track,
} from './model';
import { applyCurvePatch, curvePatch, holdsCurve, type CurvePatch } from './pointOps';
import { insertTail } from './rack';
import { AudioEditBuffers, changedSpan, spliceItems } from './arrayEdit';
export { AudioEditBuffers };
import { sameMidi, midiMotion, omitLanes } from './midiLanes';
import { patternEnd, performedInstrument } from './midiDevices';
import { samplerDurationChanged } from './samplerDuration';
import { instrumentEnd, type MidiNote, type InstrumentState } from './instrument';

const destinations = (t: Track) => [t.output, ...t.sends.map((s) => s.to)].filter(Boolean);

// Keep feedback impossible even through a muted send or an inactive print.
// Routing menus and the project reader enforce the same graph invariant.
export function canRoute(tracks: Track[], from: string, to: string) {
  if (!to || from === MASTER || from === to) return false;
  const target = tracks.find((t) => t.id === to);
  if (!target || target.kind === 'audio' || target.kind === 'instrument') return false;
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
      if (!target || target.kind === 'audio' || target.kind === 'instrument')
        throw new Error('Missing bus or invalid output.');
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
  warped?: { document: number; edit: ClipWarp };
  first: number;
  last: number;
  delta: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  fadeInElapsed: number;
  fadeOutElapsed: number;
};
export type Route = { target: string; level: number; pre: boolean };
export type Channel = {
  id: string;
  instrument?: InstrumentState;
  mono?: boolean;
  solo?: boolean;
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
  tempo?: TempoPoint[];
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
// Warped sources are virtual. They share their render across split clips
// and survive moves, trim, history and transport revisions. Their private
// bank handles never appear in a saved document or a print revision.
let nextVirtual = -1;
const handles = new WeakMap<ClipWarp, Map<number, number>>();
function sourceOf(document: number, edit?: ClipWarp) {
  if (!edit) return { source: document };
  const map = handles.get(edit) ?? new Map<number, number>();
  const source = map.get(document) ?? nextVirtual--;
  map.set(document, source);
  handles.set(edit, map);
  return { source, warped: { document, edit } };
}
export function neededMedia(plan: Plan | Revision) {
  const ids = new Set<number>();
  for (const ch of plan.channels) if (ch.voices) for (const v of ch.voices) ids.add(v.source);
  return ids;
}

export function compileWindows(project: Project, lib: Library, rate: number) {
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
    const available = samples(clipSourceDuration(clip, lib), rate) - delta;
    const last = clip.length === null ? available : Math.min(samples(clip.start + length, rate), available);
    if (last <= first) continue;
    dry = Math.max(dry, last);
    if (clip.muted) continue;
    const group = voices.get(clip.track) ?? [];
    group.push({
      ...sourceOf(clip.source, clip.warp),
      first,
      last,
      delta,
      gain: dbToGain(clip.gain),
      fadeIn: clip.fadeInPhase
        ? samples(clip.fadeInPhase.duration, rate)
        : Math.min(last - first, samples(clip.fadeIn, rate)),
      fadeOut: clip.fadeOutPhase
        ? samples(clip.fadeOutPhase.duration, rate)
        : Math.min(last - first, samples(clip.fadeOut, rate)),
      fadeInElapsed: clip.fadeInPhase ? Math.max(0, first - samples(clip.start - clip.fadeInPhase.elapsed, rate)) : 0,
      fadeOutElapsed: clip.fadeOutPhase
        ? Math.max(0, Math.min(available, samples(clip.start + length + clip.fadeOutPhase.elapsed, rate)) - last)
        : 0,
    });
    voices.set(clip.track, group);
    ends.set(clip.track, Math.max(last, ends.get(clip.track) ?? 0));
  }
  return { clips: project.clips, voices, dry, ends };
}

// Keep one window set per sample rate for the active immutable arrangement.
// Fader gestures and routing changes need neither PCM nor fresh clip lists.
type SessionPlan = { project: Project; windows: ReturnType<typeof compileWindows>; audio: Plan; plan: Plan };
const recent = new WeakMap<Library, Map<number, SessionPlan>>();
// A strip edit normally has no effect on voice windows, routing, solo
// reachability or duration. Reuse the existing channel graph in that case.
// Re-evaluate tails and solo topology whenever their inputs could change.
// An inactive 50,000 point curve must never travel to the audio thread.
// Preserve strip identity across renders when only the arrangement changes.
const activeStrips = new WeakMap<Strip, Strip>();
function renderStrip(strip: Strip) {
  let result = activeStrips.get(strip);
  if (!result) {
    // MIDI decisions are already baked into the scheduled events.
    // Don't send the source control curves to the audio processor.
    const hasMidi = Object.keys(midiMotion(strip.curves)).length > 0;
    if (!hasMidi && !strip.bypassed) result = strip;
    else {
      const { bypassed, ...active } = hasMidi ? omitLanes(strip, 'midi.') : strip;
      result = active;
    }
    activeStrips.set(strip, result);
  }
  return result;
}

function stripPlan(prior: SessionPlan, project: Project, lib: Library) {
  const a = prior.project;
  if (
    a.clips !== project.clips ||
    a.range !== project.range ||
    a.loop !== project.loop ||
    a.click !== project.click ||
    a.bpm !== project.bpm ||
    a.tempo !== project.tempo ||
    a.beats !== project.beats ||
    a.tail !== project.tail ||
    a.tracks.length !== project.tracks.length
  )
    return;
  if (a.tracks === project.tracks) return prior.audio;
  let channels: Channel[] | undefined;
  for (let i = 0; i < project.tracks.length; i++) {
    const src = a.tracks[i],
      dst = project.tracks[i];
    if (src === dst) continue;
    if (
      src.id !== dst.id ||
      src.kind !== dst.kind ||
      src.channels !== dst.channels ||
      src.instrument !== dst.instrument ||
      src.midiDevices !== dst.midiDevices ||
      src.live !== dst.live ||
      src.warp !== dst.warp ||
      src.mute !== dst.mute ||
      src.solo !== dst.solo ||
      src.output !== dst.output ||
      src.sends !== dst.sends
    )
      return;
    const print = editedSource(dst, lib);
    const from = print ? src.edited : src.mix;
    const to = print ? dst.edited : dst.mix;
    if (from === to) continue;
    if (
      !from ||
      !to ||
      !!from.curves.solo?.length !== !!to.curves.solo?.length ||
      (dst.mute && !!from.curves.mute?.length !== !!to.curves.mute?.length) ||
      (dst.instrument &&
        (!sameMidi(midiMotion(from.curves), midiMotion(to.curves)) ||
          from.curves['synth.release'] !== to.curves['synth.release'] ||
          (dst.instrument.sampler && samplerDurationChanged(dst.instrument.sampler, from.curves, to.curves)))) ||
      (project.tail === 'auto' && insertTail(from) !== insertTail(to))
    )
      return;
    channels ??= prior.audio.channels.slice();
    const k = channels[i].id === dst.id ? i : channels.findIndex((c) => c.id === dst.id);
    if (k < 0) return;
    channels[k] = { ...channels[k], strip: renderStrip(to) };
  }
  return channels ? { ...prior.audio, channels } : prior.audio;
}

// A review can reuse the live clip windows and unchanged strips, but must
// never displace the plan used by the next transport or fader update.
export function sessionPlan(project: Project, lib: Library, rate: number, mode: 'live' | 'preview' = 'live') {
  let cache = recent.get(lib);
  if (!cache) {
    cache = new Map();
    recent.set(lib, cache);
  }
  const prior = cache.get(rate);
  if (prior?.project === project) return prior.plan;
  const windows = prior?.windows.clips === project.clips ? prior.windows : compileWindows(project, lib, rate);
  const audio = (prior && stripPlan(prior, project, lib)) ?? buildPlan(project, lib, rate, undefined, windows);
  // Allow silent picture tails in the transport. Audio-only renders from
  // buildPlan retain the mix duration even while a video is enabled.
  const picture = project.videos?.find((v) => v.enabled && lib.get(v.source)?.video);
  const frames = Math.max(audio.frames, picture ? samples(picture.start + picture.length, rate) : 0);
  let plan = audio;
  if (prior?.audio === audio && prior.plan.frames === frames) plan = prior.plan;
  else if (frames > audio.frames) {
    const end = project.range ? Math.min(frames, samples(project.range.end, rate)) : frames;
    plan = { ...audio, frames, end, loop: project.loop && end > audio.start };
  }
  if (mode === 'live') cache.set(rate, { project, windows, audio, plan });
  return plan;
}

// Channel revisions cross the MessagePort on every gesture. An unchanged
// timeline, insert rack or automation lane must never get cloned along
// with a fader value. Omission means "keep", an empty array means "clear".
type StripDelta = Partial<Omit<Strip, 'curves'>> & { curves?: Partial<Strip['curves']> };
type ChannelDelta = Pick<Channel, 'id'> &
  Partial<Pick<Channel, 'voices' | 'routes' | 'muted' | 'mono' | 'solo'>> & {
    strip?: StripDelta;
    patches?: Record<string, CurvePatch>;
    instrument?: Partial<InstrumentState>;
    notesPatch?: { start: number; tail: number; notes: MidiNote[] };
  };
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
      x.fadeInElapsed !== y.fadeInElapsed ||
      x.fadeOutElapsed !== y.fadeOutElapsed ||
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
    if (c === old) continue;
    const voices = !sameVoices(c.voices, old.voices);
    const routes = !sameRoutes(old.routes, c.routes);
    if (
      !voices &&
      !routes &&
      c.muted === old.muted &&
      c.strip === old.strip &&
      c.mono === old.mono &&
      c.solo === old.solo &&
      c.instrument === old.instrument
    )
      continue;
    const delta: ChannelDelta = { id: c.id };
    if (voices) delta.voices = c.voices;
    if (routes) delta.routes = c.routes;
    if (c.muted !== old.muted) delta.muted = c.muted;
    if (c.mono !== old.mono) delta.mono = c.mono;
    if (c.solo !== old.solo) delta.solo = c.solo;
    if (c.instrument !== old.instrument) {
      if (c.instrument && old.instrument) {
        delta.instrument = {};
        if (c.instrument.patch !== old.instrument.patch) delta.instrument.patch = c.instrument.patch;
        if (c.instrument.sampler !== old.instrument.sampler) delta.instrument.sampler = c.instrument.sampler;
        if (c.instrument.sample !== old.instrument.sample) delta.instrument.sample = c.instrument.sample;
        const notes = c.instrument.notes,
          source = old.instrument.notes;
        if (notes !== source) {
          if (notes.length < 64) delta.instrument.notes = notes;
          else {
            const { start, tail } = changedSpan(source, notes);
            if (!start && !tail) delta.instrument.notes = notes;
            else delta.notesPatch = { start, tail, notes: notes.slice(start, notes.length - tail) };
          }
        }
      } else delta.instrument = c.instrument;
    }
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
        for (const k in b.curves) {
          const prev = a.curves[k],
            next = b.curves[k];
          if (prev === next) continue;
          if (
            next.length &&
            (holdsCurve(next) || (prev && (holdsCurve(prev) || Math.max(prev.length, next.length) >= 64)))
          )
            (delta.patches ??= {})[k] = curvePatch(prev ?? [], next);
          else strip.curves[k] = next;
        }
        for (const k in a.curves) if (!(k in b.curves)) strip.curves[k] = undefined;
      }
      delta.strip = strip;
    }
    channels.push(delta);
  }
  const delta: Revision = { ...next, channels };
  if (reorder) delta.order = next.channels.map((c) => c.id);
  return delta;
}
// Packed automation pairs belong solely to this message. Move those
// buffers to the processor. Session and history data remain usable here.
export function transferChanges(delta: Revision, buffers: Transferable[] = []) {
  for (const { patches } of delta.channels)
    if (patches)
      for (const key in patches) {
        const { values } = patches[key];
        if (values instanceof Float64Array) buffers.push(values.buffer);
      }
  return buffers;
}
export function mergeChanges(
  previous: Plan,
  { order, channels: edits, ...timing }: Revision,
  buffers?: AudioEditBuffers,
): Plan {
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
      if (edit.strip?.curves) for (const k in edit.strip.curves) if (!edit.strip.curves[k]) delete strip.curves[k];
      const instrument =
        'instrument' in edit
          ? edit.instrument
            ? ({ ...old.instrument, ...edit.instrument } as InstrumentState)
            : undefined
          : old.instrument;
      const { patches, notesPatch, ...fields } = edit;
      if (notesPatch) {
        const { start, tail, notes } = notesPatch,
          src = old.instrument.notes;
        instrument.notes = buffers
          ? buffers.apply(src, start, tail, notes)
          : spliceItems(src, start, src.length - tail, notes);
      }
      if (patches)
        for (const key in patches)
          strip.curves[key] = applyCurvePatch(old.strip.curves[key] ?? [], patches[key], buffers);
      channels[index] = { ...old, ...fields, strip, instrument };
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
  const replace = new Map(sorted.map((t) => [t.id, t.id === liveTarget ? undefined : editedSource(t, lib)]));
  const dynamic = sorted.some((t) => (replace.get(t.id) ? t.edited : t.mix)?.curves.solo?.length);
  const solo = !dynamic && upstream.size > 0;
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
    const strip = renderStrip(print ? (t.edited ?? newStrip()) : t.mix);
    const instrument = print ? undefined : performedInstrument(t, project);
    const warp = t.kind === 'instrument' ? undefined : t.warp;
    const incoming: Voice[] = print
      ? [
          {
            ...sourceOf(print.id, warp),
            first: 0,
            last: samples(clipSourceDuration({ source: print.id, warp }, lib), rate),
            delta: 0,
            gain: 1,
            fadeIn: 0,
            fadeOut: 0,
            fadeInElapsed: 0,
            fadeOutElapsed: 0,
          },
        ]
      : (voices.get(t.id) ?? noClips);
    let end = print ? incoming[0].last : Math.max(ends.get(t.id) ?? 0, arrangement.ends.get(t.id) ?? 0);
    if (instrument)
      end = Math.max(
        end,
        samples(
          Math.max(
            patternEnd(t.midiDevices, pulse(project), midiMotion(t.mix.curves)),
            instrumentEnd(instrument, strip.curves),
          ),
          rate,
        ),
      );
    if (end && project.tail === 'auto') end += samples(insertTail(strip), rate);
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
      instrument,
      mono: t.channels === 1,
      solo: dynamic ? t.solo : undefined,
      strip,
      voices: incoming,
      routes,
      muted: (!strip.curves.mute?.length && t.mute) || (solo && !upstream.has(t.id) && !downstream.has(t.id)),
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
    tempo: project.tempo,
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
  // An automated solo on a parallel branch can silence this return.
  if (plan.channels.some((c) => c.solo !== undefined)) return plan;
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
    if (!routes.length && !relevant.has(ch.id) && ch.solo === undefined) continue;
    relevant.add(ch.id);
    keys.push([
      ch.id,
      ch.strip,
      ch.muted,
      ch.solo,
      ch.mono,
      ch.instrument?.sample ? { ...ch.instrument, sample: ch.instrument.sample.id } : ch.instrument,
      routes,
      ch.voices.map(({ source, warped, ...window }) => [
        window,
        lib.get(warped?.document ?? source)?.version,
        warped?.edit,
      ]),
    ]);
  }
  const text = JSON.stringify(keys);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

// Read the two neighbouring knots directly in the device sample clock.
// No O(lane length) frame arrays on the audio thread when a curve changes.
// A point rounded onto the same sample as another wins in time order.
export function afterFrame(points: Point[], frame: number, rate: number) {
  let lo = 0,
    hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples(points[mid].time, rate) <= frame) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
