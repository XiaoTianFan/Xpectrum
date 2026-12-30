import { sourceChannels } from '../../lib/importAudio';
import { popup } from '../../lib/console/actions';
import { HistoryButtons } from '../EditorHistory';
import { neutralTime } from '../../lib/processors/warp';
import { levelLimits } from '../../lib/analysis/levelOverlay';
import { parameterReset } from '../parameterReset';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, AudioLines, Gauge, Headphones, ChevronDown } from 'lucide-react';
import { useAppStore } from '../../store';
import { coefficients } from '../../lib/processors/eq';
import type { Effect } from '../../lib/processors/model';
import { StemControls } from './Stems';
import { separated, useSeparation } from '../../lib/stems/session';
import { LevelPhase } from './LevelPhase';
import { ColorationControls } from './Coloration';
import type { Texture } from '../../lib/processors/roomTexture';
import { AmbienceControls } from './AmbienceControls';
import { Cleanup } from './Cleanup';
import { neutralColoration } from '../../lib/processors/coloration';
import { Mixing } from './Mixing';
import { Additional } from './Additional';
import { usePreview } from './usePreview';
import { applyEffect } from '../../lib/processors/render';
import { defaultTarget, type Target, type TargetReport } from '../../lib/processors/target';
import { Amount, Slider } from './Controls';
import { GateControls } from './Gate';
import { EQCurve, Equalizer } from './Equalizer';
import { Restoration, Removed, titles } from './Restoration';
import { TimeTools } from './TimeTools';
import {
  Scaling, Orbit, Layers, SlidersVertical, Mic, Blend, RadioTower, ListFilter,
  Trees, Cloud, Speaker, MicVocal,
  Bandage,
  Speech,
  Wind,
  Activity,
  Waves,
  Music2,
  StretchHorizontal,
  AudioWaveform,
  ScissorsLineDashed,
  ChartSpline,
  Scissors,
  FoldHorizontal,
} from 'lucide-react';
import './tools.css';

const SystemControls=lazy(()=>import('./Systems'));
const MicControls=lazy(()=>import('./Microphones'));
const StreamingControls=lazy(()=>import('./Streaming'));

const toolGroups = [
  {
    label: 'Levels and dynamics',
    tools: [
      ['loudness', Gauge],
      ['normalize', Scaling],
      ['clipper', Scissors],
      ['gate', AudioLines],
      ['fade', ChartSpline],
      ['mixing', SlidersVertical],
    ],
  },
  {
    label: 'Cleanup and repair',
    tools: [
      ['denoise', ListFilter],
      ['dehum', Waves],
      ['declick', Activity],
      ['declip', ScissorsLineDashed],
      ['deess', AudioWaveform],
      ['debreath', Speech],
      ['deplosive', Mic],
      ['dewind', Wind],
      ['dereverb', RadioTower],
      ['ambience', Trees],
      ['repair', Bandage],
    ],
  },
  {
    label: 'Pitch, time and coloration',
    tools: [
      ['pitch', Music2],
      ['stretch', StretchHorizontal],
      ['coloration', Blend],
      ['sonify', AudioLines],
    ],
  },
  {
    label: 'Stereo and stems',
    tools: [
      ['image', FoldHorizontal],
      ['phase', Orbit],
      ['stems', Layers],
    ],
  },
  {
    label: 'Listening and emulation',
    tools: [
      ['systems', Speaker],
      ['microphone', MicVocal],
      ['streaming', Cloud],
    ],
  },
] as const;

function TargetControls({ value }: { value: Target }) {
  const change = (patch: Partial<Target>) => useAppStore.getState().setEffect({ ...value, ...patch });
  return (
    <>
      <Slider
        name="Integrated"
        unit="LUFS"
        min={-36}
        max={-5}
        step={0.1}
        neutral={defaultTarget.lufs}
        value={value.lufs}
        change={(lufs) => change({ lufs })}
      />
      <Slider
        name="True peak"
        unit="dBTP"
        {...levelLimits.loudness}
        neutral={defaultTarget.ceiling}
        value={value.ceiling}
        change={(ceiling) => change({ ceiling })}
      />
      <div className="fx-presets" {...parameterReset(() => change({ lufs: defaultTarget.lufs }))}>
        {[-23, -16, -14, -12].map((n) => (
          <button key={n} aria-label={n + ' LUFS'} aria-pressed={value.lufs === n} onClick={() => change({ lufs: n })}>
            {n}
          </button>
        ))}
      </div>
      <p>
        Set a loudness target and peak ceiling. Xpectrum searches for the closest fit and measures the result. Playback
        gain is excluded.
      </p>
    </>
  );
}

