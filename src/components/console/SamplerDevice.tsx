import { useMemo } from 'react';
import { ChevronRight, AudioLines } from 'lucide-react';
import { useTransport } from '../../lib/console/transport';
import { valueAt } from '../../lib/console/model';
import type { Track } from '../../lib/console/model';
import { samplerPresets, samplerPreset, type SamplerPatch, type SampleSource } from '../../lib/console/sampler';
import { DeviceCard, DeviceControls, DeviceKnob } from './DeviceControls';
import { chooseSound, editSample } from './samplerEdit';
import { automate } from './desk';

export function SamplePreset({ track }: { track: Track }) {
  const p = track.instrument.sampler;
  return (
    <select
      className="pattern-select"
      aria-label="Sampler preset"
      value={p.preset}
      onChange={(e) => chooseSound(track, e.target.value as SamplerPatch['preset'])}
    >
      {Object.entries(samplerPresets).map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );
}
const previews = new WeakMap<SampleSource, string>();
function overview(s: SampleSource) {
  if (previews.has(s)) return previews.get(s);
  const [x, y = x] = s.planes;
  let d = '';
  for (let k = 0; k < 240; k++) {
    const start = Math.floor((k * x.length) / 240),
      end = Math.ceil(((k + 1) * x.length) / 240);
    let peak = 0;
    for (let i = start; i < end; i += Math.max(1, Math.floor((end - start) / 256)))
      peak = Math.max(peak, Math.abs(x[i]), Math.abs(y[i]));
    const h = Math.min(47, Math.round(peak * 49));
    d += 'M' + k + ' ' + (50 - h) + 'v' + (2 * h + 1);
  }
  previews.set(s, d);
  return d;
}
export function SamplerDevice({ track, open }: { track: Track; open: () => void }) {
  const { sampler: p, sample: s } = track.instrument;
  const neutral = useMemo(() => samplerPreset(p.preset), [p.preset]);
  const c = track.mix.curves;
  const moving = c['sampler.tune']?.length || c['sampler.gain']?.length || c['sampler.release']?.length;
  const time = useTransport((s) => (moving ? Math.floor(s.seconds * 20) / 20 : 0));
  const knob = (key: 'tune' | 'gain' | 'release', label: string, min: number, max: number, unit: string) => {
    const lane = 'sampler.' + key,
      automated = !!track.mix.curves[lane]?.length;
    return (
      <DeviceKnob
        label={label}
        name={'Sampler ' + label}
        min={min}
        max={max}
        value={automated ? valueAt(c[lane], time, p[key]) : p[key]}
        neutral={neutral[key]}
        unit={unit}
        step={key === 'gain' ? 0.1 : 1}
        log={key === 'release'}
        update={(v) => editSample(track, { [key]: v }, key)}
        disabled={automated}
        lane={lane}
        automated={automated}
        automate={() => automate(track.id, lane)}
      />
    );
  };
  return (
    <DeviceCard
      title="Sampler"
      deviceId="sampler"
      className="midi-device"
      icon={<AudioLines size={15} />}
      width={248}
      open={open}
      detailLabel={'Edit instrument · ' + track.name}
    >
      <SamplePreset track={track} />
      <button className="pattern-scope" onClick={open} aria-label="Open Sampler">
        {s?.planes ? (
          <svg viewBox="0 0 240 100" preserveAspectRatio="none">
            <rect
              x={(p.start * 240) / s.frames}
              width={((p.end - p.start) * 240) / s.frames}
              height="100"
              fill="#e6ecfb"
            />
            <path d={overview(s)} stroke="#1744af" fill="none" strokeWidth="1.2" />
            {p.mode !== 'keys' &&
              p.slices.map((pad) => (
                <path key={pad.frame} stroke="#ba4a22" d={'M' + (pad.frame * 240) / s.frames + ' 0v100'} />
              ))}
          </svg>
        ) : (
          'Choose a sample'
        )}
      </button>
      <DeviceControls>
        {knob('tune', 'Pitch', -36, 36, 'st')}
        {knob('release', 'Release', 1, 8000, 'ms')}
        {knob('gain', 'Output', -60, 18, 'dB')}
      </DeviceControls>
      <button className="pattern-link sampler-source-name" onClick={open}>
        <span>{s?.name ?? 'Load a sound'}</span>
        <ChevronRight size={14} />
      </button>
    </DeviceCard>
  );
}
