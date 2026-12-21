import { GitMerge, RefreshCw } from 'lucide-react';
import { useMemo, type CSSProperties } from 'react';
import { useAppStore } from '../../store';
import { editOutput, liveRevision } from '../../lib/console/actions';
import { mixRate } from '../../lib/console/transport';
import { editedSource, printFor } from '../../lib/console/model';
import { change, useConsole } from '../../lib/console/session';

export function OutputTabs() {
  const tracks = useConsole((s) => s.project.tracks);
  const lib = useConsole((s) => s.library);
  const disabled = useAppStore((s) => s.isProcessing) || !lib.size;
  return (
    <>
      {tracks.map((t) =>
        t.kind !== 'audio' && !printFor(t, lib) ? (
          <button
            key={t.id}
            title={'Open ' + t.name + ' in Editor'}
            aria-label={'Edit ' + t.name}
            className="output-tab"
            style={{ '--track': t.color } as CSSProperties}
            disabled={disabled}
            onClick={() => editOutput(t.id)}
          >
            <GitMerge size={14} />
            <span>{t.name}</span>
          </button>
        ) : null,
      )}
    </>
  );
}
export function OutputStatus() {
  const id = useAppStore((s) => s.activeRecording);
  const disabled = useAppStore((s) => s.isProcessing);
  const lib = useConsole((s) => s.library);
  const project = useConsole((s) => s.project);
  const item = lib.get(id);
  const rate = mixRate();
  const revision = useMemo(() => item?.print && liveRevision(item.print.track), [item, project, lib, rate]);
  if (!item?.print) return null;
  const t = project.tracks.find((t) => t.id === item.print.track);
  if (!t) return null;
  const hasEdit = item.print.edited || item.version !== item.print.base;
  const active = !!editedSource(t, lib);
  const stale = item.print.revision !== revision;
  return (
    <div className="print-status">
      <GitMerge size={15} />
      <span>
        <strong>{t.name}</strong> ·{' '}
        {active ? 'Edited audio feeds Console' : hasEdit ? 'Console uses live mix' : 'Live mix snapshot'}
        {stale ? ' · Mix changed' : ''}
      </span>
      {hasEdit && (
        <button disabled={disabled} onClick={() => change(t.id, { live: active }, 'Switch mix source')}>
          {active ? 'Use live mix' : 'Use edit'}
        </button>
      )}
      <button disabled={disabled} onClick={() => editOutput(t.id, true)} title="Render current live mix">
        <RefreshCw size={13} />
        Refresh
      </button>
    </div>
  );
}