function Report({ report, target }: { report: TargetReport; target: Target }) {
  const { before, after, reduction } = report;
  return (
    <div className="fx-report" role="status">
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Before</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>LUFS</th>
            <td>{before.lufs.toFixed(2)}</td>
            <td>{after.lufs.toFixed(2)}</td>
          </tr>
          <tr>
            <th>dBTP</th>
            <td>{before.peak.toFixed(2)}</td>
            <td>{after.peak.toFixed(2)}</td>
          </tr>
        </tbody>
      </table>
      <p>
        {reduction > 0.01 ? 'Max limiting ' + reduction.toFixed(1) + ' dB' : 'Gain only'} ·{' '}
        {report.change > 0 ? '+' : ''}
        {report.change.toFixed(1)} dB gain
      </p>
      {Math.abs(after.lufs - target.lufs) > 0.1 && (
        <p className="fx-caution">
          Target missed by {Math.abs(after.lufs - target.lufs).toFixed(1)} LU. The peak ceiling takes priority.
        </p>
      )}
    </div>
  );
}

export function TrackTools({ close }: { close: () => void }) {
  const audio = useAppStore((s) => s.audioHistory[s.currentHistoryIndex]?.audioBuffer);
  const tools = useAppStore((s) => s.trackTools);
  const { eq, gate, loudness } = tools;
  useSeparation((s) => s.revision);
  const selected = useAppStore((s) => s.selections.length > 0);
  const page = useAppStore((s) => s.processorPanel);
  const processing = useAppStore((s) => s.isProcessing);
  const monitor = useAppStore((s) => s.monitor);
  const { setProcessorPanel, setEffect } = useAppStore.getState();
  const [modal, setModal] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<number>(null);
  const task = useRef<AbortController>(null);
  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => setError(''), [audio, page, tools]);
  const [armedEQ, arm] = useState(false);
  // Keep the EQ audible when undo restores a different set of bands.
  useEffect(() => arm(false), [page, audio]);

  const rate = audio?.sampleRate ?? 48000;
  const effect: Effect = tools[page ?? 'eq'];
  const prepared = monitor?.kind === 'rendered' && monitor.effect === effect ? monitor : null;
  const hasEQ = !!coefficients(eq, rate).length;
  const unchanged = (effect.kind === 'pitch' || effect.kind === 'stretch') && neutralTime(effect);
  const disabled =
    !audio ||
    processing ||
    unchanged ||
    (effect.kind === 'coloration' && neutralColoration(effect)) ||
    ((effect.kind === 'dereverb' || effect.kind === 'dewind') && !effect.reduction) ||
    (effect.kind === 'stems' && !separated(audio, effect.model)) ||
    (page === 'repair' && !selected) ||
    (effect.kind === 'eq' && !hasEQ);
  const auto = usePreview(effect, audio, disabled, !!page || modal || armedEQ);
  const listening = auto.listen;
  const unavailable = !audio || processing;
  const working = progress !== null;
  const report = prepared?.report;
  const title = page ? titles[page] : 'EQ';
  const action =
    page === 'stems' ? 'mix' : page === 'gate' ? 'gate' : page === 'loudness' ? 'loudness' : page ? 'edit' : 'EQ';
  const apply = async (texture?: Texture) => {
    if (task.current) return;
    const controller = (task.current = new AbortController());
    setProgress(0);
    setError('');
    try {
      if (effect.kind === 'ambience') useAppStore.getState().switchRecording(effect.target);
      await applyEffect(effect, controller.signal, (n) => setProgress(Math.round(n * 100)), texture);
      if (!controller.signal.aborted) {
        arm(false);
        setModal(false);
        setProcessorPanel(null);
        close();
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not process this recording.');
    } finally {
      task.current = null;
      setProgress(null);
    }
  };
  function preview() {
    if (!page && !modal && !armedEQ) arm(true);
    auto.toggle();
  }
  const actions = (
    <div className="fx-actions">
      {prepared?.note && <p className="fx-listening">{prepared.note}</p>}
      {prepared?.delivery && !prepared.buffer.streaming && <Removed audio={audio} prepared={prepared} />}
      {prepared && ['repair', 'denoise', 'declick', 'dehum', 'deess', 'debreath', 'deplosive', 'dewind', 'dereverb', 'clipper', 'declip'].includes(page) && (
        <Removed audio={audio} prepared={prepared} />
      )}
      {report && <Report report={report} target={loudness} />}
      {(error || auto.error) && (
        <p role="alert" className="fx-caution">
          {error || auto.error}
        </p>
      )}
      {modal && monitor?.peak > 1 && <p className="fx-caution">Above 0 dBFS · Lower the gain before export.</p>}
      {working ? (
        <div className="fx-buttons">
          <span role="status">Processing · {progress}%</span>
          <button onClick={() => task.current?.abort()}>Cancel</button>
        </div>
      ) : (
        <div className="fx-buttons">
          <button disabled={disabled} aria-pressed={listening} onClick={preview} aria-label={'Preview ' + title}>
            <Headphones size={15} /> Preview
          </button>
          <button className="fx-apply" disabled={disabled || (page === 'debreath' && prepared?.changed?.length === 0)} onClick={() => apply()}>
            Apply {action}
          </button>
        </div>
      )}
      {page !== 'ambience' && listening && !auto.error && (
        <p className="fx-listening">
          {prepared?.removed
            ? 'Difference only · Apply keeps the processed audio.'
            : auto.pending && !prepared
              ? 'Updating preview…' + (auto.percent ? ' ' + auto.percent + '%' : '')
              : prepared?.buffer.streaming
                ? 'Preview on · Rendering full track…'
                : 'Preview on · Apply before exporting.'}
        </p>
      )}
      {!listening && prepared && <p>Toggle Preview during playback to compare.</p>}
    </div>
  );
  if (page && audio)
    return (
      <section className="fx-tools">
        <header>
          <button
            className="fx-icon"
            aria-label="Back to edit tools"
            disabled={processing}
            onClick={() => setProcessorPanel(null)}
          >
            <ArrowLeft size={18} />
          </button>
          <h3>{title}</h3>
          <HistoryButtons />
          <span>{page === 'ambience' ? '' : page === 'repair' || (page === 'fade' && selected) ? 'Selection' : 'Whole track'}</span>
          <button className="fx-icon dock-close" aria-label="Close panel" onClick={close}>
            <ChevronDown size={18} />
          </button>
        </header>
        {effect.kind === 'ambience' ? (
          <AmbienceControls value={effect} apply={apply} working={working} actions={actions} error={error} />
        ) : effect.kind === 'stems' ? (
          <StemControls audio={audio} mix={effect} actions={actions} close={close} />
        ) : effect.kind === 'pitch' || effect.kind === 'stretch' ? (
          <TimeTools value={effect} audio={audio} actions={actions} busy={processing} />
        ) : (
          <>
            <fieldset disabled={processing}>
              {effect.kind === 'phase' || effect.kind === 'normalize' ? (
                <LevelPhase effect={effect} channels={sourceChannels(audio)?audio.sourcePeaks.channels:audio.numberOfChannels} angles={prepared?.angles}/>
              ) : effect.kind === 'coloration' ? (
                <ColorationControls value={effect} rate={rate} />
              ) : effect.kind === 'dewind' || effect.kind === 'dereverb' || effect.kind === 'debreath' ? (
                <Cleanup value={effect} learning={listening && !auto.error} />
              ) : effect.kind==='microphone'? (
                <Suspense fallback={<p>Loading microphone profiles…</p>}>
                  <MicControls value={effect} rate={rate} report={prepared?.hardware} early={!!prepared?.buffer.streaming} progress={auto.pending?auto.percent:undefined}/>
                </Suspense>
              ) : effect.kind==='systems'? (
                <Suspense fallback={<p>Loading sound systems…</p>}>
                  <SystemControls value={effect} rate={rate} mono={audio.numberOfChannels===1} report={prepared?.hardware} early={!!prepared?.buffer.streaming} progress={auto.pending?auto.percent:undefined}/>
                </Suspense>
              ) : effect.kind==='streaming'? (
                <Suspense fallback={<p>Loading streaming presets…</p>}>
                  <StreamingControls value={effect} rate={rate} preview={prepared} pending={auto.pending} percent={auto.percent}/>
                </Suspense>
              ) : effect.kind === 'mixing' ? (
                <Mixing value={effect} rate={rate} mono={audio.numberOfChannels === 1} />
              ) : effect.kind === 'deplosive' ||
              effect.kind === 'deess' ||
              effect.kind === 'clipper' ||
              effect.kind === 'declip' ||
              effect.kind === 'image' ||
              effect.kind === 'fade' ? (
                <Additional effect={effect} mono={audio.numberOfChannels === 1} rate={rate} />
              ) : effect.kind === 'gate' ? (
                <GateControls audio={audio} gate={gate} />
              ) : effect.kind === 'loudness' ? (
                <TargetControls value={loudness} />
              ) : (
                effect.kind !== 'eq' && <Restoration value={effect} audio={audio} toggle={preview} />
              )}
            </fieldset>
            {actions}
          </>
        )}
      </section>
    );
  return (
    <section className="fx-tools">
      <div className="fx-label">Whole track</div>
      <div className="eq-strip">
        <button
          aria-label="Equalizer"
          aria-haspopup="dialog"
          disabled={unavailable}
          onClick={() => {
            arm(true);
            setModal(true);
          }}
        >
          <span>
            Equalizer <ArrowUpRight size={14} />
          </span>
          <EQCurve rate={rate} eq={eq} />
        </button>
        <Amount
          disabled={unavailable}
          value={eq.amount}
          change={(amount) => {
            if (!unavailable) {
              const next = { ...eq, amount };
              arm(true);
              setEffect(next);
            }
          }}
        />
      </div>
      {!modal && (hasEQ || listening || error) && actions}
      {toolGroups.map((group) => (
        <div key={group.label} role="group" aria-label={group.label} className="fx-buttons fx-grid">
          {group.tools.map(([kind, Icon]) => kind === 'sonify' ? (
            <button key={kind} disabled={processing || working} aria-haspopup="dialog"
              onClick={() => { close(); popup('sonify'); }}>
              <Icon size={15} />
              Media to sound
            </button>
          ) : (
            <button key={kind} disabled={unavailable} onClick={() => setProcessorPanel(kind)}>
              <Icon size={15} />
              {titles[kind]}
            </button>
          ))}
        </div>
      ))}
      {audio && modal && <Equalizer eq={eq} rate={rate} close={() => setModal(false)} busy={working} actions={actions} />}
    </section>
  );
}
