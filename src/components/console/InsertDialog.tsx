import { afterBeats, bpmAt, pulse } from '../../lib/console/tempo';
import { useRide } from './liveControls';
import { bands, resetInsert, settings, updateInsert, useEQBand } from './insertControls';
import {
  ArrowLeft,
  ArrowRight,
  AudioWaveform,
  AudioLines,
  ChartSpline,
  Pause,
  Play,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Spline,
  Waves,
} from 'lucide-react';
import { useAppStore } from '../../store';
import { eqMaxHz, hasGain, shapes, type Shape } from '../../lib/processors/eq';
import { type Insert, type Track, type Strip } from '../../lib/console/model';
import {
  bandFor,
  bandKeys,
  fxRange,
  insertGroups,
  insertNames,
  insertOn,
  moveInsert,
  toneKeys,
  toneShapes,
  type FxKey,
  type InsertId,
} from '../../lib/console/rack';
import { mix, useConsole } from '../../lib/console/session';
import { mixRate, toggleConsole, useTransport } from '../../lib/console/transport';
import { Dialog, Slider } from './Controls';
import { automate, inspect } from './desk';
import { useInsertValues } from './mixerClock';
import { InsertDisplay } from './InsertDisplay';

const icons = {
  eq: ChartSpline,
  compressor: SlidersHorizontal,
  reverb: Waves,
  echo: AudioWaveform,
  resonator: AudioLines,
};
const labels = { eq: 'EQ', compressor: 'Comp', reverb: 'Reverb', echo: 'Delay', resonator: 'Ring' };
const abbreviations = {
  highpass: 'LC',
  bass: 'Bass',
  body: 'LM',
  mid: 'Mid',
  presence: 'HM',
  treble: 'High',
  lowpass: 'HC',
};
function Audition() {
  const phase = useTransport((s) => s.phase);
  const busy = useAppStore((s) => s.isProcessing);
  const ready = useConsole((s) => s.duration > 0);
  const playing = phase === 'playing';
  const Icon = playing ? Pause : Play;
  return (
    <button
      className="utility-button"
      disabled={busy || !ready || !['playing', 'idle', 'paused', 'preparing'].includes(phase)}
      onClick={toggleConsole}
      aria-label={playing ? 'Pause mix' : phase === 'preparing' ? 'Cancel playback' : 'Play mix'}
      title="Listen to the Console mix"
    >
      <Icon size={15} />
      {playing ? 'Pause' : phase === 'preparing' ? 'Cancel' : 'Play'}
    </button>
  );
}

