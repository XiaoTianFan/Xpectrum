import { HistoryButtons } from '../EditorHistory';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Expand, Pause, Play, RotateCcw, X } from 'lucide-react';
import { WINDOW_SIZE } from '../../lib/dsp/kernel';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { learnedProfile, onProfile } from '../../lib/processors/render';
import { noiseBands, noisePlot, overrideAt } from '../../lib/processors/noiseCurve';
import type { Denoise } from '../../lib/processors/restore';
import { toggleAudioPlayback } from '../../lib/useAudioPlayback';
import { useAppStore } from '../../store';
import { parameterReset } from '../parameterReset';
import { Slider } from './Controls';

const colors = { raw: '#615f67', threshold: '#ac5800', residual: '#007664', eq: '#002fa7' };
const labels = { raw: 'Noise print', threshold: 'Threshold', residual: 'Noise left', eq: 'Reduction EQ' };
const format = (hz: number) => (hz >= 1000 ? hz / 1000 + 'k' : String(Number(hz.toFixed(1))));
type Plot = ReturnType<typeof noisePlot>;

function NoiseSettings({ value }: { value: Denoise }) {
  const { setEffect } = useAppStore.getState();
  const defaults = useAppStore.getInitialState().trackTools.denoise;
  return (
    <>
      <Slider
        name="Reduction"
        unit="dB"
        min={1}
        max={48}
        neutral={defaults.depth}
        value={value.depth}
        change={(depth) => setEffect({ ...value, depth })}
      />
      <Slider
        name="Threshold"
        unit="dB"
        min={-10}
        max={12}
        step={0.5}
        neutral={defaults.threshold}
        value={value.threshold}
        change={(threshold) => setEffect({ ...value, threshold })}
      />
      <Slider
        name="Smoothing"
        unit="%"
        min={0}
        max={100}
        neutral={defaults.smoothing}
        value={value.smoothing}
        change={(smoothing) => setEffect({ ...value, smoothing })}
      />
    </>
  );
}

function Legend() {
  return (
    <span className="noise-legend">
      {Object.keys(labels).map((k) => (
        <span key={k} style={{ color: colors[k] }}>
          {labels[k]}
        </span>
      ))}
    </span>
  );
}

