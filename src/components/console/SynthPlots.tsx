import { memo, useMemo } from 'react';
import { clamp } from '../../lib/console/model';
import { type LfoShape, type SynthPatch, type Waveform } from '../../lib/console/instrument';
import { Synth } from '../../lib/console/synth';
import { ModalBody } from '../../lib/console/synthBody';
import { envelopeAt, motion } from '../../lib/console/synthMotion';
import { Oscillator, tables } from '../../lib/console/synthWaves';
import { wasHeld } from './laneGesture';
import { drag } from './Controls';

type Played = { patch: SynthPatch; pitch: number; velocity: number };

// The plots use the same tables, profiles and envelope laws as the worklet.
function trace(size: number, point: (fraction: number) => number) {
  let path = '';
  for (let x = 0; x <= size; x++) path += (x ? 'L' : 'M') + x + ' ' + point(x / size).toFixed(2);
  return path;
}
export const WaveStrip = memo(function WaveStrip({
  shape,
  target,
  mix = 0,
}: {
  shape: Waveform;
  target?: Waveform;
  mix?: number;
}) {
  const count = 128;
  function source(wave: Waveform) {
    const osc = new Oscillator();
    osc.tune(tables(wave), 1 / count);
    return osc;
  }
  const a = source(shape),
    b = target ? source(target) : null;
  const path = trace(
    count,
    () => 16 - 13 * (a.sample(1 / count, 0) * (1 - mix) + (b ? mix * b.sample(1 / count, 0) : 0)),
  );
  return (
    <svg className="synth-trace" aria-hidden="true" viewBox="0 0 128 32" preserveAspectRatio="none">
      <path className="synth-zero" d="M0 16h128" />
      <path className="synth-ink" d={path} />
    </svg>
  );
});
export const MotionPlot = memo(function MotionPlot({
  shape,
  rate,
  fade = 0,
}: {
  shape: LfoShape;
  rate: number;
  fade?: number;
}) {
  // Display at least two periods, keeping fast modulations legible.
  const cycles = clamp(rate, 2, 8);
  const path = trace(
    162,
    (x) => 17 - 14 * motion(shape, x * cycles, 331) * (fade ? Math.min(1, (1000 * x * cycles) / (fade * rate)) : 1),
  );
  return (
    <svg className="synth-trace" aria-hidden="true" viewBox="0 0 162 34" preserveAspectRatio="none">
      <path className="synth-zero" d="M0 17h162" />
      <path className="synth-ink" d={path} />
    </svg>
  );
});

export function BodyPlot({ patch: p, pitch, velocity }: Played) {
  const profile = useMemo(() => new ModalBody(), []);
  profile.profile(p, pitch, velocity);
  return (
    <svg
      className="synth-chart"
      role="img"
      aria-label="Resonator partials at attack and after 300 milliseconds"
      viewBox="0 0 288 58"
      preserveAspectRatio="none"
    >
      <title>Height shows partial level. The dark portion remains after 300 ms.</title>
      {[1, 2, 4, 8, 16, 32].map((n) => (
        <g key={n} transform={'translate(' + (12 + Math.log2(n) * 47) + ' 0)'}>
          <path className="synth-zero" d="M0 3V43" />
          <text y="54" textAnchor="middle">
            {n}×
          </text>
        </g>
      ))}
      {Array.from(profile.level, (gain: number, i) => {
        const height = clamp(49 * Math.sqrt(Math.abs(gain)), 0, 40);
        const late = height * Math.sqrt(profile.decay(p, i, 300));
        return (
          <g key={i} transform={'translate(' + (12 + Math.log2(profile.ratio[i]) * 47) + ' 43)'}>
            <rect x="-2.4" y={-height} width="4.8" height={height} rx="1" fill="currentColor" opacity=".25" />
            <rect x="-2.4" y={-late} width="4.8" height={late} rx="1" fill="currentColor" />
          </g>
        );
      })}
    </svg>
  );
}

