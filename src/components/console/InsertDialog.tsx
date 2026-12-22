import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  AudioWaveform,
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
import { newStrip, type Insert, type Track, type Strip } from '../../lib/console/model';
import {
  bandFor,
  bandKeys,
  fxRange,
  insertGroups,
  insertNames,
  insertOn,
  moveInsert,
  resolveInsert,
  toneKeys,
  toneShapes,
  type BandKey,
  type FxKey,
  type InsertId,
} from '../../lib/console/rack';
import { mix, useConsole } from '../../lib/console/session';
import { mixRate, toggleConsole, useTransport } from '../../lib/console/transport';
import { Dialog, Slider } from './Controls';
import { automate, inspect } from './desk';
import { useInsertValues } from './mixerClock';
import { InsertDisplay } from './InsertDisplay';

const icons = { eq: ChartSpline, compressor: SlidersHorizontal, reverb: Waves, echo: AudioWaveform };
const labels = { eq: 'EQ', compressor: 'Comp', reverb: 'Reverb', echo: 'Delay' };
const bands = {
  highpass: 'Low cut',
  bass: 'Bass',
  body: 'Low mid',
  mid: 'Mid',
  presence: 'High mid',
  treble: 'Treble',
  lowpass: 'High cut',
};
const neutral = resolveInsert(newStrip().fx);
const abbreviations = {
  highpass: 'LC',
  bass: 'Bass',
  body: 'LM',
  mid: 'Mid',
  presence: 'HM',
  treble: 'High',
  lowpass: 'HC',
};
const settings: Record<Exclude<InsertId, 'eq'>, { name: string; patch: Partial<Insert> }[]> = {
  compressor: [
    { name: 'Vocal', patch: { threshold: -21, ratio: 3, attack: 6, release: 85, knee: 8, makeup: 2, blend: 100 } },
    { name: 'Drums', patch: { threshold: -17, ratio: 5, attack: 24, release: 76, knee: 3, makeup: 1, blend: 72 } },
    { name: 'Mix bus', patch: { threshold: -14, ratio: 2, attack: 30, release: 220, knee: 10, makeup: 1, blend: 100 } },
  ],
  echo: [
    { name: 'Slap', patch: { echo: 16, delayMs: 93, feedback: 8, pingPong: 0, echoTone: 5800 } },
    { name: 'Tape', patch: { echo: 20, delayMs: 270, feedback: 44, pingPong: 10, echoTone: 3200 } },
    { name: 'Ping-pong', patch: { echo: 30, delayMs: 375, feedback: 60, pingPong: 100, echoTone: 8000 } },
  ],
  reverb: [
    { name: 'Room', patch: { room: 16, decay: 0.6, predelay: 5, damping: 4500, roomWidth: 95 } },
    { name: 'Chamber', patch: { room: 21, decay: 1.5, predelay: 18, damping: 7300, roomWidth: 105 } },
    { name: 'Hall', patch: { room: 24, decay: 3.2, predelay: 32, damping: 5400, roomWidth: 125 } },
  ],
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

type Props = { track: Track; strip: Strip; id: InsertId; close: () => void };
export function InsertDialog({ track, strip, id, close }: Props) {
  const [selected, select]: [BandKey, (value: BandKey) => void] = useState<BandKey>('highpass');
  const bpm = useConsole((s) => s.project.bpm);
  const rate = useTransport((s) => s.rate) || mixRate();
  const fx = useInsertValues(strip);
  const name = insertNames[id];
  const Icon = icons[id];
  const enabled = insertOn(fx, id);
  const position = fx.order.indexOf(id);
  const automated = (key: FxKey) => !!strip.curves['fx.' + key]?.length;
  function update(delta: Partial<Insert>, gesture?: string) {
    // A preset or multi-axis drag must not write through an automated control.
    const changes = Object.entries(delta).filter(([key]) => !strip.curves['fx.' + key]?.length);
    if (!changes.length) return;
    mix(
      track.id,
      { fx: { ...strip.fx, ...Object.fromEntries(changes) } },
      gesture && 'insert-' + track.id + '-' + gesture,
    );
  }
  function reset() {
    const delta = Object.fromEntries(Object.keys(insertGroups[id]).map((key) => [key, neutral[key]]));
    if (id === 'eq') for (const key of toneKeys) delta[key + 'Shape'] = neutral[key + 'Shape'];
    update(delta);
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
      <div className="plugin-field" key={key} data-automated={lane}>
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
    const autoShape = !!strip.curves[shapeLane]?.length;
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
          <label>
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
          aria-pressed={!enabled}
          disabled={automated(`${id}On` as const)}
          onClick={() => update({ [id + 'On']: !enabled })}
        >
          <Power size={14} />
          {enabled ? 'Bypass' : 'Bypassed'}
        </button>
        <label>
          <input
            type="checkbox"
            checked={!fx.enabled}
            disabled={automated('enabled')}
            onChange={() => update({ enabled: !fx.enabled })}
          />
          Bypass all
        </label>
        <button className="studio-link" onClick={reset}>
          <RotateCcw size={14} />
          Reset
        </button>
      </div>
      <InsertDisplay key={id} id={id} track={track.id} fx={fx} selected={selected} select={select} update={update} />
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
          {id === 'echo' && (
            <div className="plugin-presets">
              <span>At {bpm} BPM</span>
              {[
                ['1/8', 0.5],
                ['1/8 ·', 0.75],
                ['1/4', 1],
                ['1/2', 2],
              ].map(([label, beats]) => {
                const ms = Math.round((60000 * Number(beats)) / bpm);
                return (
                  <button
                    key={label}
                    title={ms + ' ms'}
                    disabled={ms > 1500 || automated('delayMs')}
                    onClick={() => update({ delayMs: ms })}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
      {(automated('enabled') ||
        (Object.keys(insertGroups[id]) as FxKey[]).some(automated) ||
        (id === 'eq' && toneKeys.some((k) => strip.curves['fx.' + k + 'Shape']?.length))) && (
        <p className="studio-note">Automation overrides the highlighted controls. Edit the curve on the timeline.</p>
      )}
    </Dialog>
  );
}
