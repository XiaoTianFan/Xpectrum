import type { PcmAudio } from '../dsp/pcm';
import { measureLevels, trackLevels } from '../analysis/measureLevels';
import { matchTimeline } from '../processors/matchTimeline';
import type { Offset, Search } from '../processors/alignment';
import { joinWarps } from '../processors/warp';
import { sendTake } from '../processors/sendTake';
import { applyClipWarp, editForClip, mapping, newWarp } from './timing';
import { warpAudio } from './warpAudio';
import { clamp, clipLength, maxTime, type Clip, type Library, type Project } from './model';

export type MatchInput = { id: number; clip: Clip; label: string; color: string };
export type MatchResult = {
  reference: number;
  inputs: (MatchInput & { audio: PcmAudio })[];
  choices?: Record<number, Offset[]>;
  loudness?: Record<number, number>;
};
export function matchInputs(p: Project, lib: Library) {
  const tracks = new Map(p.tracks.map((track, index) => [track.id, { track, index }]));
  const clips = p.clips
    .filter((c) => clipLength(c, lib) > 0)
    .sort((a, b) => tracks.get(a.track).index - tracks.get(b.track).index || a.start - b.start);
  return clips.map((clip, i) => {
    const { track } = tracks.get(clip.track);
    return { id: i + 1, clip, label: track.name, color: track.color };
  });
}

export async function clipAudio(clip: Clip, lib: Library, signal: AbortSignal, progress: (n: number) => void) {
  const input = lib.get(clip.source).buffer;
  const base = clip.warp ? await warpAudio(input, clip.warp, signal, (v) => progress(v * 0.8)) : input;
  const length = clipLength(clip, lib);
  if (!clip.offset && Math.abs(length - base.duration) * base.sampleRate < 0.5) return base;
  return warpAudio(base, newWarp(clip.offset, length), signal, (v) => progress(clip.warp ? 0.8 + 0.2 * v : v));
}

export async function findClipMatches(
  items: MatchInput[],
  library: Library,
  reference: number,
  options: Search | undefined,
  signal: AbortSignal,
  progress: (n: number) => void,
): Promise<MatchResult> {
  const inputs: MatchResult['inputs'] = [];
  for (const item of items) {
    signal.throwIfAborted();
    const audio = await clipAudio(item.clip, library, signal, (v) =>
      progress((0.22 * (inputs.length + v)) / items.length),
    );
    inputs.push({ ...item, audio });
    progress((0.22 * inputs.length) / items.length);
  }
  if (!options) {
    await measureLevels(
      inputs.map((v) => v.audio),
      signal,
      (p) => progress(0.22 + 0.78 * p),
    );
    const loudness: Record<number, number> = {};
    for (const t of inputs) {
      const value = trackLevels.get(t.audio)?.lufs;
      if (Number.isFinite(value) && t.clip.gain > -90) loudness[t.id] = value + t.clip.gain;
    }
    if (loudness[reference] === undefined)
      throw new Error('Choose a reference with measurable audio and at least 400 ms of sound.');
    return { reference, inputs, loudness };
  }
  const worker = new Worker(new URL('../processors/align.worker.ts', import.meta.url), { type: 'module' });
  const choices: Record<number, Offset[]> = {};
  let cancel: () => void;
  try {
    signal.throwIfAborted();
    sendTake(worker, inputs.find((t) => t.id === reference).audio, true, options);
    let done = 0;
    for (const take of inputs) {
      if (take.id === reference) continue;
      signal.throwIfAborted();
      choices[take.id] = await new Promise<Offset[]>((resolve, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = () => reject(new Error('Unable to compare these clips. Try a shorter selection.'));
        sendTake(worker, take.audio, false, options);
      });
      signal.removeEventListener('abort', cancel);
      progress(0.22 + (0.78 * ++done) / (inputs.length - 1));
    }
    return { reference, inputs, choices };
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
    worker.terminate();
  }
}

