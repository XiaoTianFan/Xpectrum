import { FolderSelect } from './FolderTrack';
import { displayedTracks, moveLane } from '../../lib/console/trackLayout';
import { AudioTimebase } from './TempoTrack';
import { ride, useRide, useTrim, usePendingLane } from './liveControls';
import { monitorProject } from '../../lib/console/automationRecorder';
import {
  ArrowDown,
  ArrowUp,
  AudioLines,
  Bookmark,
  Check,
  GripVertical,
  LocateFixed,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { useAppStore } from '../../store';
import { editOutput, showSource } from '../../lib/console/actions';
import { inputChoices, inputLabel, lastRoute } from '../../lib/console/devices';
import { writePoints } from './automationEdit';
import { automationParameters, curveValue } from '../../lib/console/automation';
import { canRoute } from '../../lib/console/graph';
import {
  clipLength,
  clipSourceDuration,
  editedSource,
  maxTime,
  mutedDb,
  palette,
  printFor,
  removeTrack,
  stripFor,
  timecode,
  withPoint,
  type Clip,
  type Point,
  type Send,
  type Strip,
  type Track,
} from '../../lib/console/model';
import { change, commit, finishChange, mix, updateClip, useConsole } from '../../lib/console/session';
import { toggleAt } from '../../lib/console/curveEdit';
import { seek, transport, useTransport } from '../../lib/console/transport';
import { automate, adjust, clipAction, focusClip, inspect, useDesk, type InspectorSection } from './desk';
import { Dialog, NumberField, NumericEntry, Slider } from './Controls';
import { appendSend, canAddSend, canAddAux, sendTargets, sendAt } from '../../lib/console/rackSends';
import { useMixerTime, useSendTime } from './mixerClock';
import { InsertDialog } from './InsertDialog';
import { Action } from './Toolbar';

const close = () => {
  finishChange();
  adjust({ inspector: undefined, detail: undefined, selectedMarker: undefined, loopDialog: false });
};

function Channel({ track: t, strip }: { track: Track; strip: Strip }) {
  const writing = useRide(t.id);
  const { gain, pan, invert } = strip.curves;
  const time = useMixerTime(gain.length > 1 || pan.length > 1);
  const fader = useTrim(t.id, 'gain', strip.gain, gain, time);
  const balance = useTrim(t.id, 'pan', strip.pan, pan, time);
  const polarity = useTransport((s) => (invert?.length ? !!toggleAt(invert, s.seconds, +strip.invert) : strip.invert));
  const busy = useAppStore((s) => s.isProcessing);
  const tracks = useConsole((s) => displayedTracks(s.project));
  const lib = useConsole((s) => s.library);
  const clips = useConsole((s) => s.project.clips);
  const media = printFor(t, lib);
  const edited = editedSource(t, lib);
  const stretched = !!t.warp && !t.instrument;
  const hasEdit = media && (media.print.edited || media.print.base !== media.version || stretched);
  const lane = clips.filter((c) => c.track === t.id).sort((a, b) => a.start - b.start);
  const sources = [...new Set([t.source, ...lane.map((c) => c.source)].filter((n) => n !== undefined))];
  const index = tracks.findIndex((item) => item.id === t.id);
  function shift(amount: number) {
    const near = tracks[index + amount];
    if (near) commit('Reorder channels', (p) => moveLane(p, t.id, near.id, amount > 0));
  }
  return (
    <>
      <div className="channel-name">
        <label>
          Name
          <input
            value={t.name}
            maxLength={110}
            onChange={(e) => change(t.id, { name: e.target.value }, 'Rename channel', 'name')}
            onBlur={() => {
              if (!t.name.trim())
                change(t.id, { name: t.kind === 'master' ? 'Master' : 'Channel' }, 'Rename channel', 'name');
              finishChange();
            }}
          />
        </label>
        {t.kind !== 'master' && (
          <>
            <Action icon={ArrowUp} label="Move up" disabled={index === 0} run={() => shift(-1)} />
            <Action icon={ArrowDown} label="Move down" disabled={index >= tracks.length - 2} run={() => shift(1)} />
          </>
        )}
      </div>
      <div className="track-colors">
        {palette.map((color) => (
          <button
            key={color}
            aria-label={'Set color ' + color}
            aria-pressed={t.color === color}
            style={{ backgroundColor: color }}
            onClick={() => change(t.id, { color }, 'Track color')}
          >
            {t.color === color && <Check size={15} />}
          </button>
        ))}
      </div>
      <div className="device-grid">
        {t.kind === 'audio' && (
          <label>
            Record input
            <select
              disabled={busy}
              value={t.input}
              onChange={(e) => change(t.id, { input: e.target.value }, 'Record input')}
            >
              {['default', ...inputChoices(Math.max(8, lastRoute()?.inputs ?? 0))].map((map) => (
                <option key={map} value={map}>
                  {inputLabel(map)}
                </option>
              ))}
            </select>
          </label>
        )}
        {t.kind !== 'master' && (
          <label>
            Output
            <select value={t.output} onChange={(e) => change(t.id, { output: e.target.value }, 'Route channel')}>
              {tracks
                .filter(
                  (d) => d.id === t.output || (!t.sends.some((s) => s.to === d.id) && canRoute(tracks, t.id, d.id)),
                )
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        {t.kind !== 'master' && (
          <label className={t.kind === 'audio' ? 'field-wide' : ''}>
            Channels
            <select
              value={t.channels ?? 2}
              title="Mono sums left and right before inserts. Recording uses the selected input."
              onChange={(e) => change(t.id, { channels: +e.target.value as 1 | 2 }, 'Channel format')}
            >
              <option value={1}>Mono · sum L + R</option>
              <option value={2}>Stereo</option>
            </select>
          </label>
        )}
        <FolderSelect track={t} />
        {t.kind === 'audio' && <AudioTimebase track={t} />}
      </div>
      <Slider
        label="Fader"
        lane="gain"
        value={fader.value}
        min={mutedDb}
        max={12}
        step={0.1}
        unit=" dB"
        update={fader.update}
      />
      <Slider label="Pan" lane="pan" value={balance.value} min={-100} max={100} update={balance.update} />
      <div className="studio-checks">
        <label data-lane-key="invert">
          <input
            type="checkbox"
            checked={polarity}
            disabled={!writing && !!invert?.length}
            onChange={() => {
              if (!ride(t.id, { invert: +!polarity })) mix(t.id, { invert: !strip.invert });
            }}
          />
          Invert polarity
        </label>
        {t.kind === 'audio' && (
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={t.armed}
              onChange={() => change(t.id, { armed: !t.armed }, 'Arm input')}
            />
            Arm for recording
          </label>
        )}
      </div>
      {lane.length > 0 && (
        <label>
          Clips
          <select
            disabled={busy}
            value=""
            onChange={(e) => {
              const clip = lane.find((c) => c.id === e.target.value);
              if (clip) {
                close();
                seek(clip.start);
                focusClip(clip, true);
              }
            }}
          >
            <option value="" disabled>
              Choose a clip to edit
            </option>
            {lane.map((c) => (
              <option key={c.id} value={c.id}>
                {timecode(c.start, true)} · {lib.get(c.source)?.name}
                {c.muted ? ' (muted)' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {t.kind === 'audio' ? (
        sources.map((id) => (
          <button
            className="studio-link document-link"
            disabled={busy}
            key={id}
            onClick={() => {
              close();
              showSource(id);
            }}
          >
            <Pencil size={14} />
            Edit {lib.get(id)?.name}
          </button>
        ))
      ) : (
        <div className="return-controls">
          {hasEdit && (
            <>
              <label>
                Signal source
                <select
                  value={edited ? 'edited' : 'live'}
                  onChange={(e) => change(t.id, { live: e.target.value === 'live' }, 'Select mix source')}
                >
                  <option value="edited">{stretched ? 'Stretched snapshot' : 'Editor audio'}</option>
                  <option value="live">Live routing</option>
                </select>
              </label>
              <p className="studio-note">
                {stretched
                  ? edited
                    ? 'The fader and inserts process the stretched snapshot. Switch to live routing to hear the inputs again.'
                    : 'Live routing is active. The snapshot and stretch pins are kept.'
                  : edited
                    ? 'The edit replaces the live sum. This fader and inserts process the edited version.'
                    : 'Inputs and sends feed this channel. Its Editor version is kept.'}
              </p>
            </>
          )}
          <div className="device-actions">
            <button
              className="studio-link"
              onClick={() => {
                close();
                void editOutput(t.id);
              }}
            >
              <Pencil size={15} />
              Open in Editor
            </button>
            {media && (
              <button
                className="studio-link"
                onClick={() => {
                  close();
                  void editOutput(t.id, true);
                }}
              >
                <RefreshCw size={14} />
                Refresh live mix
              </button>
            )}
          </div>
        </div>
      )}
      {t.kind !== 'master' && (
        <button
          className="remove-track"
          disabled={busy}
          onClick={() => {
            if (!window.confirm('Remove ' + t.name + ' and its clips from the Console? Source recordings stay open.'))
              return;
            close();
            commit('Remove ' + t.kind, (p) => removeTrack(p, t.id));
          }}
        >
          <Trash2 size={15} />
          Remove channel
        </button>
      )}
    </>
  );
}

function Sends({ track: t, strip }: { track: Track; strip: Strip }) {
  const tracks = useConsole((s) => s.project.tracks);
  const options = sendTargets(tracks, t.id);
  const time = useSendTime(strip);
  const writing = useRide(t.id);
  function edit(index: number, data: Partial<Send>, tag?: string) {
    const prefix = 'send.' + t.sends[index].to;
    if (data.pre != null && ride(t.id, { [prefix + '.pre']: +data.pre })) return;
    if (data.gain != null && ride(t.id, { [prefix + '.gain']: data.gain })) return;
    change(t.id, { sends: t.sends.map((s, i) => (i === index ? { ...s, ...data } : s)) }, 'Adjust send', tag);
  }
  function add(to?: string) {
    commit('Add send', (p) => appendSend(p, t.id, to));
  }
  return (
    <>
      {t.sends.map((s, i) => {
        const { gain, pre, levelLane, stageLane } = sendAt(s, strip, time);
        return (
          <div className="send-row" key={s.to}>
            <div>
              <select
                value={s.to}
                aria-label={'Destination ' + (i + 1)}
                onChange={(e) => edit(i, { to: e.target.value })}
              >
                {[tracks.find((d) => d.id === s.to), ...options].map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={'Send position ' + (i + 1)}
                data-lane-key={'send.' + s.to + '.pre'}
                disabled={!writing && !!stageLane}
                value={pre ? 'pre' : 'post'}
                onChange={(e) => edit(i, { pre: e.target.value === 'pre' })}
              >
                <option value="pre">Pre-fader</option>
                <option value="post">Post-fader</option>
              </select>
              <Action
                label="Remove send"
                icon={X}
                run={() => change(t.id, { sends: t.sends.filter((v) => v !== s) }, 'Remove send')}
              />
            </div>
            <Slider
              label="Send level"
              lane={'send.' + s.to + '.gain'}
              value={gain}
              disabled={!writing && !!levelLane}
              min={mutedDb}
              max={12}
              step={0.1}
              unit=" dB"
              update={(gain) => edit(i, { gain }, 'send' + i)}
            />
            {levelLane && (
              <button className="studio-link" onClick={() => automate(t.id, levelLane)}>
                Edit level automation
              </button>
            )}
            {stageLane && (
              <button className="studio-link" onClick={() => automate(t.id, stageLane)}>
                Edit pre-fader automation
              </button>
            )}
          </div>
        );
      })}
      <div className="send-buttons">
        {options.length > 0 && canAddSend(t) && (
          <button
            className="utility-button"
            onClick={() => add(options.find((d) => d.kind === 'aux')?.id ?? options[0].id)}
          >
            <Plus size={15} />
            Add send
          </button>
        )}
        <button className="utility-button" disabled={!canAddSend(t) || !canAddAux(tracks)} onClick={() => add()}>
          <Plus size={15} />
          Send to new aux
        </button>
      </div>
      <p className="studio-note">
        Pre-fader sends follow inserts and mute. Post-fader sends also follow level and pan. For shared effects set the
        aux insert to 100% wet.
      </p>
    </>
  );
}

function Automation({ t, strip }: { t: Track; strip: Strip }) {
  const tracks = useConsole((s) => s.project.tracks);
  const current = useConsole((s) => s.automation[t.id]);
  const [chosen, choose] = useState(current);
  const [page, setPage] = useState(0);
  const parameters = automationParameters(t, strip, tracks);
  const groups = new Map<string, typeof parameters>();
  for (const p of parameters) {
    if (!groups.has(p.group)) groups.set(p.group, []);
    groups.get(p.group).push(p);
  }
  const param = parameters.find((p) => p.key === chosen) ?? parameters[0];
  const { key, min, max, step, unit, toggle, choices } = param;
  const name = key === 'gain' || key === 'pan' ? key : param.label;
  const pending = usePendingLane(t.id, key);
  const points = strip.curves[key] ?? [];
  const update = (list: Point[]) => writePoints(t.id, key, list);
  // Only mount one page of inputs for freehand curves with many points.
  const limit = 40;
  const start = Math.min(page, Math.max(0, Math.ceil(points.length / limit) - 1)) * limit;
  const add = () => {
    const time = transport().seconds;
    const existing = points.find((p) => Math.abs(p.time - time) < 1e-6);
    const point = existing ?? { time, value: curveValue(param, points, time) };
    const result = existing ? points : withPoint(points, point);
    if (!existing) update(result);
    setPage(Math.floor(result.indexOf(point) / limit));
  };
  return (
    <>
      <label>
        Parameter
        <select
          value={key}
          onChange={(e) => {
            choose(e.target.value);
            setPage(0);
          }}
        >
          {[...groups].map(([group, entries]) => (
            <optgroup key={group} label={group}>
              {entries.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                  {strip.curves[p.key]?.length
                    ? ' · ' + strip.curves[p.key].length
                    : strip.bypassed?.[p.key]?.length
                      ? ' · Off'
                      : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {pending ? (
        <p>Pause playback to edit the recorded points.</p>
      ) : strip.bypassed?.[key] ? (
        <div className="device-actions">
          <button className="utility-button primary" onClick={() => update(strip.bypassed[key])}>
            Resume automation · {strip.bypassed[key].length} points
          </button>
          <button className="studio-link" onClick={() => update([])}>
            Clear {name}
          </button>
        </div>
      ) : (
        <div className="curve-group">
          <div className="device-actions">
            <button className="utility-button primary" onClick={() => automate(t.id, key)}>
              <Pencil size={14} /> Draw {name}
            </button>
            <button className="studio-link" disabled={!points.length} onClick={() => update([])}>
              Clear {name}
            </button>
          </div>
          <p className="studio-note">
            {key === 'gain' || key === 'pan'
              ? 'Points offset the channel setting.'
              : 'Points override the channel setting.'}
            {toggle || choices ? ' Values switch at each point.' : ''}
          </p>
          <button className="studio-link" onClick={add}>
            <Plus size={15} />
            Point at playhead
          </button>
          {points.length > limit && (
            <div className="device-actions">
              <button className="studio-link" disabled={!start} onClick={() => setPage(start / limit - 1)}>
                Previous
              </button>
              <span>
                {start + 1}–{Math.min(points.length, start + limit)} of {points.length}
              </span>
              <button
                className="studio-link"
                disabled={start + limit >= points.length}
                onClick={() => setPage(start / limit + 1)}
              >
                Next
              </button>
            </div>
          )}
          {points.slice(start, start + limit).map((p, n) => {
            const i = start + n;
            const set = (delta: Partial<Point>) => update(withPoint(points, { ...p, ...delta }, i));
            const id = key + ' point ' + (i + 1);
            return (
              <div className="point-row" key={id}>
                <Action
                  small
                  icon={LocateFixed}
                  label={'Go to ' + id}
                  run={() => {
                    seek(p.time);
                    close();
                  }}
                />
                <span className="slider-value">
                  <NumericEntry
                    label={'Time of ' + id}
                    value={p.time}
                    min={0}
                    max={maxTime}
                    step={0.001}
                    precision={6}
                    update={(time) => set({ time })}
                  />{' '}
                  s
                </span>
                <span className="slider-value">
                  {toggle || choices ? (
                    <select
                      aria-label={'Value of ' + id}
                      value={Math.round(p.value)}
                      onChange={(e) => set({ value: +e.target.value })}
                    >
                      {(choices ?? ['Off', 'On']).map((choice, i) => (
                        <option key={i} value={i}>
                          {choice}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <>
                      <NumericEntry
                        label={'Value of ' + id}
                        value={p.value}
                        min={min}
                        max={max}
                        step={step}
                        neutral={param.value}
                        precision={step < 0.01 ? 6 : 2}
                        update={(value) => set({ value })}
                      />
                      {unit}
                    </>
                  )}
                </span>
                <Action small icon={X} label={'Delete ' + id} run={() => update(points.filter((v) => v !== p))} />
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function ClipSettings({ clip: c }: { clip: Clip }) {
  const lib = useConsole((s) => s.library);
  const media = lib.get(c.source);
  const tracks = useConsole((s) => s.project.tracks);
  const length = clipLength(c, lib);
  const available = clipSourceDuration(c, lib);
  const step = 0.001;
  return (
    <Dialog
      className="timeline-detail"
      title="Clip settings"
      icon={<AudioLines />}
      close={close}
      footer={
        <>
          <button
            className="studio-link"
            onClick={() => {
              close();
              showSource(c.source);
            }}
          >
            <Pencil size={15} />
            Open in Editor
          </button>
          <button className="utility-button primary" onClick={close}>
            Done
          </button>
        </>
      }
    >
      <p className="studio-note clip-file">{media.name}</p>
      <label>
        Track
        <select value={c.track} onChange={(e) => updateClip(c.id, { track: e.target.value })}>
          {tracks
            .filter((t) => t.kind === 'audio')
            .map((t) => (
              <option value={t.id} key={t.id}>
                {t.name}
              </option>
            ))}
        </select>
      </label>
      <NumberField
        label="Timeline start"
        value={c.start}
        min={0}
        max={maxTime}
        step={step}
        precision={6}
        unit="s"
        update={(start) => updateClip(c.id, { start })}
      />
      <NumberField
        label="Source offset"
        value={c.offset}
        min={0}
        max={Math.max(0, available - step)}
        step={step}
        precision={6}
        unit="s"
        update={(offset) => updateClip(c.id, { offset })}
      />
      <NumberField
        label="Length"
        value={length}
        min={step}
        max={available - c.offset}
        step={step}
        precision={6}
        unit="s"
        update={(length) => updateClip(c.id, { length })}
      />
      <button className="studio-link" onClick={() => updateClip(c.id, { offset: 0, length: null })}>
        Restore full source
      </button>
      <Slider
        label="Clip gain"
        value={c.gain}
        unit=" dB"
        min={mutedDb}
        max={12}
        step={0.1}
        update={(gain) => updateClip(c.id, { gain }, 'gain')}
      />
      <div className="device-grid">
        {(['fadeIn', 'fadeOut'] as const).map((key) => (
          <Slider
            key={key}
            label={key === 'fadeIn' ? 'Fade in' : 'Fade out'}
            value={Math.min(c[key], length)}
            min={0}
            max={length}
            step={step}
            unit=" s"
            update={(value) => updateClip(c.id, { [key]: value }, key)}
          />
        ))}
      </div>
      <div className="clip-control-row">
        {(['mute', 'copy', 'cut', 'duplicate', 'delete'] as const).map((action) => (
          <button
            className="desk-button"
            key={action}
            onClick={() => {
              clipAction(action);
              close();
            }}
          >
            {action === 'mute' && c.muted ? 'Unmute' : action}
          </button>
        ))}
      </div>
    </Dialog>
  );
}

export function Inspector() {
  const { inspector, detail, selectedMarker, loopDialog } = useDesk();
  const project = useConsole((s) => (inspector ? monitorProject(s) : s.project));
  const lib = useConsole((s) => s.library);
  const clip = project.clips.find((c) => c.id === detail);
  const t = project.tracks.find((t) => t.id === inspector?.id);
  const marker = project.markers.find((m) => m.id === selectedMarker);
  if (marker)
    return (
      <Dialog
        className="timeline-detail"
        title="Marker"
        icon={<Bookmark />}
        close={close}
        footer={
          <>
            <button
              className="remove-track"
              onClick={() => {
                commit('Remove marker', (p) => ({ ...p, markers: p.markers.filter((m) => m.id !== marker.id) }));
                close();
              }}
            >
              Remove
            </button>
            <button className="utility-button primary" onClick={close}>
              Done
            </button>
          </>
        }
      >
        <label>
          Name
          <input
            value={marker.name}
            onBlur={finishChange}
            maxLength={60}
            onChange={(e) =>
              commit(
                'Name marker',
                (p) => ({
                  ...p,
                  markers: p.markers.map((m) => (m.id === marker.id ? { ...m, name: e.target.value || 'Marker' } : m)),
                }),
                'marker',
              )
            }
          />
        </label>
        <NumberField
          label="Time"
          value={marker.time}
          min={0}
          max={maxTime}
          unit="s"
          step={0.001}
          precision={4}
          update={(time) =>
            commit('Move marker', (p) => ({
              ...p,
              markers: p.markers.map((m) => (m.id === marker.id ? { ...m, time } : m)).sort((a, b) => a.time - b.time),
            }))
          }
        />
      </Dialog>
    );
  if (loopDialog && project.range)
    return (
      <Dialog
        className="timeline-detail"
        title="Time range"
        icon={<GripVertical />}
        close={close}
        footer={
          <button className="utility-button primary" onClick={close}>
            Done
          </button>
        }
      >
        <NumberField
          label="Start"
          value={project.range.start}
          min={0}
          max={project.range.end - 0.001}
          unit="s"
          step={0.001}
          precision={5}
          update={(start) => commit('Range start', (p) => ({ ...p, range: { ...p.range, start } }))}
        />
        <NumberField
          label="End"
          value={project.range.end}
          min={project.range.start + 0.001}
          max={maxTime}
          unit="s"
          step={0.001}
          precision={5}
          update={(end) => commit('Range end', (p) => ({ ...p, range: { ...p.range, end } }))}
        />
        <label>
          <input
            type="checkbox"
            checked={project.loop}
            onChange={() => commit('Loop range', (p) => ({ ...p, loop: !p.loop }))}
          />
          Loop range
        </label>
      </Dialog>
    );
  if (clip) return <ClipSettings clip={clip} />;
  if (!t) return null;
  const { section } = inspector;
  const strip = stripFor(t, lib);
  if (section === 'Inserts')
    return <InsertDialog track={t} strip={strip} id={inspector.insert ?? 'eq'} close={close} />;
  return (
    <Dialog
      title={t.name || 'Channel'}
      icon={<SlidersHorizontal />}
      close={close}
      className="channel-dialog"
      trackId={t.id}
      footer={
        <>
          <span className="channel-kind" style={{ '--strip': t.color } as CSSProperties}>
            {t.kind}
          </span>
          <button className="utility-button primary" onClick={close}>
            Done
          </button>
        </>
      }
    >
      <div className="channel-sections">
        {(['Channel', 'Sends', 'Automation'] as InspectorSection[])
          .filter((s) => s !== 'Sends' || t.kind !== 'master')
          .map((s) => (
            <button key={s} aria-pressed={section === s} onClick={() => inspect(t.id, s)}>
              {s}
            </button>
          ))}
      </div>
      {section === 'Channel' ? (
        <Channel track={t} strip={strip} />
      ) : section === 'Sends' ? (
        <Sends track={t} strip={strip} />
      ) : (
        <Automation t={t} strip={strip} />
      )}
    </Dialog>
  );
}
