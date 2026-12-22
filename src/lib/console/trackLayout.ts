import { clamp, type Project, type Track } from './model';

// Visual order is independent of topological processing order. Moving a
// strip never changes summation order, channel routing, or recording inputs.
const lists = new WeakMap<Track[], { order: LaneKey[]; list: Track[] }>();
export function displayedTracks(project: Pick<Project, 'tracks' | 'trackOrder'>) {
  const { tracks, trackOrder: order } = project;
  if (!order) return tracks;
  const cached = lists.get(tracks);
  if (cached?.order === order) return cached.list;
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const list: Track[] = [];
  for (const id of order) {
    if (typeof id !== 'string') continue;
    const t = byId.get(id);
    if (t) {
      list.push(t);
      byId.delete(id);
    }
  }
  list.push(...byId.values());
  lists.set(tracks, { order, list });
  return list;
}

export type LaneKey = string | number; // Track id or picture source.
export function displayedLanes(project: Project) {
  if (!project.videos?.length) return displayedTracks(project);
  const lanes = [...project.videos, ...project.tracks];
  if (!project.trackOrder) return lanes;
  const byId = new Map(lanes.map((row) => ['kind' in row ? row.id : row.source, row]));
  return project.trackOrder.map((id) => byId.get(id)).filter(Boolean);
}
export function moveLane(project: Project, id: LaneKey, near: LaneKey, after: boolean): Project {
  if (id === near) return project;
  const order: LaneKey[] =
    project.trackOrder?.slice() ?? displayedLanes(project).map((row) => ('kind' in row ? row.id : row.source));
  const from = order.indexOf(id),
    to = order.indexOf(near);
  if (from < 0 || to < 0) return project;
  const dst = to + Number(after) - Number(from < to);
  if (dst === from) return project;
  order.splice(dst, 0, ...order.splice(from, 1));
  return { ...project, trackOrder: order };
}

export const maxRowHeight = 400;
export function rowPixels(base: number, ratio: number | undefined, min: number) {
  return Math.max(min, Math.min(maxRowHeight, Math.round(base * (ratio ?? 1))));
}
export function resizeLane(p: Project, id: LaneKey, scale?: number): Project {
  const ratio = scale == null || scale === 1 ? undefined : clamp(scale, 0.1, 8);
  if (typeof id === 'number') {
    const lane = p.videos?.find((t) => t.source === id);
    if (!lane || lane.heightScale === ratio) return p;
    return { ...p, videos: p.videos.map((t) => (t === lane ? { ...t, heightScale: ratio } : t)) };
  }
  if (!p.tracks.some((t) => t.id === id) || p.trackSizes?.[id] === ratio) return p;
  const sizes = { ...p.trackSizes };
  if (ratio) sizes[id] = ratio;
  else delete sizes[id];
  return { ...p, trackSizes: Object.keys(sizes).length ? sizes : undefined };
}
export function resetLaneSizes(project: Project): Project {
  const video = project.videos?.some((v) => v.heightScale);
  if (!project.trackSizes && !video) return project;
  return {
    ...project,
    trackSizes: undefined,
    videos: video ? project.videos.map(({ heightScale, ...v }) => v) : project.videos,
  };
}
