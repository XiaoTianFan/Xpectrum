import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Headphones, Shuffle } from 'lucide-react';
import { useAppStore } from '../../store';
import { selectRecording } from '../../lib/useAudioPlayback';
import {
  defaultMatch as defaults,
  matchDocument,
  matchMix,
  motion,
  prepareTexture,
  sourceTimes,
  type AmbienceMatch,
} from '../../lib/processors/ambienceMatch';
import type { Rendered } from '../../lib/processors/model';
import { renderAmbience, analyzeEffect } from '../../lib/processors/render';
import type { Texture } from '../../lib/processors/roomTexture';
import { parameterReset } from '../parameterReset';
import { Choice, Slider } from './Controls';

function Profile({ bed, v, rate }: { bed: Texture; v: AmbienceMatch; rate: number }) {
  const depth = motion(v);
  const db = (a: number, b: number) => 10 * Math.log10(Math.max(1e-16, a * (1 - depth) + b * depth)) + v.gain;
  const level = db(bed.rms ** 2, bed.dynamicRms ** 2);
  const values = Array.from(bed.profile, (x, i) => db(x, bed.dynamicProfile[i]));
  const top = Math.ceil(level / 10) * 10;
  const points = values
    .map((x, i) => [24 + ((i + 0.5) * 226) / values.length, 6 + Math.max(0, Math.min(60, top - x))].join(','))
    .join(' ');
  return (
    <figure className="room-profile">
      <figcaption>
        <span>Learned · {bed.seconds.toFixed(2)} s</span>
        <span>{level.toFixed(1)} dBFS RMS</span>
      </figcaption>
      <svg viewBox="0 0 258 84" role="img" aria-label="Estimated ambience spectrum at the selected gain">
        {[0, 30, 60].map((t) => (
          <g key={t}>
            <text x={20} y={9 + t} textAnchor="end">
              {top - t}
            </text>
            <path d={'M24 ' + (6 + t) + ' H250'} stroke="#ddd9d2" />
          </g>
        ))}
        <polygon points={'24,66 ' + points + ' 250,66'} fill="currentColor" opacity=".15" />
        <polyline points={points} stroke="currentColor" fill="none" strokeWidth={1.5} />
        <text x="24" y="80">
          20 Hz
        </text>
        <text x={24 + (226 * Math.log(50)) / Math.log(rate / 40)} textAnchor="middle" y="80">
          1 kHz
        </text>
        <text x="250" textAnchor="end" y="80">
          {Number((rate / 2000).toFixed(2))} kHz
        </text>
      </svg>
    </figure>
  );
}

function useBackground(v: AmbienceMatch) {
  const source = useAppStore((s) => {
    const doc = matchDocument(s, v.source);
    return doc?.audioHistory[doc.currentHistoryIndex]?.audioBuffer;
  });
  const dest = useAppStore((s) => {
    const doc = matchDocument(s, v.target);
    return doc?.audioHistory[doc.currentHistoryIndex]?.audioBuffer;
  });
  const selections = useAppStore((s) => matchDocument(s, v.source)?.selections);
  const inverted = useAppStore((s) => matchDocument(s, v.source)?.selectionInverted);
  const scope = v.selection ? selections : null;
  const invert = v.selection && inverted;
  const sampleRate = dest?.sampleRate,
    numberOfChannels = dest?.numberOfChannels;
  const sameFile = v.source === v.target;
  const job = useMemo(() => {
    if (!source || !sampleRate || !numberOfChannels || sameFile) return;
    const times = sourceTimes(source.length, scope, invert);
    return { source, dest: { sampleRate, numberOfChannels }, times, threshold: v.threshold };
  }, [source, sampleRate, numberOfChannels, scope, invert, sameFile, v.threshold]);
  const [state, set] = useState<{ job: typeof job; bed?: Texture; percent?: number; error?: string }>();
  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const bed = await prepareTexture(job.source, job.times, job.threshold, job.dest, {
          signal,
          update: (n) => {
            if (!signal.aborted) set({ job, percent: Math.floor(n * 100) });
          },
        });
        if (!signal.aborted) set({ job, bed });
      } catch (error) {
        if (!signal.aborted) set({ job, error: error instanceof Error ? error.message : 'Could not learn ambience.' });
      }
    }, 85);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [job]);
  return { dest, hasSelection: !!selections?.length, ...(job && state?.job === job ? state : {}) };
}

