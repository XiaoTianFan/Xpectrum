import { tapAfterDrag } from './Controls';
import { useShallow } from 'zustand/react/shallow';
import { memo, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { clipLength, clamp } from '../../lib/console/model';
import { useConsole, session } from '../../lib/console/session';
import type { SampleInput } from '../../lib/console/sampleImport';
import { sampleNames } from '../../lib/console/sampleBank';
export function sessionSample(which: string): SampleInput {
  const { library, project } = session();
  const [kind, id] = which.split(':');
  const clip = kind === 'clip' ? project.clips.find((c) => c.id === id) : undefined;
  const doc = library.get(clip?.source ?? +id);
  if (!doc || (kind === 'clip' && !clip)) throw new Error('That source is no longer in the session.');
  return { name: clip ? doc.name + ' · ' + clip.start.toFixed(2) + ' s' : doc.name, pcm: doc.buffer, clip, library };
}
const pageSize = 96;
function useClipRows(paged: boolean) {
  const clips = useConsole((s) => s.project.clips);
  const docs = useConsole((s) => s.library);
  const names = useConsole(useShallow((s) => new Map(s.project.tracks.map((t) => [t.id, t.name]))));
  return useMemo(() => {
    // Keep large projects out of the native select and the hot path
    // for patch edits. Build their index only on a browsing request.
    if (!paged && clips.length > pageSize) return;
    const rows: { id: string; label: string }[] = [];
    for (const c of clips) {
      const len = clipLength(c, docs);
      if (len <= 0) continue;
      const name = names.get(c.track),
        file = docs.get(c.source)?.name;
      const prefix = file && file !== name ? name + ' · ' + file : name;
      rows.push({ id: c.id, label: prefix + ' · ' + c.start.toFixed(2) + ' s · ' + len.toFixed(2) + ' s' });
    }
    return rows;
  }, [paged, clips, docs, names]);
}
export const SourceOptions = memo(function SourceOptions({ bank = false }: { bank?: boolean }) {
  const rows = useClipRows(false);
  const docs = useConsole((s) => s.library);
  return (
    <>
      {!rows ? (
        <option value="browse">Find a timeline clip…</option>
      ) : (
        !!rows.length && (
          <optgroup label="Timeline clips">
            {rows.map((c) => (
              <option key={c.id} value={'clip:' + c.id}>
                {c.label}
              </option>
            ))}
          </optgroup>
        )
      )}
      {!!docs.size && (
        <optgroup label="Open recordings">
          {Array.from(docs.values(), (d) => (
            <option key={d.id} value={'doc:' + d.id}>
              {d.name}
            </option>
          ))}
        </optgroup>
      )}
      {!bank && (
        <optgroup label="Factory samples">
          {Object.entries(sampleNames).map(([id, name]) => (
            <option key={id} value={'factory:' + id}>
              {name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
});
export function ClipBrowser({ choose, close }: { choose: (input: string) => void; close: () => void }) {
  const all = useClipRows(true);
  const [query, set] = useState('');
  const [offset, move] = useState(0);
  const filter = query.trim().toLowerCase();
  const results = useMemo(
    () => (filter ? all.filter((c) => c.label.toLowerCase().includes(filter)) : all),
    [all, filter],
  );
  const start = Math.min(offset, Math.max(0, Math.floor((results.length - 1) / pageSize)) * pageSize);
  const last = Math.min(results.length, start + pageSize);
  return (
    <div className="sample-window sample-search">
      <label>
        Find a clip
        <input
          type="search"
          placeholder="Track, file or time"
          value={query}
          onChange={(e) => {
            set(e.target.value);
            move(0);
          }}
        />
      </label>
      <label>
        Timeline clips
        <select value="" disabled={!results.length} onChange={(e) => choose(e.target.value)}>
          <option value="" disabled>
            {results.length ? 'Select a clip…' : 'No matching clips'}
          </option>
          {results.slice(start, last).map((c) => (
            <option key={c.id} value={'clip:' + c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <div className="sample-nav">
        <button
          onTouchStart={tapAfterDrag}
          aria-label="Previous clips"
          disabled={!start}
          onClick={() => move(start - pageSize)}
        >
          <ChevronLeft size={16} />
        </button>
        <output>{results.length ? start + 1 + '–' + last + ' / ' + results.length : '0'}</output>
        <button
          onTouchStart={tapAfterDrag}
          aria-label="Next clips"
          disabled={last >= results.length}
          onClick={() => move(last)}
        >
          <ChevronRight size={16} />
        </button>
        <button onTouchStart={tapAfterDrag} aria-label="Close clip search" onClick={close}>
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
