import { clipLength, maxTime, sliceClip, type Clip, type Project, type Library, type Region } from './model';
import { noteLimit, sliceMidiNote, expressionLimit, type MidiNote } from './instrument';

export type TrackRegion = Region & { tracks: string[] };
export type RegionCopy = { duration: number; clips: Clip[]; notes: Map<string, MidiNote[]> };
function checkSize(notes: MidiNote[]) {
  if (notes.length > noteLimit || notes.reduce((count, n) => count + (n.expression?.length ?? 0), 0) > expressionLimit)
    throw new Error('This edit would exceed the note or expression limit.');
}
type Part = 'split' | 'delete' | 'copy';
const uid = () => crypto.randomUUID();

// Intersect in session seconds, then address the clip's own (possibly
// stretched) source clock. Adjacent splits retain the same warp and PCM.
export function splitRegion(project: Project, lib: Library, r: TrackRegion, part: Part) {
  const ids = new Set(r.tracks);
  const kept: Clip[] = [];
  const selected: string[] = [];
  const copy: RegionCopy = { duration: r.end - r.start, clips: [], notes: new Map() };
  const partition = part === 'split';
  const copying = part === 'copy';
  let modified = false;
  for (const c of project.clips) {
    const end = c.start + clipLength(c, lib);
    if (!ids.has(c.track) || c.start >= r.end || end <= r.start) {
      kept.push(c);
      continue;
    }
    const sample = 1 / lib.get(c.source).buffer.sampleRate;
    const a = r.start - c.start < sample ? c.start : r.start,
      b = end - r.end < sample ? end : r.end;
    if (b - a < sample - 1e-10) {
      kept.push(c);
      continue;
    }
    const middle = sliceClip(c, end, a, b, c.id);
    copy.clips.push({ ...middle, start: Math.max(0, a - r.start) });
    if (copying) {
      kept.push(c);
      continue;
    }
    if (a > c.start) kept.push(sliceClip(c, end, c.start, a, uid()));
    if (partition) {
      kept.push(middle);
      selected.push(c.id);
    }
    if (b < end) kept.push(sliceClip(c, end, b, end, uid()));
    if (!partition || a !== c.start || b !== end) modified = true;
  }
  if (kept.length > 50000) throw new Error('This edit would exceed the session clip limit.');
  const tracks = project.tracks.map((t) => {
    if (!ids.has(t.id) || !t.instrument) return t;
    const notes: MidiNote[] = [],
      selection: MidiNote[] = [];
    for (const n of t.instrument.notes) {
      const end = n.start + n.duration;
      const a = Math.max(n.start, r.start),
        b = Math.min(end, r.end);
      if (a >= b) {
        notes.push(n);
        continue;
      }
      const middle = sliceMidiNote(n, a, b);
      selection.push({ ...middle, start: a - r.start });
      if (copying) continue;
      if (a > n.start) notes.push({ ...sliceMidiNote(n, n.start, a), id: uid() });
      if (partition) notes.push(middle);
      if (b < end) notes.push({ ...sliceMidiNote(n, b, end), id: uid() });
      if (!partition || a !== n.start || b !== end) modified = true;
    }
    if (!selection.length) return t;
    copy.notes.set(t.id, selection);
    if (copying) return t;
    checkSize(notes);
    notes.sort((a, b) => a.start - b.start);
    return { ...t, instrument: { ...t.instrument, notes } };
  });
  return { project: modified ? { ...project, clips: kept, tracks } : project, selected, copy };
}

export function pasteRegion(project: Project, lib: Library, data: RegionCopy, start: number, destination?: string) {
  if (start < 0 || start + data.duration > maxTime) throw new Error('Paste within the 24-hour timeline.');
  const lanes = new Set([...data.clips.map((c) => c.track), ...data.notes.keys()]);
  const target = lanes.size === 1 && project.tracks.find((t) => t.id === destination);
  const tracks = new Set<string>();
  const clips = data.clips.map((c) => {
    const track = target && target.kind === 'audio' ? target.id : c.track;
    if (!lib.has(c.source) || !project.tracks.some((t) => t.id === track && t.kind === 'audio'))
      throw new Error('Choose an available audio track to paste here.');
    tracks.add(track);
    return { ...c, track, id: uid(), start: c.start + start };
  });
  if (project.clips.length + clips.length > 50000) throw new Error('This edit would exceed the session clip limit.');
  let next = project.tracks;
  for (const [lane, events] of data.notes) {
    const id = target && target.instrument ? target.id : lane;
    const t = project.tracks.find((t) => t.id === id);
    if (!t?.instrument) throw new Error('Choose an available instrument to paste these notes.');
    if (t.instrument.notes.length + events.length > noteLimit)
      throw new Error('This edit would exceed the track note limit.');
    tracks.add(id);
    const notes = [...t.instrument.notes, ...events.map((n) => ({ ...n, id: uid(), start: n.start + start }))].sort(
      (a, b) => a.start - b.start,
    );
    checkSize(notes);
    next = next.map((track) => (track === t ? { ...t, instrument: { ...t.instrument, notes } } : track));
  }
  return {
    project: { ...project, tracks: next, clips: [...project.clips, ...clips] },
    region: { start, end: start + data.duration, tracks: [...tracks] },
    selected: clips.map((c) => c.id),
  };
}
