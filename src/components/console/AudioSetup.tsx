import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Headphones, HeadphoneOff, Mic, Square, Volume2 } from 'lucide-react';
import { useAppStore } from '../../store';
import {
  calibrated,
  canSelectOutput,
  connectHardware,
  correction,
  createOutput,
  devices,
  deviceError,
  describe,
  inputChoices,
  inputLabel,
  lastRoute,
  outputPicker,
  resumeOutput,
  type DeviceConfig,
  type RouteInfo,
} from '../../lib/console/devices';
import { clamp, dB, dbToGain, faderLabel, timecode } from '../../lib/console/model';
import { useConsole } from '../../lib/console/session';
import {
  checkInput,
  closeCheck,
  discardTake,
  measureLoopback,
  monitorInput,
  recordingPhase,
  recordingPeaks,
  stopConsole,
  toggleMonitoring,
  transport,
  useTransport,
} from '../../lib/console/transport';
import { configureRecording, captureDefaults, capturePlan } from '../../lib/console/recordDefaults';
import { navigate, popup } from '../../lib/console/actions';
import { Dialog, Slider } from './Controls';

const rates = [44100, 48000, 88200, 96000];
const close = () => {
  closeCheck();
  popup(null);
};
const ms = (time: number) => (time != null ? (time * 1000).toFixed(1) + ' ms' : 'Unavailable');

function OutputReport() {
  const report = useTransport((s) => s.report);
  if (!report) return null;
  const { recording, rate, latency, average, underruns, duration } = report;
  return (
    <div className="studio-note" aria-label="Console output report">
      <strong>
        Last Console {recording ? 'recording' : 'playback'} · {rate / 1000} kHz · {latency}
      </strong>
      <p>
        {average !== undefined && <>Average output latency {ms(average)} · </>}
        {underruns} output {underruns === 1 ? 'underrun' : 'underruns'}
        {!!underruns && duration !== undefined && <> · {ms(duration)} total</>}
      </p>
      {!!underruns && (
        <p>
          The browser ran short of audio for the speakers.{' '}
          {latency === 'interactive'
            ? 'Try Balanced for more buffering at higher latency.'
            : 'Try the device sample rate or reduce live effects.'}
        </p>
      )}
    </div>
  );
}

function useDevices() {
  const [list, set] = useState<MediaDeviceInfo[]>([]);
  const state = useTransport((s) => s.phase);
  useEffect(() => {
    const media = navigator.mediaDevices;
    let active = true;
    const update = () =>
      media
        ?.enumerateDevices?.()
        .then((items) => {
          if (active) set(items);
        })
        .catch(() => {});
    update();
    media?.addEventListener?.('devicechange', update);
    return () => {
      active = false;
      media?.removeEventListener?.('devicechange', update);
    };
  }, [state]);
  return list;
}

export function CueButton({ compact = false }: { compact?: boolean }) {
  const enabled = useTransport((s) => s.recording?.monitorLevel > 0);
  const live = useTransport((s) => s.monitoring);
  if (!enabled) return null;
  const label = live ? 'Mute input monitoring' : 'Resume input monitoring';
  return (
    <button
      title={label}
      aria-label={label}
      aria-pressed={live}
      className={compact ? '' : 'utility-button'}
      onClick={toggleMonitoring}
    >
      {live ? <Headphones size={19} /> : <HeadphoneOff size={19} />}
      {!compact && label}
    </button>
  );
}

