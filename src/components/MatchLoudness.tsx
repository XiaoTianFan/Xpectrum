import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { AudioLines, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore, type AppState } from '../store';
import { measureLevels, trackLevels } from '../lib/analysis/measureLevels';
import { eligible, matchedDb, planMatch, type MatchSource } from '../lib/loudnessMatch';
import { gainLabel, muteDb } from '../lib/playbackGain';
import { TimeMatch } from './TimeMatch';
import './matchLoudness.css';

function scanInputs(s: AppState) {
  return s.recordings.map(file => {
    const doc = file.parked ?? s;
    return doc.volumeDb === muteDb ? null : doc.audioHistory[doc.currentHistoryIndex].audioBuffer;
  });
}

function sourcesFor(s: AppState): MatchSource[] {
  return s.recordings.map(({ id, parked }) => {
    const doc = parked ?? s;
    const audio = doc.audioHistory[doc.currentHistoryIndex].audioBuffer;
    return { id, audio, manual: doc.volumeDb, level: trackLevels.get(audio) };
  });
}

export function MatchLoudness() {
  const open = useAppStore(s => s.matchDialogOpen);
  const reference = useAppStore(s => s.loudnessMatch?.reference ?? s.alignment?.reference);
  const label = useAppStore(s => reference === undefined ? '' : s.recordings.find(r => r.id === reference)?.label);
  const busy = useAppStore(s => s.isProcessing);
  const enabled = reference !== undefined;
  return <>
    <button type="button" className="match-trigger" aria-label="Match recordings" aria-pressed={enabled}
      aria-description={enabled ? 'Matched to recording ' + label : undefined}
      aria-haspopup="dialog" disabled={busy} onClick={() => useAppStore.getState().setMatchDialogOpen(true)}
      title={enabled ? 'Matching enabled · '+label : 'Match playback loudness and time'}>
      <AudioLines size={16} aria-hidden="true"/><span>{enabled ? 'Ref ' + label : 'Match'}</span>
    </button>
    {(open || enabled) && <MatchSession open={open} />}
  </>;
}

// Remain mounted while matching, even with the dialog closed. Switching
// takes only moves the active history, so it never restarts a running scan.
function MatchSession({ open }: { open: boolean }) {
  const buffers = useAppStore(useShallow(scanInputs));
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError(false);
    setProgress(0);
    const update = (fraction: number) => setProgress(Math.min(99, Math.floor(fraction * 100)));
    void measureLevels(buffers.filter(Boolean), signal, update).then(() => {
      if (signal.aborted) return;
      setProgress(100);
      const state = useAppStore.getState();
      const match = state.loudnessMatch;
      if (!match) return;
      // An edit or close can commit between the last worker message and effect cleanup.
      const current = scanInputs(state);
      if (current.length !== buffers.length || current.some((pcm, i) => pcm !== buffers[i])) return;
      const next = planMatch(sourcesFor(state), match.reference, match);
      state.setLoudnessMatch(next);
      if (!next) state.setProcessingWarning('Loudness matching stopped. Choose a measurable reference and at least one other take.');
    }).catch(() => {
      if (signal.aborted) return;
      setError(true);
      const state = useAppStore.getState();
      if (state.loudnessMatch) {
        state.setLoudnessMatch(null);
        state.setProcessingWarning('Could not measure loudness. Manual gains restored.');
      }
    });
    return () => controller.abort();
  }, [buffers]);
  return open ? <MatchDialog progress={progress} error={error} /> : null;
}

