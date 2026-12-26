import { finishChange } from '../../lib/console/session';
import { parameterReset } from '../parameterReset';
import { useMemo } from 'react';
import {
  samplerParameters,
  samplerPreset,
  filters,
  type SamplerKey,
  type SamplerPatch,
} from '../../lib/console/sampler';
import { type Track, clamp, valueAt } from '../../lib/console/model';
import { filterKeys, triggerKeys, loopKeys } from '../../lib/console/samplerLanes';
import { useLaneReading } from './laneReadout';
import { useTransport } from '../../lib/console/transport';
import { DeviceKnob } from './DeviceControls';
import { touchRange } from './Controls';
import { automate } from './desk';
import { editSample } from './samplerEdit';

const groups: [string, SamplerKey[]][] = [
  ['Pitch & level', ['tune', 'fine', 'tracking', 'glide', 'gain', 'sensitivity']],
  ['Amplitude', ['attack', 'decay', 'sustain', 'release', 'fade', 'crossfade']],
  ['Filter', ['cutoff', 'resonance', 'envelope', 'drive', 'sweep', 'width']],
  ['Motion', ['rate', 'vibrato', 'tremolo', 'wheel', 'startMod', 'scatter']],
];
function shape(p: SamplerPatch, group: number) {
  if (group === 1) {
    const scale = 286 / (p.attack + p.decay + Math.max(140, p.decay * 0.55) + p.release);
    const x = 6 + scale * p.attack,
      b = x + scale * p.decay,
      c = 293 - p.release * scale,
      y = 43 - 0.4 * p.sustain;
    return (
      'M 5 43 L ' +
      x +
      ' 3 Q ' +
      (x + b) * 0.5 +
      ' ' +
      y +
      ' ' +
      b +
      ' ' +
      y +
      ' H ' +
      c +
      ' Q ' +
      (293 + c) * 0.5 +
      ' 43 294 43'
    );
  }
  if (group === 2 && p.filter === 'off') return 'M0 16H300';
  let d = '';
  for (let i = 0; i <= 150; i++) {
    const x = i / 150;
    if (group === 2) {
      const f = (20 * 1000 ** x) / p.cutoff;
      const a = p.filter === 'low' ? 1 : p.filter === 'band' ? f : f * f;
      const mag = a / Math.sqrt((1 - f * f) ** 2 + (f / p.resonance) ** 2);
      const db = 20 * Math.log10(Math.max(0.0001, mag));
      d += (i ? 'L' : 'M') + i * 2 + ' ' + clamp(16 - 0.67 * db, 1, 44).toFixed(1);
    } else {
      const y =
        23 -
        Math.sin(x * 2 * Math.PI * Math.min(16, p.rate)) *
          (0.5 + Math.max(p.tremolo * 0.01, p.vibrato * 0.005, p.sweep * 0.2) * 0.5) *
          20;
      d += (i ? 'L' : 'M') + i * 2 + ' ' + y.toFixed(2);
    }
  }
  return d;
}
function RackSection({ track, index, close }: { track: Track; index: number; close: () => void; key?: string }) {
  const p = track.instrument.sampler;
  const neutral = useMemo(() => samplerPreset(p.preset), [p.preset]);
  const curves = track.mix.curves;
  const voices = useLaneReading(curves['sampler.voices'], p.voices);
  const filter = filterKeys[useLaneReading(curves['sampler.filter'], filterKeys.indexOf(p.filter))];
  const loop = loopKeys[useLaneReading(curves['sampler.loop'], loopKeys.indexOf(p.loop))];
  const trigger = triggerKeys[useLaneReading(curves['sampler.trigger'], triggerKeys.indexOf(p.trigger))];
  const [group, list] = groups[index];
  const pan = index === 0 ? curves['sampler.pan'] : undefined;
  const active = !!pan?.length || list.some((key) => curves['sampler.' + key]?.length);
  const time = useTransport((s) => (active ? Math.floor(s.seconds * 20) / 20 : 0));
  const shown = active || filter !== p.filter ? { ...p, filter } : p;
  if (active)
    for (const k of list) {
      const points = curves['sampler.' + k];
      if (points?.length) shown[k] = valueAt(points, time, p[k]);
    }
  if (pan?.length) shown.pan = valueAt(pan, time, p.pan);
  function control(k: SamplerKey) {
    const { key, ...item } = samplerParameters.find((a) => a.key === k);
    const automated = !!curves[item.id]?.length;
    const disabled =
      automated ||
      (['cutoff', 'resonance', 'envelope', 'sweep'].includes(k) && filter === 'off') ||
      (k === 'release' && trigger !== 'gate') ||
      (k === 'crossfade' && (loop !== 'forward' || trigger !== 'gate')) ||
      (k === 'tracking' && p.mode === 'slices') ||
      (k === 'glide' && (p.mode === 'slices' || voices !== 1));
    return (
      <DeviceKnob
        key={key}
        {...item}
        name={'Sample ' + item.label}
        value={shown[k]}
        neutral={neutral[k]}
        disabled={disabled}
        update={(v) => editSample(track, { [k]: v }, k)}
        automate={() => {
          close();
          automate(track.id, item.id);
        }}
        lane={item.id}
        automated={automated}
      />
    );
  }
  return (
    <section className="sample-bank" aria-label={group}>
      <div
        className="bank-title"
        data-lane-key={index === 2 ? 'sampler.filter' : index === 0 ? 'sampler.voices' : undefined}
      >
        <strong>{group}</strong>
        {index === 2 && (
          <select
            aria-label="Sampler filter"
            disabled={!!curves['sampler.filter']?.length}
            value={filter}
            onChange={(e) => editSample(track, { filter: e.target.value as SamplerPatch['filter'] })}
          >
            {Object.entries(filters).map(([k, n]) => (
              <option key={k} value={k}>
                {n}
              </option>
            ))}
          </select>
        )}
        {index === 0 && (
          <select
            aria-label="Sampler voices"
            disabled={!!curves['sampler.voices']?.length}
            value={voices}
            onChange={(e) => editSample(track, { voices: +e.target.value })}
          >
            {Array.from({ length: 32 }, (_, k) => k + 1).map((v) => (
              <option key={v} value={v}>
                {v === 1 ? 'Mono · glide' : v + ' voices'}
              </option>
            ))}
          </select>
        )}
      </div>
      {index === 0 ? (
        <div className="rack-pan" data-lane-key="sampler.pan">
          <label>
            <span>Balance</span>
            <input
              aria-label="Sample pan"
              onPointerDown={(e) => touchRange(e, (v) => editSample(track, { pan: v }, 'pan'))}
              type="range"
              min={-100}
              max={100}
              value={shown.pan}
              disabled={!!pan?.length}
              onPointerUp={finishChange}
              onKeyUp={finishChange}
              {...parameterReset(() => editSample(track, { pan: 0 }), !!pan?.length)}
              onChange={(e) => editSample(track, { pan: +e.target.value }, 'pan')}
            />
            <span>{shown.pan === 0 ? 'C' : (shown.pan < 0 ? 'L' : 'R') + Math.abs(Math.round(shown.pan))}</span>
          </label>
        </div>
      ) : (
        <svg
          className={'rack-shape line-' + index}
          viewBox="0 0 300 46"
          preserveAspectRatio="none"
          role="img"
          aria-label={group + ' curve'}
        >
          <path
            d={shape(shown, index)}
            fill="none"
            vectorEffect="non-scaling-stroke"
            stroke="currentColor"
            strokeWidth={1.8}
          />
        </svg>
      )}
      <div className="sample-grid">{list.map(control)}</div>
    </section>
  );
}
export function SamplerRack({ track, close }: { track: Track; close: () => void }) {
  return (
    <div className="sampler-rack">
      {groups.map((g, i) => (
        <RackSection track={track} key={g[0]} index={i} close={close} />
      ))}
    </div>
  );
}
