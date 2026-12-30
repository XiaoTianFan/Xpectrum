import type { Project, Track } from './model';

// Folder ids are visual rows. Only the optional summing channel belongs
// to the audio graph. Keep its id distinct from the header's id.
export type Folder = {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
  members: string[];
  bus?: string;
  priorOutputs?: Record<string, string>;
};
export type LaneKey = string | number;

export function laneOrder(p: Project): LaneKey[] {
  return p.trackOrder ?? [...(p.videos ?? []).map((v) => v.source), ...p.tracks.map((t) => t.id)];
}
export function contents(f: Folder) {
  return f.bus ? [...f.members, f.bus] : f.members;
}
export function parentOf(p: Project, id: LaneKey) {
  return typeof id === 'string' ? p.folders?.find((f) => f.bus === id || f.members.includes(id)) : undefined;
}

export function validGroups(p: Pick<Project, 'folders' | 'trackOrder' | 'tracks'>) {
  if (!p.folders?.length) return true;
  if (!p.trackOrder) return false;
  const tracks = new Map(p.tracks.map((t) => [t.id, t]));
  const occupied = new Set<string>();
  for (const f of p.folders) {
    const first = p.trackOrder.indexOf(f.id);
    if (first < 0 || tracks.has(f.id) || occupied.has(f.id)) return false;
    occupied.add(f.id);
    if (f.bus && tracks.get(f.bus)?.kind !== 'bus') return false;
    const keys = contents(f);
    for (let i = 0; i < keys.length; i++) {
      const id = keys[i],
        track = tracks.get(id);
      if (!track || track.kind === 'master' || occupied.has(id) || p.trackOrder[first + 1 + i] !== id) return false;
      occupied.add(id);
    }
    for (const [member, output] of Object.entries(f.priorOutputs ?? {})) {
      const target = tracks.get(output);
      if (
        !f.bus ||
        !f.members.includes(member) ||
        !target ||
        !['master', 'bus', 'aux'].includes(target.kind) ||
        output === member ||
        output === f.bus
      )
        return false;
    }
  }
  return true;
}

// Closing a file can delete its last channel without visiting the folder
// dialog. Clean up membership and return routes in the same transaction.
export function withoutChannel(p: Project, id: string) {
  if (!p.folders?.length) return p;
  const bus = p.folders.find((f) => f.bus === id);
  const folders = p.folders
    .filter((f) => f !== bus)
    .map((f) => {
      if (!f.members.includes(id) && !Object.values(f.priorOutputs ?? {}).includes(id)) return f;
      const members = f.members.filter((v) => v !== id);
      const priorOutputs =
        f.priorOutputs &&
        Object.fromEntries(Object.entries(f.priorOutputs).filter(([key, to]) => key !== id && to !== id));
      return { ...f, members, priorOutputs };
    });
  return {
    ...p,
    folders: folders.length ? folders : undefined,
    trackOrder: bus ? p.trackOrder.filter((k) => k !== bus.id) : p.trackOrder,
  };
}

// Within a folder only its contents move. Outside it, moving a member
// or its bus carries the entire block. Reordering never edits routing.
export function reorderLane(p: Project, id: LaneKey, near: LaneKey, after: boolean): Project {
  if (id === near) return p;
  const order = laneOrder(p);
  if (!order.includes(id) || !order.includes(near)) return p;
  const owner = p.folders?.find((f) => f.id === id) ?? parentOf(p, id);
  const dest = p.folders?.find((f) => f.id === near) ?? parentOf(p, near);
  if (owner && owner === dest) {
    if (id === owner.id || id === owner.bus) return p;
    const first = order.indexOf(owner.id) + 1;
    const members = owner.members.filter((k) => k !== id);
    const at =
      near === owner.id ? 0 : near === owner.bus ? members.length : members.indexOf(String(near)) + Number(after);
    members.splice(at, 0, String(id));
    if (members.every((k, i) => k === owner.members[i])) return p;
    const trackOrder = order.slice();
    trackOrder.splice(first, members.length, ...members);
    return { ...p, trackOrder, folders: p.folders.map((f) => (f === owner ? { ...f, members } : f)) };
  }
  const block = owner ? [owner.id, ...contents(owner)] : [id];
  const moving = new Set<LaneKey>(block);
  const next = order.filter((k) => !moving.has(k));
  const edge = dest ? (after ? (contents(dest).at(-1) ?? dest.id) : dest.id) : near;
  const position = next.indexOf(edge) + Number(after);
  if (position === order.indexOf(block[0])) return p;
  next.splice(position, 0, ...block);
  return { ...p, trackOrder: next };
}

export function folderName(f: Folder, tracks: Track[]) {
  return (f.bus && tracks.find((t) => t.id === f.bus)?.name) || f.name;
}
