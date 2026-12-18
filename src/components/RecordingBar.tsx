import { useEffect, useRef, type CSSProperties } from 'react';
import { Headphones, Layers, X, ListX } from 'lucide-react';
import { useAppStore } from '../store';
import { selectRecording } from '../lib/useAudioPlayback';
import './recordingBar.css';

export function RecordingBar({ metering }: { metering: boolean }) {
  const files = useAppStore(s => s.recordings);
  const active = useAppStore(s => s.activeRecording);
  const comparison = useAppStore(s => s.comparison);
  const processing = useAppStore(s => s.isProcessing);
  const group = useRef<HTMLDivElement>(null);
  const { toggleComparison, clearComparison } = useAppStore.getState();
  useEffect(() => {
    if (files.length < 2) return;
    group.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    const key = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
          event.shiftKey || document.querySelector('dialog[open]') ||
          (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))) return;
      const file = files[Number(event.key) - 1];
      if (!file) return;
      event.preventDefault();
      selectRecording(file.id);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [files]);
  if (files.length < 2) return null;

  const close = () => {
    const state = useAppStore.getState();
    if (state.audioHistory.length > 1 && !window.confirm('Close this recording and discard its edits?')) return;
    state.closeAudioDocument();
  };
  const closeAll = () => {
    if (window.confirm('Close all recordings and discard any unsaved edits?')) useAppStore.getState().closeAll();
  };
  return (
    <div className={'recording-bar' + (metering ? ' with-comparison' : '')}>
      <span title="Listen" className="recording-label">
        <Headphones size={16} aria-hidden="true" /><span>Listen</span>
      </span>
      <div className="recording-choices" ref={group} role="group" aria-label="Listen to a recording">
        {files.map((file, i) => (
          <button key={file.id} style={{ '--track': file.color } as CSSProperties}
            title={file.name + (i < 9 ? ' · ' + (i + 1) : '')} aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
            aria-label={'Listen to ' + file.label + ' · ' + file.name} disabled={processing}
            aria-pressed={file.id === active} onClick={() => selectRecording(file.id)}>
            <b>{file.label}</b><span>{file.name}</span>
          </button>
        ))}
      </div>
      {metering ? (
        <>
          <span title="Overlay meters" className="recording-label compare-label">
            <Layers size={16} aria-hidden="true" /><span>Overlay</span>
          </span>
          <div className="comparison-choices" role="group" aria-label="Overlay meters">
            {files.map(file => (
              <button key={file.id} aria-label={'Compare ' + file.label + ' · ' + file.name}
                style={{ '--track': file.color } as CSSProperties}
                title={file.name + (file.id === active ? ' · Now listening' : ' · Toggle overlay')}
                aria-pressed={file.id === active || comparison.includes(file.id)}
                disabled={processing || file.id === active} onClick={() => toggleComparison(file.id)}>
                {file.label}
              </button>
            ))}
          </div>
          {comparison.length > 0 && <button className="close-recording" title="Clear overlays"
            aria-label="Clear overlays" onClick={clearComparison}><ListX size={18} /></button>}
        </>
      ) : (
        <>
          <button className="close-recording" aria-label="Close current recording" disabled={processing}
            title="Close current recording" onClick={close}><X size={18} /></button>
          <button className="close-recording" aria-label="Close all recordings" disabled={processing}
            title="Close all recordings" onClick={closeAll}><ListX size={18} /></button>
        </>
      )}
    </div>
  );
}
