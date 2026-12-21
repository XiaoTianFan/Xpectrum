import { mapTime } from '../../lib/processors/warp';
import { playbackRegions, timelineMode } from '../../lib/dsp/audition';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Mic, MonitorSpeaker, RotateCcw, Snowflake, SlidersHorizontal, Square, X } from 'lucide-react';
import { useAppStore } from '../../store';
import { observePlayback, playbackSource } from '../../lib/useAudioPlayback';
import { PlaybackLoop } from '../../lib/dsp/playbackLoop';
import { meterSources } from '../../lib/metering/comparison';
import { MeterEngine } from '../../lib/metering/engine';
import { canShareAudio, canUseMicrophone, CaptureStatus, LiveKind, startCapture } from '../../lib/metering/live';
import { layoutKey, readLayout } from '../../lib/metering/layout';
import { readSettings, settingsKey, type Settings } from '../../lib/metering/settings';
import type { MeterId } from '../../lib/metering/catalog';
import { MeterGrid } from './MeterGrid';
import { Configure } from './Configure';
import { Waterfall } from './charts';
import { closeSource, navigate, onConsole, useStudio } from '../../lib/console/actions';
import { useConsole, setSession } from '../../lib/console/session';
import { listenToConsole, useTransport } from '../../lib/console/transport';
import './metering.css';

function LiveSource({ engine, setRate, thaw }: { engine: MeterEngine; setRate: (rate: number) => void; thaw: () => void }) {
  const [live, setLive] = useState<CaptureStatus>(null);
  const stop = useRef<() => void>(null);
  const share = canShareAudio();
  const mic = canUseMicrophone();
  const begin = (kind: LiveKind) => {
    stop.current?.();
    thaw();
    stop.current = startCapture(kind, engine, status => {
      setLive(status);
      if (status?.rate) setRate(status.rate);
    });
  };
  useEffect(() => () => stop.current?.(), []);
  if (live && !live.error) {
    const LabelIcon = live.kind === 'system' ? MonitorSpeaker : Mic;
    return (
      <div className="meter-source">
        <LabelIcon size={21} />
        <div className="meter-file" role="status">
          <strong>{live.kind === 'system' ? 'Shared audio' : 'Microphone'}</strong>
          <span>{!live.rate ? 'Connecting…' : live.muted ? 'Input muted' : 'Live · ' + live.rate / 1000 + ' kHz'}</span>
        </div>
        <button className="utility-button stop-input" onClick={() => stop.current?.()}>
          <Square size={13} fill="currentColor" />{live.rate ? 'Stop' : 'Cancel'}
        </button>
      </div>
    );
  }
  return (
    <div className="meter-source live-choice">
      {share && <button className="utility-button primary" onClick={() => begin('system')}>
        <MonitorSpeaker size={17} />Share audio
      </button>}
      {mic && <button className={'utility-button' + (!share ? ' primary' : '')} onClick={() => begin('microphone')}>
        <Mic size={16} />Microphone
      </button>}
      <span className="source-hint" role={live?.error ? 'alert' : undefined}>
        {live?.error || (share
          ? 'Choose a tab or screen and enable audio sharing.'
          : !window.isSecureContext
            ? 'Live input needs HTTPS. Open a recording to analyze it here.'
            : 'This browser can’t share system audio. ' + (mic ? 'Use the microphone or open a file.' : 'Open a file.'))}
      </span>
    </div>
  );
}

