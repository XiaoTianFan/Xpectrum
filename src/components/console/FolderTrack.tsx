import { memo, useMemo, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, Ellipsis, Folder, FolderOpen, GitMerge, SlidersHorizontal } from 'lucide-react';
import { change, commit, session, useConsole } from '../../lib/console/session';
import { assignFolder, editFolder, ungroup } from '../../lib/console/folders';
import { parentOf, folderName, type Folder as Group } from '../../lib/console/folderOrder';
import { displayedTracks } from '../../lib/console/trackLayout';
import { clipLength, palette, type Library, type Track, type Clip } from '../../lib/console/model';
import { performedNotes } from '../../lib/console/midiDevices';
import { noteSummary } from '../../lib/console/instrument';
import { useAppStore } from '../../store';
import { Dialog } from './Controls';
import { inspect } from './desk';
import { editBlocked, type Viewport } from './timelineGestures';
import { orderPointer, orderKey } from './TrackLayout';
import './folderTrack.css';

export const folderHeight = 46;

export function FolderSelect({
  track,
  value,
  choose,
}: {
  track?: Track;
  value?: string;
  choose?: (id: string) => void;
}) {
  const groups = useConsole((s) => s.project.folders);
  const parent = useConsole((s) => track && parentOf(s.project, track.id));
  if (!groups?.length || track?.kind === 'master' || (parent && track?.id === parent.bus)) return null;
  return (
    <label className="field-wide">
      Folder
      <select
        aria-label="Folder"
        value={value ?? parent?.id ?? ''}
        onChange={(e) => {
          const id = e.target.value;
          if (choose) choose(id);
          else if (!editBlocked())
            try {
              commit('Change folder', (p) => assignFolder(p, track.id, id || undefined));
            } catch (e) {
              useAppStore.getState().setProcessingWarning((e as Error).message);
            }
        }}
      >
        <option value="">No folder</option>
        {groups.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
            {f.bus ? ' · Bus' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

type Fields = {
  folder?: Group;
  summing: boolean;
  name: string;
  rename: (name: string) => void;
  members: string[];
  select: (members: string[]) => void;
};
export function FolderFields({ folder, summing, name, rename, members, select }: Fields) {
  const tracks = useConsole((s) => displayedTracks(s.project));
  const groups = useConsole((s) => s.project.folders);
  const available = useMemo(() => {
    const taken = new Set(
      groups?.flatMap((f) => [...(f.bus ? [f.bus] : []), ...(f.id !== folder?.id ? f.members : [])]) ?? [],
    );
    return tracks.filter((t) => t.kind !== 'master' && !taken.has(t.id));
  }, [tracks, groups, folder]);
  const selected = new Set(members);
  const all = !!available.length && available.length === members.length;
  return (
    <div className="folder-fields">
      <label>
        Folder name
        <input
          maxLength={200}
          value={name}
          onChange={(e) => rename(e.target.value)}
          placeholder={summing ? 'Bus folder' : 'Folder'}
        />
      </label>
      <div className="folder-lede">
        {summing
          ? 'Route the selected tracks through a shared bus with its own fader and inserts.'
          : 'Group tracks in the timeline. Each track keeps its output.'}
      </div>
      <div className="folder-list-title">
        <strong>Tracks · {members.length}</strong>
        {!!available.length && (
          <button type="button" onClick={() => select(all ? [] : available.map((t) => t.id))}>
            {all ? 'Clear' : 'Select all'}
          </button>
        )}
      </div>
      {available.length ? (
        <div className="folder-list" role="group" aria-label="Folder members">
          {available.map((t) => (
            <label key={t.id}>
              <input
                type="checkbox"
                checked={selected.has(t.id)}
                onChange={(e) => {
                  if (e.target.checked) selected.add(t.id);
                  else selected.delete(t.id);
                  select(available.filter((v) => selected.has(v.id)).map((v) => v.id));
                }}
              />
              <i style={{ background: t.color }} />
              <span>{t.name}</span>
              <small>{t.instrument?.sampler ? 'Sampler' : t.kind}</small>
            </label>
          ))}
        </div>
      ) : (
        <span className="folder-lede">You can add tracks to this folder later.</span>
      )}
    </div>
  );
}

function FolderDialog({ folder: f, close }: { folder: Group; close: () => void }) {
  const [name, rename] = useState(f.name);
  const [members, select] = useState(f.members);
  const [color, setColor] = useState(f.color);
  const [error, warn] = useState('');
  const [confirm, ask] = useState(false);
  const [drop, remove] = useState(false);
  const run = () => {
    if (editBlocked()) return;
    try {
      if (confirm) commit('Ungroup tracks', (p) => ungroup(p, f.id, drop));
      else commit('Edit folder', (p) => editFolder(p, f.id, { name, members, color }));
      close();
    } catch (e) {
      warn((e as Error).message);
    }
  };
  return (
    <Dialog
      title={f.bus ? 'Bus folder' : 'Folder'}
      icon={f.bus ? <GitMerge /> : <Folder />}
      close={close}
      className="folder-dialog"
      footer={
        <>
          {confirm ? (
            <button className="desk-button" onClick={() => ask(false)}>
              Back
            </button>
          ) : (
            <button className="desk-button" onClick={() => ask(true)}>
              Ungroup…
            </button>
          )}
          <button className="desk-button desk-primary" onClick={run}>
            {confirm ? 'Ungroup tracks' : 'Save changes'}
          </button>
        </>
      }
    >
      {confirm ? (
        <>
          <p>Keep all tracks and clips from “{f.name}” in the timeline.</p>
          {f.bus && (
            <>
              <label className="folder-remove">
                <input type="checkbox" checked={drop} onChange={(e) => remove(e.target.checked)} />
                Remove the summing bus
              </label>
              <p className="studio-note">
                {drop
                  ? 'Remove the bus and its inserts and restore previous outputs where available.'
                  : 'Keep the bus, its effects and existing routing.'}
              </p>
            </>
          )}
        </>
      ) : (
        <>
          <FolderFields folder={f} summing={!!f.bus} {...{ name, rename, members, select }} />
          <div className="track-colors">
            {palette.map((c) => (
              <button
                type="button"
                key={c}
                style={{ background: c }}
                aria-label={'Set folder color ' + c}
                aria-pressed={color === c}
                onClick={() => setColor(c)}
              />
            ))}
          </div>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </Dialog>
  );
}

type Interval = { start: number; duration: number };
const Summary = memo(function Summary({
  track,
  clips,
  lib,
  view,
  y,
  height,
}: {
  track: Track;
  clips: Clip[];
  lib: Library;
  view: Viewport;
  y: number;
  height: number;
}) {
  const notes = useConsole((s) => track.instrument && performedNotes(track, s.project));
  const intervals = useMemo(() => {
    // Fold chords and overlapping parts once, independent of zoom and
    // scroll. End times then increase strictly, even with long sustains.
    const source: Interval[] = notes?.length
      ? noteSummary(notes).ordered
        ? notes
        : [...notes].sort((a, b) => a.start - b.start)
      : clips.map((c) => ({ start: c.start, duration: clipLength(c, lib) })).sort((a, b) => a.start - b.start);
    const spans: { start: number; end: number }[] = [];
    for (const n of source) {
      const end = n.start + n.duration;
      const last = spans[spans.length - 1];
      if (!last || last.end < n.start) spans.push({ start: n.start, end });
      else if (last.end < end) last.end = end;
    }
    return spans;
  }, [notes, clips, lib]);
  const path = useMemo(() => {
    const chunks: string[] = [];
    let start = -1,
      end = -1;
    const finish = () => {
      if (start >= 0) chunks.push('M' + start + ' ' + y + 'H' + end);
    };
    let lo = 0,
      hi = intervals.length;
    const from = (view.offset - 1) / view.scale;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (intervals[mid].end < from) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < intervals.length; i++) {
      const n = intervals[i];
      const x = Math.round(n.start * view.scale - view.offset);
      if (x > view.visible) break;
      const right = Math.max(x + 1, Math.round(n.end * view.scale - view.offset));
      if (right < 0) continue;
      if (start < 0 || x > end + 1) {
        finish();
        start = Math.max(0, x);
      }
      end = Math.max(end, Math.min(view.visible, right));
    }
    finish();
    return chunks.join('');
  }, [intervals, y, view]);
  return path ? <path d={path} stroke={track.color} strokeWidth={height} opacity={track.mute ? 0.22 : 0.82} /> : null;
});
const empty: Clip[] = [];
export const FolderTrack = memo(function FolderTrack({ folder: f, view }: { folder: Group; view?: Viewport }) {
  const [manage, show] = useState(false);
  const tracks = useConsole((s) => s.project.tracks);
  const lib = useConsole((s) => s.library);
  const clips = useConsole((s) => s.project.clips);
  const grouped = useMemo(() => {
    const ids = new Set(f.members);
    const map = new Map<string, Clip[]>();
    for (const c of clips)
      if (ids.has(c.track)) {
        if (!map.has(c.track)) map.set(c.track, []);
        map.get(c.track).push(c);
      }
    return map;
  }, [clips, f.members]);
  const bus = f.bus && tracks.find((t) => t.id === f.bus);
  const name = folderName(f, tracks);
  const color = bus?.color ?? f.color;
  const height = Math.min(9, (folderHeight - 12) / Math.max(1, f.members.length));
  const toggle = () => {
    if (!editBlocked())
      commit((f.collapsed ? 'Expand ' : 'Collapse ') + name, (p) => editFolder(p, f.id, { collapsed: !f.collapsed }));
  };
  const dir = f.collapsed ? 'Expand' : 'Collapse';
  const Chevron = f.collapsed ? ChevronRight : ChevronDown;
  const Symbol = bus ? GitMerge : f.collapsed ? Folder : FolderOpen;
  return (
    <div
      data-folder-id={f.id}
      className="arrange-row folder-row"
      style={{ height: folderHeight, '--group': color } as CSSProperties}
    >
      <div className="track-head folder-head">
        <button aria-label={dir + ' ' + name} aria-expanded={!f.collapsed} title={dir + ' folder'} onClick={toggle}>
          <Chevron size={17} />
        </button>
        <button
          className="folder-name"
          onPointerDown={(e) => orderPointer(e, f.id, name, 'tracks')}
          onKeyDown={(e) => orderKey(e, f.id, 'tracks')}
          onClick={toggle}
          title={name + ' · Drag to reorder'}
          aria-label={name + ' folder'}
        >
          <Symbol size={16} />
          <span>{name}</span>
          <small>{f.members.length}</small>
        </button>
        <button title="Folder settings" aria-label={'Edit folder ' + name} onClick={() => show(true)}>
          <Ellipsis size={17} />
        </button>
      </div>
      <div className="folder-summary">
        {view && (
          <svg style={{ left: view.offset }} width={view.visible} height={folderHeight} aria-hidden="true">
            {f.members.map((id, i) => {
              const track = tracks.find((t) => t.id === id);
              return track ? (
                <Summary
                  key={id}
                  track={track}
                  clips={grouped.get(id) ?? empty}
                  lib={lib}
                  view={view}
                  y={Math.round(folderHeight / 2 + (i + 0.5 - f.members.length / 2) * height)}
                  height={Math.max(1, height - 1)}
                />
              ) : null;
            })}
          </svg>
        )}
        {bus ? (
          <div className="folder-mix">
            <button
              title="Mute bus"
              aria-label={'Mute folder ' + name}
              aria-pressed={bus.mute}
              onClick={() => change(bus.id, { mute: !bus.mute }, 'Mute bus')}
            >
              M
            </button>
            <button
              title="Solo bus"
              aria-label={'Solo folder ' + name}
              aria-pressed={bus.solo}
              onClick={() => change(bus.id, { solo: !bus.solo }, 'Solo bus')}
            >
              S
            </button>
            <button title="Bus settings" aria-label={'Inspect bus ' + name} onClick={() => inspect(bus.id)}>
              <SlidersHorizontal size={14} />
            </button>
          </div>
        ) : (
          !f.members.length && (
            <button className="folder-empty" onClick={() => show(true)}>
              Choose tracks
            </button>
          )
        )}
      </div>
      {manage && <FolderDialog folder={f} close={() => show(false)} />}
    </div>
  );
});
