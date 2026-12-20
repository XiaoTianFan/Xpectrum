import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import { useAppStore, type SelectionArea } from '../store';
import { defaultSimilarity, matchLimit, shiftedRegion, type Match } from '../lib/similarity';
import { HistoryButtons } from './EditorHistory';
import { Slider } from './processors/Controls';
import { parameterReset } from './parameterReset';

export const useCandidates = create(() => ({ matches: [] as SelectionArea[] }));
export function FindSimilar({ close }: { close: () => void }) {
  const audio = useAppStore((s) => s.audioHistory[s.currentHistoryIndex]);
  const spectrum = audio?.spectrogram;
  const selections = useAppStore((s) => s.selections);
  const inverted = useAppStore((s) => s.selectionInverted);
  const busy = useAppStore((s) => s.isProcessing);
  const options = useAppStore((s) => s.similarity);
  const { setSimilarity, setFindingSimilar, setRegions } = useAppStore.getState();
  const seed = selections.at(-1);
  const [result, setResult] = useState<{
    spectrum: typeof spectrum;
    selections: SelectionArea[];
    all: boolean;
    hits: Match[];
  }>(null);
  const [status, setStatus] = useState('Searching…');
  const [preview, show] = useState(true);
  const all = options.allBands;
  useEffect(() => {
    if (!seed || !spectrum) {
      setFindingSimilar(false);
      return;
    }
    setStatus('Searching…');
    const worker = new Worker(new URL('../lib/similar.worker.ts', import.meta.url), { type: 'module' });
    let i = 0;
    worker.onerror = () => {
      setStatus('Search failed. Try a shorter selection.');
      worker.terminate();
    };
    worker.onmessage = ({ data }) => {
      if (data.next) {
        const levels = spectrum.tiles[i++].levels;
        if (i % 8 === 0) setStatus('Searching… ' + Math.round((i / spectrum.tiles.length) * 95) + '%');
        worker.postMessage({ levels, last: i === spectrum.tiles.length });
        return;
      }
      worker.terminate();
      if (data.error) setStatus(data.error);
      else setResult({ hits: data.hits, spectrum, selections, all });
    };
    worker.postMessage({
      samples: audio.audioBuffer.length,
      frames: spectrum.frames,
      channels: spectrum.channels,
      selections,
      allBands: all,
    });
    return () => worker.terminate();
  }, [audio, spectrum, selections, all, seed, setFindingSimilar]);
  const hits =
    result?.spectrum === spectrum && result?.selections === selections && result.all === all ? result.hits : null;
  const matches = useMemo(
    () =>
      hits
        ?.filter((hit) => hit.score >= options.threshold)
        .map((hit, i) => shiftedRegion(seed, hit, 'candidate-' + i)) ?? [],
    [seed, hits, options.threshold],
  );
  useEffect(() => {
    if (preview) useCandidates.setState({ matches });
    return () => useCandidates.setState({ matches: [] });
  }, [matches, preview]);
  const back = () => setFindingSimilar(false);
  const apply = () => {
    if (!matches.length || selections !== useAppStore.getState().selections) return;
    setRegions([...selections, ...matches.map((m) => ({ ...m, id: crypto.randomUUID() }))]);
    back();
    close();
  };
  return (
    <section className="fx-tools">
      <header>
        <button className="fx-icon" aria-label="Back to edit tools" onClick={back}>
          <ArrowLeft size={18} />
        </button>
        <h3>Find Similar</h3>
        <HistoryButtons />
        <button
          className="fx-icon dock-close"
          aria-label="Close panel"
          onClick={() => {
            back();
            close();
          }}
        >
          <ChevronDown size={18} />
        </button>
      </header>
      <p>
        {selections.length > 1 ? 'Using the most recently drawn region. ' : ''}Search the entire recording for a similar
        spectral pattern.
      </p>
      {seed && seed.type !== 'time' && seed.type !== 'frequency' && (
        <div className="fx-segment" {...parameterReset(() => setSimilarity({ ...options, allBands: true }))}>
          <button aria-pressed={!all} onClick={() => setSimilarity({ ...options, allBands: false })}>
            Same band
          </button>
          <button aria-pressed={all} onClick={() => setSimilarity({ ...options, allBands: true })}>
            All bands
          </button>
        </div>
      )}
      <Slider
        name="Similarity"
        value={options.threshold}
        min={0}
        max={100}
        neutral={defaultSimilarity.threshold}
        unit="%"
        change={(threshold) => setSimilarity({ ...options, threshold })}
      />
      <div className="similar-results" role="status">
        {!hits
          ? status
          : matches.length
            ? (matches.length === matchLimit ? 'Top ' : '') +
              matches.length +
              ' ' +
              (matches.length === 1 ? 'match' : 'matches') +
              ' · Best ' +
              hits[0].score.toFixed(2) +
              '%'
            : hits.length
              ? 'No matches at this threshold. Best ' + hits[0].score.toFixed(2) + '%.'
              : 'No similar regions found. Try a different selection.'}
      </div>
      {inverted && <p>Matches extend the drawn regions before inversion.</p>}
      <div className="fx-buttons">
        <button aria-pressed={preview} onClick={() => show(!preview)}>
          Preview
        </button>
        <button className="fx-apply" disabled={!matches.length || busy} onClick={apply}>
          Add matches
        </button>
      </div>
    </section>
  );
}