export default function Metering({ active }: { active: boolean }) {
  const consoleMode=useStudio(onConsole);
  const chosen=useConsole(s=>s.listen);
  const tracks=useConsole(s=>s.project.tracks);
  const consoleRate=useTransport(s=>s.rate);
  const recording=useTransport(s=>s.recording);
  const [inputIndex,pickInput]=useState(-1);
  const selectedInput=recording?.targets[inputIndex];
  useEffect(()=>{if(!recording)pickInput(-1);},[recording]);
  const selected = useAppStore(state => state.audioHistory[state.currentHistoryIndex]);
  const file=consoleMode?undefined:selected;
  const recordings = useAppStore(state => state.recordings);
  const comparison = useAppStore(state => state.comparison);
  const match=useAppStore(s=>s.alignmentPreview ?? s.alignment);
  const sources = useMemo(() => meterSources(recordings, comparison, file, match), [recordings, comparison, file, match]);
  const processing = useAppStore(state => state.isProcessing);
  const [preferences, setPreferences] = useState(readSettings);
  const [engine] = useState(() => new MeterEngine(preferences));
  const [liveRate, setLiveRate] = useState(48000);
  const [configuring, setConfiguring] = useState(false);
  const [layout, setLayout] = useState(readLayout);
  const [stored, setStored] = useState(true);
  const [reset, setReset] = useState(false);
  const [frozen, setFrozen] = useState<{ waterfall?: Waterfall }>(null);
  const [preview, setPreview] = useState(0);
  const previewTimer = useRef<number>(undefined);
  const pausedAt = useAppStore(state => !state.isPlaying && active && sources ? state.playheadProgress : null);
  const audition = useAppStore(timelineMode);
  const gainEdges = useAppStore(state => state.audition && state.previewGainEdges ? state.hardness : undefined);
  const ranges = useAppStore(state => state.audition || state.isLooping ? playbackRegions(state) : null);
  const repeat = useAppStore(state => state.isLooping);
  // Keep the small circular image across view switches while paused. The
  // large display canvases are released whenever the grid is unmounted.
  const keepWaterfall = !layout.hidden.includes('waterfall') && (active || !!file);
  const waterfall = useMemo(() => keepWaterfall ? new Waterfall() : undefined, [keepWaterfall]);

  const freeze = (enabled: boolean) => {
    engine.setFrozen(enabled);
    setFrozen(enabled ? { waterfall: waterfall?.snapshot() } : null);
  };
  useEffect(() => {
    engine.setFrozen(false);
    setFrozen(null);
  }, [file, sources, engine, active, chosen, selectedInput]);
  // During inspection the displayed waterfall is a copy. Feed the live
  // ring so resuming never paints one column over the entire frozen time.
  useEffect(() => {
    if (frozen && waterfall) return engine.observe(frame => waterfall.add(frame));
  }, [frozen, waterfall, engine]);

  useEffect(() => () => engine.dispose(), [engine]);
  useEffect(() => {
    try {
      localStorage.setItem(layoutKey, JSON.stringify(layout));
    } catch {
      setStored(false);
    }
  }, [layout]);
  const enabled = useMemo(() => {
    const ids = layout.order.filter(id => !layout.hidden.includes(id));
    // Continue requested session measurements during playback in the
    // editor, while dropping canvas work and instantaneous-only meters.
    return active ? ids : file || consoleMode ? ids.filter(id => {
      const option = preferences[id];
      return ['loudness', 'history', 'truePeak', 'dynamics'].includes(id) ||
        ('cumulative' in option && option.cumulative === 'on');
    }) : [];
  }, [layout, active, file, preferences, consoleMode]);
  const watchConsole = consoleMode && enabled.length > 0;
  useEffect(() => {
    engine.configure(enabled, !active);
    if (!file && !active && !consoleMode) engine.reset();
    if (!active) setConfiguring(false);
  }, [enabled, engine, active, file, consoleMode]);
  useEffect(() => {
    if (consoleMode) {
      engine.setComparison(undefined);
      if (watchConsole) return listenToConsole(engine, selectedInput?.map);
      return;
    }
    engine.setComparison(sources);
    if (!file) return;
    return observePlayback((pcm, from, to, source) => {
      if (pcm === file.audioBuffer) engine.play(source, from, to);
    });
  }, [engine, file, sources, consoleMode, chosen, selectedInput, watchConsole]);
  useEffect(() => {
    if (pausedAt === null) {
      setPreview(0);
      return;
    }
    // Debounce scrubbing and rapid multi-selects. Only the settled position
    // needs analysis, and active playback supplies its own clock.
    let cancelled = false;
    previewTimer.current = window.setTimeout(async () => {
      const pcm = sources.primary.audio;
      const source = playbackSource(pcm);
      if (source instanceof PlaybackLoop) await source.prepare();
      const state = useAppStore.getState();
      if (cancelled || state.isPlaying || state.audioHistory[state.currentHistoryIndex] !== file) return;
      const seconds = mapTime(match?.offsets[state.activeRecording]?.map, file.duration * pausedAt / 100);
      setPreview(engine.previewComparison(source, Math.round(pcm.sampleRate * seconds)));
    }, 130);
    return () => { cancelled = true; window.clearTimeout(previewTimer.current); };
  }, [engine, file, sources, pausedAt, audition, gainEdges, ranges, repeat]);
  useEffect(() => {
    if (!reset) return;
    const timer = window.setTimeout(() => setReset(false), 900);
    return () => window.clearTimeout(timer);
  }, [reset]);

  if (!active) return null;
  const apply = (id: MeterId, next: Settings) => {
    if (preferences[id] === next[id]) return;
    engine.setSettings(id, next);
    setPreferences(next);
    try {
      localStorage.setItem(settingsKey, JSON.stringify(next));
    } catch {
      setStored(false);
    }
  };

  return (
    <main aria-label="Meters" className="metering">
      <div className="meter-tools">
        {consoleMode ? <div className="meter-source console-listen">
          <AudioLines size={20}/>
          <select aria-label="Console meter source" value={selectedInput?'input/'+inputIndex:chosen} onChange={e=>{
            if(e.target.value.startsWith('input/'))pickInput(+e.target.value.slice(6));
            else{pickInput(-1);setSession({listen:e.target.value});}
          }}>
            {recording?.targets.map((v,i)=><option key={i} value={'input/'+i}>Input · {v.name}</option>)}
            {tracks.map(t=><option value={t.id} key={t.id}>Console · {t.name}</option>)}
          </select>
          {!recording&&<button className="studio-link" onClick={()=>navigate('metering',false)} disabled={processing}>{selected?'Editor audio':'Live input'}</button>}
        </div> : file ? (
          <div className="meter-source">
            <AudioLines size={21} />
            <div className="meter-file">
              <strong title={file.sourceFileName}>{file.sourceFileName}</strong>
              {preview ? <span title="Preview up to the paused cursor. Play starts a fresh measurement.">
                Preview · {preview < .1 ? '<0.1' : preview.toFixed(1)} s
              </span> : <span>{file.channels === 1 ? 'Mono' : 'Stereo'} · {file.sampleRate / 1000} kHz</span>}
            </div>
            <button className="meter-icon" aria-label="Close audio" title={recordings.length > 1 ? "Close current recording" : "Close audio to switch to a live input"}
              onClick={closeSource} disabled={processing}><X size={16} /></button>
          </div>
        ) : processing ? <span>Reading file…</span> : <LiveSource engine={engine} setRate={setLiveRate} thaw={() => freeze(false)} />}
        <div className="meter-actions">
          {!consoleMode&&selected&&<button className="utility-button" title="Meter Console mix" aria-label="Meter Console mix" onClick={()=>navigate('metering',true)} disabled={processing}>
            <AudioLines size={17}/><span>Console</span>
          </button>}
          <button className="utility-button" aria-label="Reset meters" title="Clear meter readings and history"
            onClick={() => {
              window.clearTimeout(previewTimer.current);
              freeze(false);
              engine.reset();
              setPreview(0);
              setReset(true);
            }}>
            <RotateCcw size={16} /><span>{reset ? 'Cleared' : 'Reset'}</span>
          </button>
          <button className={frozen ? "utility-button primary" : "utility-button"} aria-label="Freeze meters" aria-pressed={!!frozen}
            title={frozen ? 'Resume live readings' : 'Freeze readings while playback continues'}
            onClick={() => freeze(!frozen)}>
            <Snowflake size={17} /><span>{frozen ? 'Frozen' : 'Freeze'}</span>
          </button>
          <button className="utility-button" aria-label="Configure meters" title="Configure meters"
            aria-haspopup="dialog" onClick={() => setConfiguring(true)}>
            <SlidersHorizontal size={17} /><span>Configure</span>
          </button>
        </div>
      </div>
      {!stored && <p className="meter-notice">Meter preferences will last until this tab closes. Browser storage is unavailable.</p>}
      <MeterGrid layout={layout} change={setLayout} engine={engine} waterfall={frozen?.waterfall ?? waterfall} rate={consoleMode ? consoleRate || 48000 : file?.sampleRate ?? liveRate}
        mono={file?.channels === 1} settings={preferences} apply={apply} openSettings={() => setConfiguring(true)} />
      {configuring && <Configure layout={layout} change={setLayout} close={() => setConfiguring(false)} />}
    </main>
  );
}
