import { contents, laneOrder, parentOf, type Folder, type LaneKey } from './folderOrder';
import { addTrack, changeTrack, MASTER, newTrack, palette, removeTrack, restoreRoute, type Project } from './model';
import { ordered } from './graph';
import { displayedLanes } from './trackLayout';

export type FolderOptions = Pick<Folder, 'members'> & Partial<Pick<Folder, 'name' | 'color' | 'collapsed'>>;
export function getFolder(p: Project, id: string) {
  const folder = p.folders?.find((f) => f.id === id);
  if (!folder) throw new Error('Choose an existing folder.');
  return folder;
}

// Arrange a single contiguous block in presentation order without
// reordering the DSP summation graph. Previously grouped strips that
// leave the block remain adjacent, with their original output restored.
export function editFolder(p: Project, id: string, change: Partial<FolderOptions>): Project {
  const old = getFolder(p, id),
    bus = old.bus;
  const name = change.name?.trim().slice(0, 200) || old.name;
  const folder = {
    ...old,
    ...change,
    name,
    color: change.color ?? old.color,
    collapsed: change.collapsed ?? old.collapsed,
    members: change.members ?? old.members,
  };
  if (bus && (change.name || change.color)) p = changeTrack(p, bus, { name, color: folder.color });
  let trackOrder = p.trackOrder;
  if (change.members) {
    const selected = new Set(change.members);
    if (selected.size !== change.members.length) throw new Error('A track can only appear once in a folder.');
    const tracks = new Map(p.tracks.map((t) => [t.id, t]));
    const prior = { ...old.priorOutputs };
    for (const key of selected) {
      const t = tracks.get(key),
        parent = parentOf(p, key);
      if (!t || key === MASTER || key === bus || (parent && parent.id !== old.id))
        throw new Error('Choose tracks outside other folders. The master and folder buses stay separate.');
    }
    if (bus) {
      // Never turn an existing parallel send into a second, full-level
      // copy at the same destination. This also avoids losing automation.
      for (const key of old.members)
        if (!selected.has(key)) {
          const t = tracks.get(key);
          if (t.output === bus) p = changeTrack(p, key, { output: restoreRoute(p, t, prior[key]) });
          delete prior[key];
        }
      for (const key of selected) {
        const t = tracks.get(key);
        if (t.output === bus || old.members.includes(key)) continue;
        if (t.sends.some((s) => s.to === bus))
          throw new Error(t.name + ' already sends to this bus. Remove that send before grouping.');
        prior[key] = t.output || MASTER;
        p = changeTrack(p, key, { output: bus });
      }
      ordered(p.tracks); // Reject feedback before publishing the edit.
      folder.priorOutputs = prior;
    }
    const order = laneOrder(p),
      block = new Set<LaneKey>([id, ...contents(folder)]);
    const anchor = order.indexOf(id);
    const at = anchor < 0 ? order.findIndex((key) => block.has(key)) : anchor;
    const left = at < 0 ? Math.max(0, order.length - Number(order.at(-1) === MASTER)) : at;
    trackOrder = [
      ...order.slice(0, left).filter((k) => !block.has(k)),
      id,
      ...contents(folder),
      ...order.slice(left).filter((k) => !block.has(k)),
    ];
  }
  return { ...p, trackOrder, folders: p.folders.map((f) => (f.id === id ? folder : f)) };
}

export function createFolder(p: Project, summing: boolean, opts: FolderOptions) {
  const n = (p.folders?.length ?? 0) + 1;
  if (n > 512 || (summing && p.tracks.length >= 512))
    throw new Error('The session has reached its track or folder limit.');
  const name = opts.name?.trim().slice(0, 200) || (summing ? 'Bus folder ' : 'Folder ') + n;
  const color = opts.color ?? palette[(n - 1) % palette.length];
  const folder: Folder = { id: crypto.randomUUID(), name, color, collapsed: !!opts.collapsed, members: [] };
  if (summing) {
    const bus = newTrack('bus', n, name, color);
    const targets = new Set(p.tracks.filter((t) => opts.members.includes(t.id)).map((t) => t.output));
    const common = targets.size === 1 ? Array.from(targets)[0] : undefined;
    if (common && !opts.members.includes(common)) bus.output = common;
    folder.bus = bus.id;
    p = addTrack(p, bus);
  }
  p = { ...p, folders: [...(p.folders ?? []), folder] };
  const project = editFolder(p, folder.id, { members: opts.members });
  return { project, folder: getFolder(project, folder.id) };
}

export function assignFolder(p: Project, track: string, folder?: string) {
  const owner = parentOf(p, track);
  if (owner?.bus === track || track === MASTER) throw new Error('Use a regular track as a folder member.');
  if (owner?.id === folder) return p;
  if (owner) p = editFolder(p, owner.id, { members: owner.members.filter((id) => id !== track) });
  if (!folder) return p;
  const f = getFolder(p, folder);
  return editFolder(p, f.id, { members: [...f.members, track], collapsed: false });
}

// Ungrouping keeps the summing channel and processing by default.
// Explicit removal restores the prior destinations, never deletes takes.
export function ungroup(p: Project, id: string, removeBus = false): Project {
  const f = getFolder(p, id);
  if (removeBus && f.bus) return removeTrack(p, f.bus);
  const folders = p.folders.filter((v) => v !== f);
  return { ...p, folders: folders.length ? folders : undefined, trackOrder: p.trackOrder.filter((k) => k !== id) };
}

export function arrangementRows(p: Project) {
  const rows = displayedLanes(p);
  if (!p.folders?.length) return rows;
  const byId = new Map<LaneKey, (typeof rows)[number] | Folder>();
  for (const row of rows) byId.set('kind' in row ? row.id : row.source, row);
  for (const f of p.folders) {
    byId.set(f.id, f);
    if (f.collapsed) for (const key of contents(f)) byId.delete(key);
  }
  return laneOrder(p).flatMap((k) => (byId.has(k) ? [byId.get(k)] : []));
}