function Chart({
  data,
  value,
  rate,
  index,
  pick,
  edit,
}: {
  data: Plot;
  value: Denoise;
  rate: number;
  index?: number;
  pick?: (i: number) => void;
  edit?: (i: number, db: number) => void;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<{ index: number; y: number; db: number }>(null);
  const hit = useRef<number>(null);
  const [w, resize] = useState(edit ? 620 : 256);
  useEffect(() => {
    const observer = new ResizeObserver(() => resize(Math.max(200, ref.current.clientWidth)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const h = edit ? (w < 500 ? 237 : 299) : 136;
  const bands = noiseBands(rate);
  const left = 31,
    top = edit ? 26 : 12,
    right = w - 30,
    bottom = h - (edit ? 76 : 46);
  const minHz = Math.max(20, Math.min(rate / WINDOW_SIZE, bands[0]) * 0.8),
    maxHz = rate / 2;
  const x = (hz: number) => left + (Math.log(Math.max(minHz, hz) / minHz) / Math.log(maxHz / minHz)) * (right - left);
  const dbY = (db: number) => top + (Math.min(144, Math.max(0, -db)) / 144) * (bottom - top);
  const eqY = (db: number) => top + ((48 - db) / 96) * (bottom - top);
  const cutTop = bottom + (edit ? 14 : 6),
    cutBottom = h - 20;
  const cutDb = Math.max(12, Math.ceil(Math.max(0, ...data.cut) / 12) * 12);
  const cutY = (cut: number) => cutTop + (Math.max(0, cut) / cutDb) * (cutBottom - cutTop);
  const trace = (values: Float64Array, y: (db: number) => number) => {
    let d = '';
    for (let k = 1; k < values.length; k++) {
      const hz = (k * rate) / WINDOW_SIZE;
      if (hz < minHz && ((k + 1) * rate) / WINDOW_SIZE <= minHz) continue;
      d += (d ? 'L' : 'M') + x(hz).toFixed(1) + ' ' + y(values[k]).toFixed(1);
    }
    return d;
  };
  const override = Array.from({ length: 201 }, (_, i) => {
    const hz = minHz * (maxHz / minHz) ** (i / 200);
    return (i ? 'L' : 'M') + x(hz).toFixed(1) + ' ' + eqY(overrideAt(hz, bands[0], value.eq)).toFixed(1);
  }).join('');
  return (
    <svg
      ref={ref}
      viewBox={'0 0 ' + w + ' ' + h}
      height={h}
      className="noise-plot"
      role="img"
      aria-label="Noise print, threshold, remaining noise, reduction EQ and mean cut by frequency"
      {...parameterReset(() => {
        if (hit.current != null) edit(hit.current, 0);
      }, !edit)}
      onPointerDown={(e) => {
        if (!edit || !e.isPrimary || e.button !== 0) return;
        const b = e.currentTarget.getBoundingClientRect();
        const px = ((e.clientX - b.left) * w) / b.width,
          py = ((e.clientY - b.top) * h) / b.height;
        if (px < left - 10 || px > right + 10) return;
        const i = bands.reduce((j, hz, k) => (Math.abs(x(hz) - px) < Math.abs(x(bands[j]) - px) ? k : j), 0);
        pick(i);
        hit.current = Math.abs(py - eqY(value.eq[i])) < 24 ? i : null;
        if (hit.current === null) return;
        drag.current = { index: i, y: e.clientY, db: value.eq[i] };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const { index, y, db } = drag.current;
        const next = Math.min(48, Math.max(-48, db + ((y - e.clientY) * 96) / (bottom - top)));
        edit(index, Math.round(next * 2) / 2);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    >
      {edit && (
        <>
          <text x={left} y={12}>
            dBFS
          </text>
          <text x={right} y={12} textAnchor="end" fill={colors.eq}>
            EQ · dB
          </text>
        </>
      )}
      {bands.map((hz, i) => (
        <g key={hz}>
          <path stroke={index === i ? '#8ca5df' : '#e5e3df'} d={'M' + x(hz) + ' ' + top + 'V' + cutBottom} />
          {(w > 490 || i % 2 === 0) && (
            <text x={x(hz)} y={h - 5} textAnchor="middle">
              {format(hz)}
            </text>
          )}
        </g>
      ))}
      {(edit ? [0, -36, -72, -108, -144] : [0, -72, -144]).map((db) => (
        <g key={db}>
          <path stroke={db === -72 ? '#aab4d0' : '#e3e1dc'} d={'M' + left + ' ' + dbY(db) + 'H' + right} />
          <text x={left - 5} y={dbY(db) + 3} textAnchor="end">
            {db}
          </text>
          <text x={right + 5} y={dbY(db) + 3} fill={colors.eq}>
            {db > -72 ? '+' : ''}
            {48 + (db * 2) / 3}
          </text>
        </g>
      ))}
      <path d={trace(data.residual, dbY) + 'V' + bottom + 'H' + left + 'Z'} fill="#00836c16" />
      {(['raw', 'threshold', 'residual'] as const).map((k) => (
        <path
          key={k}
          data-curve={k}
          d={trace(data[k], dbY)}
          fill="none"
          stroke={colors[k]}
          strokeWidth={k === 'residual' ? 1.5 : 1.2}
          strokeDasharray={k === 'threshold' ? '4 2' : undefined}
        />
      ))}
      <path d={override} fill="none" stroke={colors.eq} strokeWidth={2.2} />
      {edit &&
        bands.map((hz, i) => (
          <circle
            key={hz}
            data-hz={hz}
            cx={x(hz)}
            cy={eqY(value.eq[i])}
            r={index === i ? 7 : 5.5}
            fill={index === i ? colors.eq : 'white'}
            stroke={colors.eq}
            strokeWidth={2}
          />
        ))}
      <path d={'M' + left + ' ' + cutTop + 'H' + right + 'V' + cutBottom + 'H' + left + 'Z'} fill="#efefea" />
      <path
        data-curve="cut"
        d={trace(data.cut, cutY) + 'V' + cutTop + 'H' + left + 'Z'}
        fill="#168879ab"
        stroke={colors.residual}
      />
      <text x={left - 5} y={cutTop + 10} textAnchor="end">
        Cut
      </text>
      <text x={right + 5} y={cutBottom}>
        {cutDb}
      </text>
      {edit && (
        <text x={right + 5} y={cutTop + 8}>
          0
        </text>
      )}
      <text x={right + 5} y={h - 5}>
        Hz
      </text>
    </svg>
  );
}

export function NoiseGraph({ value, audio, toggle }: { value: Denoise; audio: PcmAudio; toggle: () => void }) {
  const rate = audio.sampleRate;
  const { setEffect } = useAppStore.getState();
  const automatic = useSyncExternalStore(onProfile, () => learnedProfile(audio));
  const readings = useAppStore((s) =>
    s.monitor?.kind === 'rendered' && s.monitor.effect === value ? s.monitor.noise : undefined,
  );
  const active = useAppStore((s) => s.monitor?.kind === 'rendered' && s.monitor.effect === value && s.monitor.listen);
  const profiles = value.profile?.power ?? automatic;
  const data = useMemo(() => {
    if (!profiles) return;
    const channels = audio.planes.map((_, i) => profiles[i] ?? profiles[0]);
    return noisePlot(value, rate, channels, readings);
  }, [audio, value, rate, profiles, readings]);
  const dialog = useRef<HTMLDialogElement>(null);
  const playing = useAppStore((s) => s.isPlaying);
  const bands = noiseBands(rate);
  const [selected, pick] = useState(() => bands.indexOf(1000));
  const index = Math.max(0, Math.min(bands.length - 1, selected));
  const edit = (i: number, db: number) => {
    if (db !== value.eq[i]) setEffect({ ...value, eq: value.eq.map((v, j) => (j === i ? db : v)) });
  };
  const [open, show] = useState(false);
  useEffect(() => {
    if (open && data && !dialog.current?.open) dialog.current?.showModal();
  }, [open, !!data]);
  const bin = Math.round((bands[index] * WINDOW_SIZE) / rate);
  const report = readings ? 'Mean cut' : 'Estimated cut';
  return (
    <>
      <button className="noise-card" onClick={() => show(true)} disabled={!data} aria-label="Edit reduction EQ">
        <span className="noise-heading">
          Edit reduction EQ <Expand size={15} />
        </span>
        {data ? (
          <>
            <Chart value={value} data={data} rate={rate} />
            <Legend />
            <span className="noise-mode">{readings ? 'Mean cut from preview' : 'Estimated cut · noise only'}</span>
          </>
        ) : (
          <span className="noise-mode">Learning noise print…</span>
        )}
      </button>
      <NoiseSettings value={value} />
      {open &&
        data &&
        createPortal(
          <div className="fx-tools eq-host">
            <dialog
              ref={dialog}
              aria-label="Reduction EQ"
              className="eq-dialog noise-dialog"
              onClose={() => show(false)}
              onClick={(e) => {
                if (e.target === dialog.current) dialog.current.close();
              }}
            >
              <div>
                <header>
                  <h2>Reduction EQ</h2>
                  <HistoryButtons />
                  <button
                    className="fx-icon"
                    onClick={toggleAudioPlayback}
                    aria-label={playing ? 'Pause playback' : active ? 'Play preview' : 'Play original'}
                  >
                    {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
                  </button>
                  <button className="fx-icon" aria-label="Close reduction EQ" onClick={() => dialog.current.close()}>
                    <X size={19} />
                  </button>
                </header>
                <Legend />
                <Chart value={value} data={data} rate={rate} index={index} pick={pick} edit={edit} />
                <div className="noise-readout">
                  <strong>{format(bands[index])} Hz</strong>
                  <span>Print {data.raw[bin].toFixed(1)}</span>
                  <span>Threshold {data.threshold[bin].toFixed(1)}</span>
                  <span>Noise left ≈ {data.residual[bin].toFixed(1)} dBFS</span>
                  <strong>
                    {report} {data.cut[bin].toFixed(1)} dB
                  </strong>
                </div>
                <p>
                  Drag blue points up to remove more noise or down to protect a band. Green shows the estimated noise
                  left. The strip shows{' '}
                  {readings ? 'the average cut across the track.' : 'the predicted cut on noise alone.'}
                </p>
                <div className="noise-band">
                  <label>
                    Band
                    <select aria-label="Frequency band" value={index} onChange={(e) => pick(Number(e.target.value))}>
                      {bands.map((hz, i) => (
                        <option key={hz} value={i}>
                          {format(hz)} Hz
                        </option>
                      ))}
                    </select>
                  </label>
                  <Slider
                    name="Extra reduction"
                    min={-48}
                    max={48}
                    step={0.5}
                    neutral={0}
                    value={value.eq[index]}
                    unit="dB"
                    change={(v) => edit(index, v)}
                  />
                </div>
                <div className="noise-settings">
                  <NoiseSettings value={value} />
                </div>
                <div className="noise-footer">
                  <button
                    onClick={() => setEffect({ ...value, eq: bands.map(() => 0) })}
                    disabled={!value.eq.some(Boolean)}
                  >
                    <RotateCcw size={15} />
                    Reset EQ
                  </button>
                  <span role="status">
                    {!readings ? (
                      'Updating preview…'
                    ) : (
                      <button aria-pressed={active} aria-label="Preview De-noise" onClick={toggle}>
                        {active ? 'Preview on' : 'Preview off'}
                      </button>
                    )}
                  </span>
                  <button onClick={() => dialog.current.close()}>Done</button>
                </div>
              </div>
            </dialog>
          </div>,
          document.body,
        )}
    </>
  );
}