function Inputs({ active, map }: { active: boolean; map: string }) {
  const values = useTransport((s) => s.input);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) container.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const count = useTransport((s) => s.info?.inputs);
  const mono = map === 'auto' ? count === 1 : !map.includes(',');
  return (
    <div ref={container} className="input-meters" aria-label="Input levels">
      {(mono ? ['M'] : ['L', 'R']).map((side, i) => {
        const level = active ? dB(values[i] ?? 0) : -Infinity;
        return (
          <div key={i}>
            <b>{side}</b>
            <div
              className="input-bar"
              role="meter"
              aria-label={'Input ' + side}
              aria-valuemin={-60}
              aria-valuemax={0}
              aria-valuenow={clamp(level, -60, 0)}
            >
              <span
                className={level >= 0 ? 'over' : ''}
                style={{ width: clamp(((level + 60) * 100) / 60, 0, 100) + '%' }}
              />
            </div>
            <output>{faderLabel(level)} dB</output>
          </div>
        );
      })}
      <div>
        <i />
        <div className="input-labels">
          {['−60', '−48', '−36', '−24', '−12', '0'].map((t) => (
            <small key={t}>{t}</small>
          ))}
        </div>
      </div>
    </div>
  );
}
export function TakeStatus() {
  const seconds = useTransport((s) => s.captured);
  const countdown = useTransport((s) => s.countdown);
  const phase = useTransport((s) => s.phase);
  return (
    <span className="take-status" role="timer">
      <i />
      {phase === 'stopping'
        ? 'Finishing…'
        : countdown > 0
          ? 'Count-in ' + countdown.toFixed(1) + ' s'
          : timecode(seconds, true)}
    </span>
  );
}

export function TakeWave() {
  const plot = useRef<HTMLCanvasElement>(null);
  const peak = useTransport((s) => s.input);
  useEffect(() => {
    const el = plot.current;
    if (!el) return;
    const w = (el.width = Math.max(1, el.clientWidth * devicePixelRatio));
    const h = (el.height = el.clientHeight * devicePixelRatio);
    const ctx = el.getContext('2d');
    const peaks = recordingPeaks.get('');
    const stride = h / (peaks?.length || 1);
    ctx.fillStyle = '#cec8c3';
    for (let y = stride / 2; stride > 0 && y < h; y += stride) ctx.fillRect(0, y, w, 1);
    peaks?.forEach((plane, c) =>
      plane.visible(w / Math.max(210, plane.length), 0, w, (x, width, value) => {
        const size = clamp(value * stride * 0.94, 1, stride);
        ctx.fillStyle = value >= 1 ? '#b41926' : '#1647be';
        ctx.fillRect(x, c * stride + (stride - size) / 2, Math.max(1, width - 0.8), size);
      }),
    );
  }, [peak]);
  return <canvas className="take-wave" ref={plot} aria-label="Live recording waveform" />;
}
export function discard() {
  if (window.confirm('Discard this take?')) discardTake();
}