export function AmbienceControls({
  value: v,
  apply,
  working,
  actions,
  error,
}: {
  value: AmbienceMatch;
  apply: (bed: Texture) => Promise<void>;
  working: boolean;
  actions: ReactNode;
  error: string;
}) {
  const files = useAppStore((s) => s.recordings);
  const active = useAppStore((s) => s.activeRecording);
  const busy = useAppStore((s) => s.isProcessing);
  const { dest, hasSelection, bed, percent, error: problem } = useBackground(v);
  const [audition, listen] = useState<'original' | 'mix' | 'solo'>('mix');
  const { setEffect, setMonitor } = useAppStore.getState();
  const source = files.find((f) => f.id === v.source),
    target = files.find((f) => f.id === v.target);
  const edit = (patch: Partial<AmbienceMatch>) => setEffect({ ...v, ...patch });
  const preview = useMemo(() => {
    if (!dest || !bed) return;
    const mix = matchMix(dest, bed, v);
    return { buffer: mix.preview(), difference: mix.preview(true) };
  }, [bed, dest, v]);
  // A seekable mix is available immediately. After controls settle, fill
  // the waveform, peak count and spectrogram with the exact Apply samples.
  const [full, finish] = useState<{ preview: typeof preview; rendered: Rendered }>();
  useEffect(() => finish(undefined), [preview]);
  const rendered = full?.preview === preview ? full?.rendered : null;
  const hearing = active === v.target && !!preview && audition === 'mix' && !busy;
  useEffect(() => {
    if (!hearing || rendered?.spectrum) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const mix = rendered ?? (await renderAmbience(bed, { audio: dest, effect: v }, { signal, update: () => {} }));
        if (signal.aborted) return;
        const now = useAppStore.getState();
        if (!rendered) finish({ preview, rendered: mix });
        const analysis = await analyzeEffect(
          mix,
          { signal, update: () => {} },
          now.audioHistory[now.currentHistoryIndex],
        );
        if (!signal.aborted) finish({ preview, rendered: { ...mix, spectrum: analysis.spectrogram } });
      } catch {
        // Keep the page reader audible if the full display cannot be prepared.
        // Apply repeats the required work and reports any render failure.
      }
    }, 190);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [hearing, preview, bed, dest, v]);
  useLayoutEffect(() => {
    if (active !== v.target || !preview || busy) return;
    if (useAppStore.getState().processorPanel !== 'ambience') return;
    const m: Rendered = {
      kind: 'rendered',
      effect: v,
      ...preview,
      peak: 0,
      ...(audition === 'mix' && rendered),
      listen: audition !== 'original',
      removed: audition === 'solo',
    };
    setMonitor(m);
    return () => {
      if (useAppStore.getState().monitor === m) setMonitor(null);
    };
  }, [active, preview, rendered, audition, busy, v, setMonitor]);
  if (files.length < 2)
    return (
      <p>
        Open another recording to add this background to a different file. Select quiet time in the source to learn just
        that passage.
      </p>
    );
  const options = files.map((f) => [f.id, f.label + ' · ' + f.name] as [number, string]);
  const choose = (id: number, from: boolean) => {
    const a = from ? id : id === v.source ? v.target : v.source;
    const b = !from ? id : id === v.target ? v.source : v.target;
    const doc = matchDocument(useAppStore.getState(), a);
    edit({ source: a, target: b, selection: a === v.source ? v.selection : !!doc?.selections.length });
    if (active === (from ? v.source : v.target)) selectRecording(id);
  };
  const scope = (selection: boolean) => edit({ selection });
  const mode = (mode: AmbienceMatch['mode']) => edit({ mode });
  return (
    <>
      <fieldset disabled={busy}>
        <div className="room-pair">
          <span>Learn from</span>
          <Choice
            name="Ambience source"
            value={v.source}
            neutral={files[0].id}
            options={options}
            change={(id) => choose(id, true)}
          />
          <span>Add to</span>
          <Choice
            name="Ambience destination"
            value={v.target}
            neutral={files[1].id}
            options={options}
            change={(id) => choose(id, false)}
          />
        </div>
        <div className="fx-segment" role="group" aria-label="Learn from source" {...parameterReset(() => scope(false))}>
          <button aria-pressed={!v.selection} onClick={() => scope(false)}>
            Whole source
          </button>
          <button disabled={!hasSelection} aria-pressed={v.selection} onClick={() => scope(true)}>
            Selected time
          </button>
        </div>
        <div className="fx-buttons" role="group" aria-label="Compare ambience">
          {[source, target].map(
            (file, i) =>
              file && (
                <button key={file.id} aria-pressed={active === file.id} onClick={() => selectRecording(file.id)}>
                  <Headphones size={14} />
                  {i ? 'Destination' : 'Source'} <strong style={{ color: file.color }}>{file.label}</strong>
                </button>
              ),
          )}
        </div>
        <Slider
          name="Ambience threshold"
          min={-95}
          max={0}
          unit="dBFS"
          value={v.threshold}
          neutral={defaults.threshold}
          change={(threshold) => edit({ threshold })}
        />
        {bed ? (
          <Profile v={v} bed={bed} rate={dest.sampleRate} />
        ) : problem ? (
          <p className="fx-caution" role="alert">
            {problem}
          </p>
        ) : !source || !target ? (
          <p>Choose a source and a different destination.</p>
        ) : (
          <p role="status">Learning background… {percent ? percent + '%' : ''}</p>
        )}
        <div
          className="fx-segment"
          role="group"
          aria-label="Ambience type"
          {...parameterReset(() => mode(defaults.mode))}
        >
          <button aria-pressed={v.mode === 'static'} onClick={() => mode('static')}>
            Static
          </button>
          <button aria-pressed={v.mode === 'dynamic'} onClick={() => mode('dynamic')}>
            Dynamic
          </button>
        </div>
        {v.mode === 'dynamic' && (
          <>
            <Slider
              name="Movement"
              min={0}
              max={100}
              unit="%"
              value={v.movement}
              neutral={defaults.movement}
              change={(movement) => edit({ movement })}
            />
            <Slider
              name="Randomness"
              min={0}
              max={100}
              unit="%"
              value={v.randomness}
              neutral={defaults.randomness}
              disabled={!v.movement}
              change={(randomness) => edit({ randomness })}
            />
            <div className="fx-buttons">
              <button onClick={() => edit({ seed: v.seed + 1 })} {...parameterReset(() => edit({ seed: 1 }))}>
                <Shuffle size={14} />
                New variation
              </button>
            </div>
          </>
        )}
        <Slider
          name="Ambience gain"
          min={-48}
          max={24}
          step={0.5}
          unit="dB"
          value={v.gain}
          neutral={defaults.gain}
          change={(gain) => edit({ gain })}
        />
        <div className="fx-label">Preview {target?.label}</div>
        <div className="fx-segment" role="group" aria-label="Preview ambience" {...parameterReset(() => listen('mix'))}>
          {(['original', 'mix', 'solo'] as const).map((key, i) => (
            <button
              key={key}
              disabled={!preview}
              aria-pressed={active === v.target && key === audition}
              onClick={() => {
                listen(key);
                selectRecording(v.target);
              }}
            >
              {['Original', 'Mix', 'Ambience'][i]}
            </button>
          ))}
        </div>
        <p>
          Choose a quiet passage in {source?.label}. Louder sounds are excluded. Apply adds the mix to {target?.label}{' '}
          and leaves {source?.label} unchanged.
        </p>
      </fieldset>
      {working ? (
        actions
      ) : (
        <div className="fx-buttons">
          <button className="fx-apply" disabled={busy || !bed || !dest} onClick={() => apply(bed)}>
            Apply to {target?.label}
          </button>
        </div>
      )}
      {error && (
        <p className="fx-caution" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