// A tempo ramp updates just these four readouts. Opening a different
// insert must never subscribe its graphs and controls to the playhead.
function DelayBeats({ automated, set }: { automated: boolean; set: (ms: number) => void }) {
  const clock = useConsole((s) => pulse(s.project));
  const time = useTransport((s) => (typeof clock === 'number' || clock.length === 1 ? 0 : s.seconds));
  return (
    <div className="plugin-presets">
      <span>At {+bpmAt(clock, time).toFixed(1)} BPM</span>
      {(
        [
          ['1/8', 0.5],
          ['1/8 ·', 0.75],
          ['1/4', 1],
          ['1/2', 2],
        ] as const
      ).map(([label, beats]) => {
        const ms = Math.round((afterBeats(clock, time, beats) - time) * 1000);
        return (
          <button key={label} title={ms + ' ms'} disabled={ms > 1500 || automated} onClick={() => set(ms)}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

type Props = { track: Track; strip: Strip; id: InsertId; close: () => void };
export function InsertDialog({ track, strip, id, close }: Props) {
  const [selected, select] = useEQBand(track.id);
  const rate = useTransport((s) => s.rate) || mixRate();
  const fx = useInsertValues(strip);
  const name = insertNames[id];
  const Icon = icons[id];
  const enabled = insertOn(fx, id);
  const position = fx.order.indexOf(id);
  const writing = useRide(track.id);
  const automated = (key: FxKey) => !writing && !!strip.curves['fx.' + key]?.length;
  function update(delta: Partial<Insert>, gesture?: string) {
    updateInsert(track.id, delta, gesture);
  }
  function reorder(to: number) {
    mix(track.id, { fx: moveInsert(strip.fx, id, to) });
  }
  const field = (key: FxKey, display?: string) => {
    const config = fxRange(key);
    const lane = automated(key);
    const label = display ?? config.label;
    const max = config.unit === 'Hz' ? Math.min(config.max, eqMaxHz(rate)) : config.max;
    return (
      <div className="plugin-field" key={key} data-lane-key={'fx.' + key} data-automated={lane}>
        <Slider
          label={label}
          value={Number(fx[key])}
          min={config.min}
          max={max}
          step={config.step}
          neutral={config.initial}
          unit={config.unit}
          disabled={lane}
          update={(value) => update({ [key]: value }, key)}
        />
        <button
          className="plugin-lane"
          aria-label={'Draw ' + config.label + ' automation'}
          title={lane ? 'Automated · Edit on the timeline' : 'Draw ' + config.label + ' automation'}
          onClick={() => automate(track.id, 'fx.' + key)}
        >
          <Spline size={15} />
        </button>
      </div>
    );
  };
  const drawEQ = () => {
    const b = bandFor(fx, selected);
    const cut = selected === 'highpass' || selected === 'lowpass';
    const shapeLane = 'fx.' + selected + 'Shape';
    const autoShape = !writing && !!strip.curves[shapeLane]?.length;
    return (
      <>
        <div className="eq-bands" aria-label="EQ bands">
          {bandKeys.map((k) => (
            <button
              key={k}
              title={bands[k]}
              aria-label={bands[k]}
              aria-pressed={k === selected}
              data-enabled={bandFor(fx, k).enabled}
              onClick={() => select(k)}
            >
              <span>{bands[k]}</span>
              <abbr>{abbreviations[k]}</abbr>
            </button>
          ))}
        </div>
        <div className="eq-type">
          <label data-lane-key={'fx.' + (cut ? selected : selected + 'On')}>
            <input
              type="checkbox"
              checked={b.enabled}
              disabled={automated(cut ? selected : (`${selected}On` as const))}
              aria-label={'Enable ' + bands[selected]}
              onChange={() => update(cut ? { [selected]: b.enabled ? 0 : b.hz } : { [selected + 'On']: !b.enabled })}
            />
            {bands[selected]}
          </label>
          {!cut && (
            <>
              <select
                data-lane-key={shapeLane}
                disabled={autoShape}
                aria-label="Band shape"
                value={b.type}
                onChange={(e) => update({ [selected + 'Shape']: e.target.value as Shape })}
              >
                {toneShapes.map((type) => (
                  <option key={type} value={type}>
                    {shapes[type]}
                  </option>
                ))}
              </select>
              <button
                className="plugin-lane"
                title="Draw band shape automation"
                aria-label={'Draw ' + bands[selected] + ' shape automation'}
                data-automated={autoShape}
                onClick={() => automate(track.id, shapeLane)}
              >
                <Spline size={15} />
              </button>
            </>
          )}
          <span className="studio-note">Drag a band. Shift-drag for Q.</span>
        </div>
        <div className="plugin-fields">
          {field(cut ? selected : (`${selected}Hz` as const), cut ? bands[selected] : 'Frequency')}
          {hasGain(b.type) && field(selected, 'Gain')}
          {field(`${selected}Q` as const, 'Q')}
          {field('eqAmount', 'EQ amount')}
        </div>
      </>
    );
  };
  return (
    <Dialog
      className="insert-dialog"
      trackId={track.id}
      title={name + ' · ' + track.name}
      icon={<Icon />}
      close={close}
      footer={
        <>
          <Audition />
          <button className="studio-link" onClick={() => inspect(track.id, 'Automation')}>
            <Spline size={16} />
            Automation
          </button>
          <button className="utility-button primary" onClick={close}>
            Done
          </button>
        </>
      }
    >
      <div className="plugin-order">
        <button
          aria-label={'Move ' + name + ' earlier'}
          title="Move earlier in the chain"
          disabled={!position}
          onClick={() => reorder(position - 1)}
        >
          <ArrowLeft size={16} />
        </button>
        <div aria-label="Insert chain">
          {fx.order.map((slot, i) => (
            <button
              key={slot}
              aria-pressed={id === slot}
              title={'Slot ' + (i + 1) + ' · ' + insertNames[slot]}
              data-bypass={!insertOn(fx, slot)}
              onClick={() => inspect(track.id, 'Inserts', slot)}
            >
              {labels[slot]}
            </button>
          ))}
        </div>
        <button
          aria-label={'Move ' + name + ' later'}
          title="Move later in the chain"
          disabled={position === fx.order.length - 1}
          onClick={() => reorder(position + 1)}
        >
          <ArrowRight size={16} />
        </button>
      </div>
      <div className="plugin-tools">
        <button
          className="plugin-power"
          data-lane-key={'fx.' + id + 'On'}
          aria-pressed={!enabled}
          disabled={automated(`${id}On` as const)}
          onClick={() => update({ [id + 'On']: !enabled })}
        >
          <Power size={14} />
          {enabled ? 'Bypass' : 'Bypassed'}
        </button>
        <label data-lane-key="fx.enabled">
          <input
            type="checkbox"
            checked={!fx.enabled}
            disabled={automated('enabled')}
            onChange={() => update({ enabled: !fx.enabled })}
          />
          Bypass all
        </label>
        <button className="studio-link" onClick={() => resetInsert(track.id, id)}>
          <RotateCcw size={14} />
          Reset
        </button>
      </div>
      <InsertDisplay
        key={id}
        id={id}
        track={track.id}
        fx={fx}
        selected={selected}
        select={select}
        update={update}
        tuningLocked={id === 'resonator' && automated('tuneHz')}
      />
      {id === 'eq' ? (
        drawEQ()
      ) : (
        <>
          <div className="plugin-presets" aria-label="Presets">
            {settings[id].map((p) => (
              <button key={p.name} onClick={() => update({ ...p.patch, [id + 'On']: true })}>
                {p.name}
              </button>
            ))}
          </div>
          <div className="plugin-fields">
            {(Object.keys(insertGroups[id]) as FxKey[]).map((k) => !fxRange(k).toggle && field(k))}
          </div>
          {id === 'resonator' && (
            <p className="studio-note">
              {automated('tuneHz') ? 'Pitch follows the timeline.' : 'Drag the blue handle to tune.'} Glass moves the
              upper tones from a harmonic series to the resonances of a struck rim. Damping shortens their ring.
            </p>
          )}
          {id === 'echo' && <DelayBeats automated={automated('delayMs')} set={(delayMs) => update({ delayMs })} />}
        </>
      )}
      {(automated('enabled') ||
        (Object.keys(insertGroups[id]) as FxKey[]).some(automated) ||
        (!writing && id === 'eq' && toneKeys.some((k) => strip.curves['fx.' + k + 'Shape']?.length))) && (
        <p className="studio-note">Automation overrides the highlighted controls. Edit the curve on the timeline.</p>
      )}
    </Dialog>
  );
}