function MatchDialog({ progress, error }: { progress: number; error: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const files = useAppStore(s => s.recordings);
  const match = useAppStore(s => s.loudnessMatch);
  const state = useAppStore.getState();
  const [timing,setTiming]=useState(false);
  const [choice, setChoice] = useState(match?.reference ?? state.activeRecording);
  const sources = sourcesFor(state);
  const ready = progress === 100 && !error;
  const valid = sources.filter(eligible);
  const reference = ready && !valid.some(t => t.id === choice) ? valid[0]?.id : choice;
  const label = files.find(file => file.id === reference)?.label;
  const plan = ready ? planMatch(sources, reference, match) : null;
  const same = !!match && match.reference === reference;
  useEffect(() => { dialog.current.showModal(); }, []);
  function close() { dialog.current.close(); }
  return <dialog ref={dialog} aria-labelledby="match-title" className="match-dialog"
    onClose={() => state.setMatchDialogOpen(false)} onClick={e => { if (e.target === dialog.current) close(); }}>
    <div>
      <header>
        <h2 id="match-title">Match recordings</h2>
        <button aria-label="Close matching" onClick={close}><X size={18}/></button>
      </header>
      <div className="match-views">
        <button aria-pressed={!timing} onClick={()=>setTiming(false)}>Loudness</button>
        <button aria-pressed={timing} onClick={()=>setTiming(true)}>Time alignment</button>
      </div>
      {timing?<TimeMatch close={close}/>:<>
      <p>Pick a reference. Its integrated LUFS and manual playback gain set the target for all takes.</p>
      <div className="match-columns"><span>Reference</span><span>LUFS</span><span>Matched gain</span></div>
      <div className="match-list" role="radiogroup" aria-label="Reference recording">
        {files.map((file, i) => {
          const source = sources[i];
          const level = source.level;
          const usable = eligible(source);
          const checked = file.id === reference;
          const excluded = source.manual === muteDb || (!!level && !usable);
          const reason = source.manual === muteDb ? 'Muted' : source.audio.duration < .4 ? 'Too short' : 'Below gate';
          return <label key={file.id} data-selected={checked && (usable || !ready)}
            style={{ '--track': file.color } as CSSProperties}>
            <span className="match-file">
              <input type="radio" name="match-reference" disabled={excluded} checked={checked}
                aria-label={'Reference ' + file.label + ' · ' + file.name} onChange={() => setChoice(file.id)} />
              <b>{file.label}</b><span title={file.name}>{file.name}</span>
            </span>
            <span>{Number.isFinite(level?.lufs) ? level.lufs.toFixed(1) : level || excluded ? '—' : '…'}</span>
            <span>{excluded ? reason : plan
              ? gainLabel(matchedDb(plan, file.id, source.audio, source.manual)) : '—'}</span>
          </label>;
        })}
      </div>
      <div className="match-status" role="status">
        {error ? 'Could not measure loudness. Close and try again.' :
          !ready ? 'Measuring integrated loudness… ' + progress + '%' :
          !plan ? valid.length < 2 ? 'Two unmuted recordings above the loudness gate are needed (at least 400 ms each).'
            : 'These levels are too far apart for the playback gain range.' :
          <>
            <strong>{plan.muted ? 'Muted' : (plan.target + plan.trim).toFixed(1) + ' LUFS'}</strong>
            <span>Reference {label} · {plan.gains.size} takes</span>
            {plan.reduction > 0 && <p>All gains lowered by {plan.reduction.toFixed(1)} dB to stay within 0 dBFS and +12 dB gain.</p>}
          </>}
      </div>
      {ready && valid.length < files.length && <p>Muted, silent and short takes keep their manual gains.</p>}
      <p>Playback only. The slider adjusts matched takes together. Turn matching off to restore manual gains.</p>
      <div className="match-actions">
        <button className="utility-button" onClick={() => {
          if (match) state.setLoudnessMatch(null);
          close();
        }}>{match ? 'Turn off' : 'Cancel'}</button>
        <button className="utility-button primary" disabled={!plan} onClick={() => {
          state.setLoudnessMatch(plan);
          close();
        }}>{same ? 'Done' : label ? 'Match to ' + label : 'Match'}</button>
      </div>
      </>}
    </div>
  </dialog>;
}