// A positive match offset means an event occurs later in the candidate.
// Anchor the reference in place where possible and move the entire matched
// group just enough to preserve any pre-roll that would cross zero.
export function matchPlan(result: MatchResult, selected: Record<number, number>, lib: Library) {
  const { inputs, reference, choices, loudness } = result;
  const ref = inputs.find((t) => t.id === reference);
  const changes = new Map<string, Clip>();
  const offsets: Record<number, Offset> = { [reference]: { seconds: 0, score: 1 } };
  let origin = ref.clip.start;
  let limited = false,
    varispeed = false;
  for (const t of inputs) {
    if (t === ref) continue;
    if (loudness) {
      if (loudness[t.id] == null) continue;
      const wanted = t.clip.gain + loudness[reference] - loudness[t.id];
      const gain = clamp(wanted, -90, 12);
      limited ||= gain !== wanted;
      changes.set(t.clip.id, { ...t.clip, gain });
    } else {
      const offset = choices[t.id]?.[selected[t.id] ?? 0];
      if (!offset) continue;
      offsets[t.id] = offset;
      origin = Math.max(origin, offset.seconds);
    }
  }
  const timeline = loudness ? undefined : matchTimeline(inputs, { reference, offsets });
  const shift = loudness ? 0 : Math.max(0, origin - timeline.lanes.find((l) => l.id === reference).start);
  if (!loudness)
    for (const t of inputs) {
      const offset = offsets[t.id];
      if (!offset) continue;
      const clip = t.clip;
      const start = Math.max(0, origin - offset.seconds);
      let aligned = { ...clip, start };
      if (offset.map?.length) {
        // Compose the proposed warp with the current timing, keeping user
        // pins and curve knots and avoiding a second pass over rendered PCM.
        const edit = editForClip(clip, lib);
        const rate = t.audio.sampleRate;
        const joined = joinWarps(clip.warp ? mapping(edit, rate) : undefined, offset.map);
        const { x, y } = joined.at(-1);
        const pins = joined.map((point) => ({ x: point.x / x, y: point.y / y }));
        const percent = (y / edit.sourceLength) * 100;
        if (
          pins.length > 10000 ||
          percent < 12.5 ||
          percent > 800 ||
          pins.some((p, i) => {
            if (!i) return false;
            const prior = pins[i - 1];
            const ratio = (percent * 0.01 * (p.y - prior.y)) / (p.x - prior.x);
            return !(ratio >= 0.12499 && ratio <= 8.00001);
          })
        )
          throw new Error(
            'This match would exceed the available stretch range. Reduce Max stretch or use a fixed offset.',
          );
        varispeed ||= !edit.preserve;
        aligned = applyClipWarp(
          aligned,
          { ...edit, mode: 'interval', pins, percent, algorithm: clip.warp ? edit.algorithm : 'rhythm' },
          lib,
        );
      }
      if (aligned.start + clipLength(aligned, lib) > maxTime)
        throw new Error('The alignment would exceed the 24-hour timeline.');
      if (t !== ref || aligned.start !== clip.start) changes.set(clip.id, aligned);
    }
  const first = loudness ? Math.min(...inputs.map((t) => t.clip.start)) : shift;
  return { changes, timeline, shift, offsets, first, limited, origin, varispeed };
}
export function matchedProject(source: Project, changes: Map<string, Clip>): Project {
  return { ...source, clips: source.clips.map((c) => changes.get(c.id) ?? c) };
}
export function auditionProject(source: Project, include: Set<string>, changes: Map<string, Clip>): Project {
  const p = matchedProject(source, changes);
  return {
    ...p,
    loop: false,
    click: false,
    range: null,
    clips: p.clips.filter((c) => include.has(c.id)).map((c) => ({ ...c, muted: false })),
    tracks: p.tracks.map((track) => ({
      ...track,
      mute: false,
      solo: false,
      live: true,
      mix: { ...track.mix, curves: { ...track.mix.curves, mute: [], solo: [] } },
      ...(track.instrument && { instrument: { ...track.instrument, notes: [] }, midiDevices: undefined }),
    })),
  };
}