export default function AudioSetup({
  consoleMode,
  record,
  quick,
}: {
  consoleMode: boolean;
  record: boolean;
  quick?: boolean;
}) {
  const defaults = captureDefaults();
  const [prefs, update] = useState<DeviceConfig>(devices);
  const [connecting, setConnecting] = useState(!!quick);
  const files = useAppStore((s) => s.recordings.length);
  const [name, rename] = useState('Take ' + (files + 1));
  const [advanced, expand] = useState(false);
  const [checked, setChecked] = useState<RouteInfo>();
  const [testing, testState] = useState(false);
  const [measuring, measure] = useState(false);
  const test = useRef<AudioContext>(null);
  const list = useDevices();
  const project = useConsole((s) => s.project);
  const armed = consoleMode ? project.tracks.filter((t) => t.kind === 'audio' && t.armed) : [];
  const [preferArmed, setArmed] = useState(defaults.preferArmed);
  const toArmed = preferArmed && !!armed.length;
  const [replace, setReplace] = useState(defaults.replace);
  const [crossfade, setCrossfade] = useState(defaults.crossfade);
  const [backing, setBacking] = useState(defaults.backing);
  const [punch, setPunch] = useState(defaults.punch);
  const [bars, setBars] = useState(defaults.bars);
  const [monitor, setMonitor] = useState(defaults.monitor);
  const [through, useStrips] = useState(defaults.through);
  const [cue, setCue] = useState(!consoleMode || defaults.cue < armed.length ? defaults.cue : 0);
  const [trim, setTrim] = useState(defaults.trim);
  const [error, report] = useState('');
  const recording = useRef(false);
  const phase = useTransport((s) => s.phase);
  const status = useTransport((s) => s.error);
  const info = useTransport((s) => s.info);
  const muted = useTransport((s) => s.muted);
  const checking = phase === 'checking';
  const ready = phase === 'ready';
  const locked = recordingPhase(phase);
  const active = ready || locked;
  const route = active ? info : checked;
  const monitoring = monitor ? dbToGain(trim) : 0;
  const maps = toArmed ? armed.map((t) => (t.input === 'default' ? prefs.inputMap : t.input)) : [prefs.inputMap];
  const first = maps[cue] ?? maps[0] ?? prefs.inputMap;
  const reported = route ?? lastRoute();
  const inputs = list.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
  const outputs = list.filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default');
  const canRoute = canSelectOutput();
  const [extra, addOutput] = useState<MediaDeviceInfo>();
  if (extra && !outputs.some((o) => o.deviceId === extra.deviceId)) outputs.push(extra);
  useEffect(() => {
    // A denied or disconnected device hands control back to setup. Keep
    // that recovery form open when the user changes a field or checks input.
    if (phase !== 'checking') setConnecting(false);
    if (phase === 'recording') {
      recording.current = true;
      if (consoleMode) popup(null);
    }
    if (recording.current && phase === 'idle' && !transport().error) popup(null);
  }, [phase, consoleMode]);
  useEffect(() => {
    if (!quick) useTransport.setState({ error: '' });
    return () => {
      if (!quick) closeCheck();
      void test.current?.close().catch(() => {});
    };
  }, [quick]);
  useEffect(() => {
    if (ready) monitorInput(monitoring, first);
  }, [ready, monitoring, first]);
  function patch(delta: Partial<DeviceConfig>, release = true) {
    if (release) {
      closeCheck();
      setChecked(undefined);
    }
    update((old) => ({ ...old, ...(release ? { loopback: undefined } : {}), ...delta }));
    report('');
    useTransport.setState({ error: '' });
  }
  async function calibrate() {
    if (!ready || monitor) return;
    measure(true);
    testState(true);
    report('');
    try {
      const loopback = await measureLoopback(first);
      patch({ loopback, compensate: true }, false);
    } catch (e) {
      report(deviceError(e));
    } finally {
      measure(false);
      testState(false);
    }
  }
  async function selectOutput() {
    try {
      const device = await outputPicker()();
      if (device) {
        addOutput(device);
        patch({ output: device.deviceId, outputPair: 0 });
      }
    } catch (e) {
      report(deviceError(e));
    }
  }
  async function testOutput() {
    closeCheck();
    testState(true);
    report('');
    let ctx: AudioContext;
    try {
      ctx = test.current = createOutput(prefs.rate, prefs);
      await resumeOutput(ctx);
      setChecked(describe(ctx));
      // Quiet, gated left then right calibration tones.
      const now = ctx.currentTime + 0.02;
      for (let i = 0; i < 2; i++) {
        const tone = ctx.createOscillator(),
          gain = ctx.createGain(),
          pan = ctx.createStereoPanner();
        pan.pan.value = i ? 1 : -1;
        tone.frequency.value = i ? 660 : 440;
        const t = now + i * 0.34;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(0.05, t + 0.02);
        gain.gain.setValueAtTime(0.05, t + 0.2);
        gain.gain.linearRampToValueAtTime(0, t + 0.25);
        connectHardware(tone.connect(gain).connect(pan), ctx);
        tone.start(t);
        tone.stop(t + 0.26);
      }
      await new Promise((resolve) => setTimeout(resolve, 850));
    } catch (e) {
      report(deviceError(e));
    } finally {
      if (ctx && ctx.state !== 'closed') await ctx.close().catch(() => {});
      test.current = null;
      testState(false);
    }
  }

  function confirm() {
    const options = { preferArmed, replace, crossfade, backing, punch, bars, monitor, through, cue, trim };
    configureRecording(prefs, options);
    if (!record) {
      close();
      return;
    }
    if (!consoleMode) navigate('spectrogram');
    const take = name.trim() || 'Take ' + (files + 1);
    const plan = capturePlan(project, consoleMode, transport().seconds, take, options, prefs);
    checkInput(prefs, monitoring, plan);
  }

  if (connecting && checking && !status)
    return (
      <Dialog
        title="Connecting input…"
        icon={<Mic />}
        close={close}
        footer={
          <button className="utility-button" onClick={close}>
            Cancel
          </button>
        }
      >
        <p role="status">{name}</p>
      </Dialog>
    );

  const actions = locked ? (
    <>
      <button className="utility-button" onClick={discard} disabled={phase !== 'recording'}>
        Discard take
      </button>
      <button className="utility-button primary" onClick={() => stopConsole()} disabled={phase !== 'recording'}>
        <Square size={14} fill="currentColor" />
        Stop and keep
      </button>
    </>
  ) : (
    <>
      <button
        className="utility-button"
        disabled={testing}
        onClick={() => {
          report('');
          if (ready || checking) closeCheck();
          else checkInput(prefs, monitoring, undefined, [first, ...maps]);
        }}
      >
        {ready ? 'Release input' : checking ? 'Cancel' : 'Check input'}
      </button>
      <button className="utility-button primary" disabled={testing || checking} onClick={confirm}>
        {record && <i className="record-dot" />}
        {record ? (checking ? 'Connecting…' : 'Start recording') : 'Apply settings'}
      </button>
    </>
  );
  return (
    <Dialog
      title={locked ? 'Recording' : record ? 'Record audio' : 'Audio I/O'}
      icon={record ? <Mic /> : <Headphones />}
      close={close}
      locked={locked}
      className="audio-setup"
      footer={actions}
    >
      {!locked ? (
        <fieldset disabled={checking || testing} className="device-grid">
          {record && (
            <label className="field-wide">
              Take name
              <input
                type="text"
                value={name}
                maxLength={100}
                placeholder="New take"
                onChange={(e) => rename(e.target.value)}
              />
            </label>
          )}
          <label>
            Input
            <select value={prefs.input} onChange={(e) => patch({ input: e.target.value })}>
              <option value="">System default</option>
              {prefs.input && !inputs.some((d) => d.deviceId === prefs.input) && (
                <option value={prefs.input}>Selected input</option>
              )}
              {inputs.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Input ' + (i + 1)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Output
            <select
              disabled={!canRoute}
              value={prefs.output}
              onChange={(e) => {
                if (e.target.value === 'choose') void selectOutput();
                else patch({ output: e.target.value, outputPair: 0 });
              }}
            >
              <option value="">System default</option>
              {prefs.output && !outputs.some((d) => d.deviceId === prefs.output) && (
                <option value={prefs.output}>Selected output</option>
              )}
              {outputs.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Output ' + (i + 1)}
                </option>
              ))}
              {canRoute && outputPicker() && <option value="choose">Allow another output…</option>}
            </select>
          </label>
          <label>
            Channels
            <select value={prefs.inputMap} onChange={(e) => patch({ inputMap: e.target.value })}>
              {inputChoices(Math.max(8, reported?.inputs ?? 0)).map((map) => (
                <option key={map} value={map}>
                  {inputLabel(map)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Sample rate
            <select value={prefs.rate} onChange={(e) => patch({ rate: +e.target.value })}>
              <option value={0}>Device default</option>
              {rates.map((rate) => (
                <option key={rate} value={rate}>
                  {rate / 1000} kHz
                </option>
              ))}
            </select>
          </label>
          <label>
            Latency mode
            <select
              value={prefs.latency}
              onChange={(e) => patch({ latency: e.target.value as AudioContextLatencyCategory })}
            >
              <option value="interactive">Interactive</option>
              <option value="balanced">Balanced</option>
              <option value="playback">Playback</option>
            </select>
          </label>
          <label>
            Timing offset{' '}
            <span className="field-unit">
              <input
                type="number"
                aria-label="Timing offset"
                min={-500}
                max={500}
                step={0.1}
                value={prefs.offsetMs}
                onChange={(e) => patch({ offsetMs: clamp(Number(e.target.value), -500, 500) }, false)}
              />
              ms
            </span>
          </label>
          {consoleMode && armed.length > 0 && (
            <label className="field-wide">
              Record to
              <select
                value={toArmed ? 'armed' : 'new'}
                onChange={(e) => {
                  closeCheck();
                  setArmed(e.target.value === 'armed');
                }}
              >
                <option value="armed">Armed · {armed.map((t) => t.name).join(', ')}</option>
                <option value="new">New audio track</option>
              </select>
            </label>
          )}
          {toArmed && (
            <>
              <label className={replace ? '' : 'field-wide'}>
                Overlap
                <select
                  value={replace ? 'replace' : 'layer'}
                  onChange={(e) => setReplace(e.target.value === 'replace')}
                >
                  <option value="layer">Layer with existing clips</option>
                  <option value="replace">Replace recorded interval</option>
                </select>
              </label>
              {replace && (
                <label>
                  Crossfade
                  <span className="field-unit">
                    <input
                      type="number"
                      aria-label="Crossfade"
                      min={0}
                      max={100}
                      step={1}
                      value={crossfade}
                      onChange={(e) => setCrossfade(clamp(Number(e.target.value), 0, 100))}
                    />
                    ms
                  </span>
                </label>
              )}
            </>
          )}
          {toArmed && maps.length > 1 && (
            <label className="field-wide">
              Input to check and monitor
              <select value={cue} onChange={(e) => setCue(+e.target.value)}>
                {armed.map((t, i) => (
                  <option value={i} key={t.id}>
                    {t.name} · {inputLabel(maps[i])}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="field-wide studio-checks">
            <label>
              <input type="checkbox" checked={monitor} onChange={(e) => setMonitor(e.target.checked)} />
              Input monitoring
            </label>
            {
              <label>
                <input type="checkbox" checked={!!bars} onChange={(e) => setBars(e.target.checked ? 1 : 0)} />
                Count-in
              </label>
            }
            {consoleMode && (
              <label>
                <input type="checkbox" checked={backing} onChange={(e) => setBacking(e.target.checked)} />
                Play mix
              </label>
            )}
            {consoleMode && (
              <label>
                <input type="checkbox" checked={punch} onChange={(e) => setPunch(e.target.checked)} />
                Punch range{!project.range && ' when set'}
              </label>
            )}
          </div>
          {monitor && (
            <div className="field-wide">
              <p className="studio-note">Use headphones to prevent feedback. Monitoring does not affect the take.</p>
              {toArmed && backing && (
                <label>
                  Monitor path
                  <select value={through ? 'mix' : 'direct'} onChange={(e) => useStrips(e.target.value === 'mix')}>
                    <option value="direct">Selected input · Dry</option>
                    <option value="mix">Armed inputs · Through mixer</option>
                  </select>
                </label>
              )}
              {toArmed && backing && through && (
                <p className="studio-note">
                  Check input is dry. During recording, each armed input follows its strip, effects and routing.
                </p>
              )}
              <Slider label="Monitor level" value={trim} unit=" dB" min={-48} max={0} update={setTrim} neutral={-12} />
            </div>
          )}
          {!!bars && (
            <label className="field-wide">
              {project.tempo?.length > 1 ? 'Count-in follows tempo track' : 'Count-in at ' + project.bpm + ' BPM'}
              <select value={bars} onChange={(e) => setBars(+e.target.value)}>
                <option value={1}>1 bar</option>
                <option value={2}>2 bars</option>
                <option value={4}>4 bars</option>
              </select>
            </label>
          )}
          {toArmed && (
            <p className="field-wide studio-note">
              {armed.map((t, i) => t.name + ' · ' + inputLabel(maps[i])).join('  /  ')}
            </p>
          )}
          <p className="field-wide studio-note">Record reuses these settings in this tab. Change them in Audio I/O.</p>
          <div className="field-wide device-actions">
            <button className="studio-link" aria-expanded={advanced} onClick={() => expand(!advanced)}>
              Routing and timing <ChevronDown size={15} />
            </button>
            <button className="studio-link" onClick={testOutput}>
              <Volume2 size={16} />
              {testing ? 'Left → Right' : 'Test output'}
            </button>
          </div>
          {advanced && (
            <div className="field-wide device-details">
              <label>
                Output pair
                <select value={prefs.outputPair} onChange={(e) => patch({ outputPair: +e.target.value })}>
                  {Array.from(
                    { length: Math.max(1, Math.floor((reported?.maxOutput ?? 2) / 2), prefs.outputPair / 2 + 1) },
                    (_, i) => (
                      <option value={i * 2} key={i}>
                        {2 * i + 1} + {2 * i + 2}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={prefs.compensate}
                  onChange={(e) => patch({ compensate: e.target.checked }, false)}
                />
                Compensate overdub latency
              </label>
              <p className="studio-note">
                Positive offsets place the take earlier. Compensation uses browser estimates unless you measure your
                interface.
              </p>
              {!!route?.inputRate && (
                <p className="studio-note">
                  Browser input {route.inputRate / 1000} kHz
                  {!!route.inputBits && <> · {route.inputBits}-bit</>}
                  {route.inputRate !== route.rate && <> · Converted to {route.rate / 1000} kHz</>}
                </p>
              )}
              {route && (
                <p className="studio-note">
                  Input {ms(route.input)} · Buffer {ms(route.base)} · Output {ms(route.output)} · Overdub correction{' '}
                  {ms(correction(prefs, route, true) / route.rate)}
                </p>
              )}
              <OutputReport />
              {prefs.loopback && (
                <div className="loop-result" role="status">
                  <strong>
                    {route && !calibrated(prefs, route) ? (
                      'Route changed. Measure this connection again.'
                    ) : (
                      <>
                        Measured {ms(prefs.loopback.frames / prefs.loopback.rate)} · {prefs.loopback.frames} samples
                      </>
                    )}
                  </strong>
                  <button className="studio-link" onClick={() => patch({ loopback: undefined }, false)}>
                    Clear measurement
                  </button>
                </div>
              )}
              <details className="loop-check">
                <summary>Calibrate with a loopback cable</summary>
                <p className="studio-note">
                  Mute speakers. Turn off direct and input monitoring. Connect line output {prefs.outputPair + 1} to
                  line input {first === 'auto' ? 1 : +first.split(',')[0] + 1}. Use line level with phantom power off.
                </p>
                <p className="studio-note">
                  Choose Check input, then measure. Two short noise bursts below −30 dBFS measure the round trip for
                  this route. Repeat after changing the system output.
                </p>
                <button className="studio-link" disabled={!ready || monitor || muted} onClick={calibrate}>
                  {measuring ? 'Measuring…' : 'Measure round trip'}
                </button>
              </details>
            </div>
          )}
        </fieldset>
      ) : (
        <>
          <div className="take-heading">
            <strong>{name}</strong>
            <TakeStatus />
          </div>
          <TakeWave />
          <CueButton />
        </>
      )}
      <Inputs active={active} map={first} />
      <div className="route-info" role="status">
        <strong>
          <i data-active={active && !muted} />
          {route
            ? route.rate / 1000 + ' kHz · ' + (active ? (route.inputs ?? 'Auto') + ' ch · ' : '') + '32-bit float'
            : checking
              ? 'Connecting…'
              : record
                ? '32-bit float recording'
                : 'Device settings'}
        </strong>
        <span>
          {muted && active
            ? 'Input muted'
            : route?.label ||
              (!inputs.length
                ? 'Check input to identify available devices.'
                : !canRoute
                  ? 'Output follows system settings in this browser.'
                  : 'System routing is available.')}
        </span>
        {route?.inputRate && route.inputRate !== route.rate && (
          <span>
            Input {route.inputRate / 1000} kHz converted to {route.rate / 1000} kHz.
          </span>
        )}
        {route?.processing?.length > 0 && <span>Device processing active · {route.processing.join(', ')}</span>}
      </div>
      {(error || status) && (
        <p role="alert" className="studio-error">
          {error || status}
        </p>
      )}
    </Dialog>
  );
}