type FilterProps = Played & { locked: boolean; update: (cutoff: number, resonance: number) => void };
export function FilterPlot({ patch: p, pitch, velocity, locked, update }: FilterProps) {
  const hz = (x: number) => 20 * 1000 ** x;
  const at = (f: number) => Math.log(f / 20) / Math.log(1000);
  const k = 1 / p.resonance;
  const warped = (f: number) => Math.tan((Math.PI * f) / 48000);
  const level = (f: number, cut: number) => {
    if (p.filter === 'off') return 24;
    const r = warped(f) / warped(cut),
      v = 1 - r * r;
    const scale =
      p.filter === 'lowpass' ? 1 : p.filter === 'highpass' ? r * r : p.filter === 'notch' ? Math.abs(v) : k * r;
    return clamp(24 - 20 * Math.log10(Math.max(1e-6, scale / Math.hypot(v, k * r))), 2, 44);
  };
  const touch = 1 - (1 - (velocity / 127) ** 1.35) * 0.01 * p.sensitivity;
  const offset = (pitch - 60) * 0.01 * p.tracking + p.filterAmount * touch + (velocity / 127 - 0.7) * p.velocityTone;
  const peak = clamp(p.cutoff * 2 ** (offset / 12), 20, 22080);
  const path = trace(288, (x) => level(hz(x), p.cutoff));
  const active = p.filter !== 'off';
  return (
    <div
      className="synth-xy"
      data-lane-key="synth.cutoff"
      data-other-keys="synth.resonance synth.filter synth.filterAmount"
      data-locked={locked || !active}
      title={
        active && !locked
          ? 'Drag horizontally for cutoff and vertically for resonance. Dashed curve includes the amplitude envelope, key and velocity.'
          : undefined
      }
      onPointerDown={(e) => {
        if (!active || locked || e.button !== 0 || !e.isPrimary) return;
        const rect = e.currentTarget.getBoundingClientRect();
        let moved = false;
        function move(event: PointerEvent) {
          moved = true;
          const x = clamp((event.clientX - rect.left) / rect.width, 0, 1);
          const y = 1 - clamp((event.clientY - rect.top) / (0.8 * rect.height), 0, 1);
          update(Math.round(hz(x)), Number((0.5 * 16 ** y).toFixed(2)));
        }
        drag(
          e,
          move,
          (end) => {
            if (end.type !== 'pointerup' && moved) update(p.cutoff, p.resonance);
            else if (end.type === 'pointerup' && !moved && !wasHeld(e.nativeEvent)) move(end);
          },
          undefined,
          true,
        );
        if (e.pointerType === 'mouse') move(e.nativeEvent);
      }}
    >
      <svg
        className="synth-chart"
        role="img"
        aria-label="Filter response and attack peak response"
        viewBox="0 0 288 58"
        preserveAspectRatio="none"
      >
        {[100, 1000, 10000].map((f) => (
          <g key={f} transform={'translate(' + 288 * at(f) + ' 0)'}>
            <path className="synth-zero" d="M0 2V44" />
            <text y="55" textAnchor="middle">
              {f < 1000 ? f + ' Hz' : f / 1000 + ' kHz'}
            </text>
          </g>
        ))}
        <path className="synth-zero" d="M0 24h288" />
        <path className="synth-ink" d={path} />
        {active && (
          <>
            {Math.abs(offset) > 0.1 && (
              <path
                className="synth-ink"
                opacity=".55"
                strokeDasharray="3 3"
                d={trace(288, (x) => level(hz(x), peak))}
              />
            )}
            <circle
              cx={288 * at(p.cutoff)}
              cy={44 * (1 - Math.log2(p.resonance / 0.5) / 4)}
              r={3.1}
              fill="currentColor"
            />
          </>
        )}
      </svg>
    </div>
  );
}

export const OutputPlot = memo(function OutputPlot({ patch, pitch, velocity }: Played) {
  const synth = useMemo(() => new Synth(48000), []);
  const n = 768;
  const l = new Float64Array(n),
    r = new Float64Array(n);
  synth.configure({ patch, notes: [{ id: 'preview', start: 0, duration: 8, pitch, velocity }] });
  synth.seek();
  synth.render(l, r, Math.round(48 * patch.attack), n);
  let peak = 1e-6;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  const wave = (samples: Float64Array) => trace(384, (x) => 28 - (23 * samples[Math.min(n - 1, x * n)]) / peak);
  return (
    <svg
      className="synth-chart"
      role="img"
      aria-label="Synthesized left and right waveforms at attack peak"
      viewBox="0 0 384 56"
      preserveAspectRatio="none"
    >
      <title>16 ms of one voice at peak attack · {(20 * Math.log10(peak)).toFixed(1)} dBFS</title>
      <path className="synth-zero" d="M0 28h384" />
      <path className="synth-ink synth-right" d={wave(r)} />
      <path className="synth-ink" d={wave(l)} />
    </svg>
  );
});

export const EnvelopePlot = memo(function EnvelopePlot({
  attack,
  decay,
  sustain,
  release,
}: {
  attack: number;
  decay: number;
  sustain: number;
  release: number;
}) {
  const a = 13 + Math.sqrt(attack),
    d = a + 26 + Math.sqrt(decay),
    s = d + 49,
    r = s + 28 + Math.sqrt(release);
  const hold = attack + decay + 100;
  const x = (v: number) => (168 * v) / r;
  const path = trace(168, (f) => {
    const at = f * r;
    const time =
      at < a
        ? (at * attack) / a
        : at < d
          ? attack + ((at - a) * decay) / (d - a)
          : at < s
            ? attack + decay + ((at - d) * 100) / (s - d)
            : hold + ((at - s) * release) / (r - s);
    return 60 - 56 * envelopeAt(time, hold, attack, decay, sustain, release);
  });
  return (
    <svg
      className="synth-chart"
      role="img"
      aria-label="Envelope over attack, decay, hold and release"
      viewBox="0 0 168 64"
      preserveAspectRatio="none"
    >
      {[a, d, s].map((n) => (
        <path key={n} className="synth-zero" d={'M' + x(n) + ' 0V64'} />
      ))}
      <path d={path + 'L168 64H0Z'} fill="currentColor" opacity=".09" />
      <path className="synth-ink" d={path} />
    </svg>
  );
});
