import { useEffect, useRef, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { useAppStore, type AudioHistoryState } from '../store';
import { normalizedToFrequency } from '../lib/spectrogramView';
import { checkBand, minimumWidth } from '../lib/dsp/bandCut';
import { reduceBand } from '../lib/audioEngine';
import './bandReduction.css';

const defaultBand = (rate: number) => {
  const highHz = Math.min(17300, rate / 2);
  return { lowHz: highHz - 1500, highHz, depthDb: 18 };
};

function initialBand(rate: number) {
  const selection = useAppStore.getState().selections.at(-1);
  if (selection?.type !== 'frequency') return defaultBand(rate);
  const a = Math.round(normalizedToFrequency(selection.startY, rate));
  const b = Math.round(normalizedToFrequency(selection.endY, rate));
  const highHz = Math.max(minimumWidth, a, b);
  return { lowHz: Math.min(a, b, highHz - minimumWidth), highHz, depthDb: 18 };
}

export function BandReduction({ finish }: { finish: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController>(null);
  const current = useAppStore(s => s.audioHistory[s.currentHistoryIndex]);
  const processing = useAppStore(s => s.isProcessing);
  const [band, setBand] = useState(defaultBand(48000));
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const rate = current?.sampleRate ?? 48000;
  const validation = checkBand(band, rate);
  useEffect(() => () => controller.current?.abort(), []);

  const open = () => {
    setBand(initialBand(rate));
    setError('');
    dialog.current?.showModal();
  };

  const close = () => {
    if (controller.current) controller.current.abort();
    else dialog.current?.close();
  };

  const run = async (compare: boolean) => {
    const store = useAppStore.getState();
    if (validation || !current || store.isProcessing || controller.current) return;
    const task = controller.current = new AbortController();
    store.setIsProcessing(true);
    store.setProcessingWarning(null);
    setProgress(0);
    setError('');
    try {
      const analysis = await reduceBand(current.audioBuffer, band, {
        signal: task.signal, update: value => setProgress(Math.round(value * 100)),
      });
      if (task.signal.aborted || store.documentId !== useAppStore.getState().documentId) return;
      const result: AudioHistoryState = {
        ...current, ...analysis, sourceDepth: 24,
        operation: { id: crypto.randomUUID(), type: 'band-cut', createdAt: Date.now(), bandCut: band },
      };
      if (compare) {
        const base = (current.sourceFileName || 'Audio').replace(/\.[^.]+$/, '');
        store.compareCopy({ ...result, sourceFileName: base + ' - reduced.wav' });
      } else store.pushAudioHistory(result, { preserveSelections: true });
      dialog.current?.close();
      finish();
    } catch (err) {
      if (!task.signal.aborted) setError(err instanceof RangeError ? err.message :
        'Could not process this recording. Try a shorter file or close unused recordings.');
    } finally {
      store.setIsProcessing(false);
      controller.current = null;
      setProgress(null);
      if (task.signal.aborted) dialog.current?.close();
    }
  };

  return <>
    <button className="band-open" disabled={!current || processing} onClick={open} aria-haspopup="dialog">
      <SlidersHorizontal size={15} />Reduce frequency band
    </button>
    <dialog ref={dialog} aria-labelledby="band-title" className="band-dialog"
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => { if (event.target === dialog.current && !controller.current) close(); }}>
      <div>
        <header>
          <h2 id="band-title">Reduce frequency band</h2>
          <button aria-label="Close band reduction" onClick={close}><X size={19} /></button>
        </header>
        <p>Attenuate a steady noise across the entire recording{current?.channels === 2 ? ' in both channels' : ''}.
          Musical detail in the same band will also get quieter.</p>
        <fieldset disabled={processing}>
          <div className="band-fields">
            {(['lowHz', 'highHz'] as const).map(key => (
              <label key={key}>{key === 'lowHz' ? 'Low' : 'High'} (Hz)
                <input type="number" min="0" max={rate / 2} step="1" inputMode="numeric"
                  value={Number.isFinite(band[key]) ? band[key] : ''}
                  onChange={event => { setBand({ ...band, [key]: event.target.valueAsNumber }); setError(''); }} />
              </label>
            ))}
          </div>
          <label className="band-depth">
            <span>Reduction</span><output>−{band.depthDb} dB</output>
            <input aria-label="Reduction" type="range" min="1" max="36" step="1" value={band.depthDb}
              onChange={event => { setBand({ ...band, depthDb: event.target.valueAsNumber }); setError(''); }} />
          </label>
        </fieldset>
        {error || validation ? <p role="alert">{error || validation}</p> :
          progress !== null ? <p role="status">Processing · {progress}%</p> :
            <p>Compare copy opens a new track alongside the original. Apply edits this track and can be undone.</p>}
        <div className="band-actions">
          {progress !== null ? <button onClick={close}>Cancel</button> : <>
            <button disabled={!!validation} onClick={() => run(false)}>Apply</button>
            <button className="primary" disabled={!!validation} onClick={() => run(true)}>Compare copy</button>
          </>}
        </div>
      </div>
    </dialog>
  </>;
}
