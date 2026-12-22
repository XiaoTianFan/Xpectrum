import type { VideoSource } from '../importAudio';
import { buildPlan, samples, type Plan } from './graph';
import { instrumentEnd, sliceMidiNote } from './instrument';
import { clipLength, maxTime, type Library, type Project, type Region, type Strip } from './model';
import { insertTail } from './rack';
import type { VideoLane } from './video';

export type MixSettings = {
  channel: string;
  rate: number;
  scope?: Region;
  tail: Project['tail'];
  automation: boolean;
  ignoreMuteSolo: boolean;
  video?: VideoLane;
};
export type MixJob = {
  plan: Plan;
  channel: string;
  first: number;
  through: number;
  end: number;
  duration: number;
  picture?: VideoSource & { trimmed: boolean };
};

export function selectedSpan(project: Project, library: Library, selected: string[]) {
  if (!selected.length) return;
  const ids = new Set(selected);
  let start = Infinity,
    end = -Infinity;
  for (const clip of project.clips) {
    if (!ids.has(clip.id)) continue;
    const seconds = clipLength(clip, library);
    if (seconds > 0) {
      start = Math.min(start, clip.start);
      end = Math.max(end, clip.start + seconds);
    }
  }
  if (end > start) return { start, end };
}

function mixTracks(project: Project, { automation, ignoreMuteSolo }: MixSettings) {
  if (automation && !ignoreMuteSolo) return project.tracks;
  const strip = (s: Strip) => {
    if (!automation) return { ...s, curves: { gain: [], pan: [] } };
    const { mute, solo, ...curves } = s.curves;
    return { ...s, curves };
  };
  return project.tracks.map((t) => ({
    ...t,
    ...(ignoreMuteSolo && { mute: false, solo: false }),
    mix: strip(t.mix),
    ...(t.edited && { edited: strip(t.edited) }),
  }));
}

// Ring out existing notes and FX without letting a following take bleed
// into a region export. Preserve absolute sample positions and fade phase.
// Earlier input remains available to the mixer's compressor / synth preroll.
function releaseAt(plan: Plan, through: number): Plan {
  const at = through / plan.rate;
  const channels = plan.channels.map((c) => {
    const voices = c.voices
      .filter((v) => v.first < through)
      .map((v) =>
        v.last <= through ? v : { ...v, last: through, fadeOutElapsed: v.fadeOutElapsed + v.last - through },
      );
    if (!c.instrument) return { ...c, voices };
    const notes = c.instrument.notes
      .filter((n) => n.start < at)
      .map((n) => (n.start + n.duration <= at ? n : sliceMidiNote(n, 0, at)));
    return { ...c, voices, instrument: { ...c.instrument, notes } };
  });
  return { ...plan, channels };
}

// Add tails in series and take the longest path at each summing point.
// Returns with an Editor print have no input routes, exactly as in playback.
function signalEnd(plan: Plan, channel: string, tails: boolean) {
  const ends = new Map<string, number>();
  for (const c of plan.channels) {
    let last = ends.get(c.id) ?? 0;
    for (const v of c.voices) last = Math.max(last, v.last);
    if (c.instrument) last = Math.max(last, samples(instrumentEnd(c.instrument, c.strip.curves), plan.rate));
    if (tails && last) last += samples(insertTail(c.strip), plan.rate);
    if (c.id === channel) return last;
    for (const { target } of c.routes) ends.set(target, Math.max(last, ends.get(target) ?? 0));
  }
  throw new Error('Choose a channel in the current session.');
}

function pictureFor(lane: VideoLane, library: Library, first: number, end: number, rate: number) {
  const source = library.get(lane.source)?.video;
  if (!source) throw new Error('Relink the original video in the timeline first.');
  if (first < samples(lane.start, rate) || end > samples(lane.start + lane.length, rate))
    throw new Error('Choose Picture span or keep the range and tails inside the selected video.');
  // The editor encoder expects a container timestamp for the first audio
  // sample. A movie lane can move independently of its extracted audio.
  const elapsed = Math.max(0, first / rate - lane.start);
  // Tolerate the usual container/codec padding only for a full picture.
  // Even a sub-frame cut at the end of a clip must disable packet copying.
  const trimmed =
    first > samples(lane.start - lane.offset, rate) || end < samples(lane.start + lane.duration - lane.offset, rate);
  return { ...source, audioStart: source.audioStart + lane.offset - lane.audioOffset + elapsed, trimmed };
}

export function planMixdown(project: Project, library: Library, settings: MixSettings): MixJob {
  const { channel, rate, scope, tail, video } = settings;
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) throw new Error('Choose a valid render rate.');
  if (tail !== 'auto' && (!Number.isFinite(tail) || tail < 0 || tail > 60))
    throw new Error('Enter an effect tail from 0 to 60 seconds.');
  if (
    scope &&
    (!Number.isFinite(scope.start) ||
      !Number.isFinite(scope.end) ||
      scope.start < 0 ||
      scope.end > maxTime ||
      scope.end <= scope.start)
  )
    throw new Error('Choose an end time after the start, within the 24-hour timeline.');
  const tracks = mixTracks(project, settings);
  let plan = buildPlan({ ...project, tracks, tail: 0, loop: false, range: null, click: false }, library, rate);
  const full = Math.max(plan.frames, signalEnd(plan, channel, false));
  if (!full) throw new Error('Add audio or instrument notes to the timeline first.');
  const first = scope ? samples(scope.start, rate) : 0;
  const through = scope ? samples(scope.end, rate) : full;
  if (through <= first) throw new Error('The range must contain at least one sample.');
  // Audio-only delivery can follow the picture too. Keep silence when
  // a linked scene extends past the last source feeding the mixer.
  const extent = project.videos?.reduce((n, v) => Math.max(n, samples(v.start + v.length, rate)), full) ?? full;
  if (scope && !video && through > Math.max(extent, signalEnd(plan, channel, true)))
    throw new Error('This range extends beyond the mix. Shorten the range or add an effect tail.');
  if (scope && tail !== 0) plan = releaseAt(plan, through);
  const end = tail === 'auto' ? Math.max(through, signalEnd(plan, channel, true)) : through + samples(tail, rate);
  const picture = video ? pictureFor(video, library, first, end, rate) : undefined;
  return {
    plan: { ...plan, frames: end, end },
    channel,
    first,
    through,
    end,
    picture,
    duration: (end - first) / rate,
  };
}
