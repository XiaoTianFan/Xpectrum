import { displayedTracks, resetLaneSizes } from '../../lib/console/trackLayout';
import { useState } from 'react';
import {
  BetweenHorizontalStart,
  ChevronDown,
  Eraser,
  MousePointer2,
  Pencil,
  Paintbrush,
  Slash,
  Spline,
  SquareDashed,
  Timer,
  Waves,
  X,
} from 'lucide-react';
import { Dialog, Popover, tapAfterDrag } from './Controls';
import { adjust, useDesk, clipAction, chooseTrackView } from './desk';
import { maxRowHeight } from './timelineGestures';
import { commit, useConsole, setSession, setLaneTools, type TrackView } from '../../lib/console/session';
import { timecode, type Track } from '../../lib/console/model';

const modes = [
  ['arrange', 'Arrange', Waves],
  ['automation', 'Automation', Spline],
  ['stretch', 'Time stretch', Timer],
] as const;
const drawing = [
  ['point', 'Add or move points', MousePointer2],
  ['pencil', 'Draw freehand', Pencil],
  ['line', 'Draw straight line', Slash],
  ['erase', 'Erase points', Eraser],
] as const;

type TrackViewProps = { track: Track; mode: TrackView };

// When space is tight, the numbered badge doubles as the return to
// Arrange. Keep M / S, arm and the other view switches at least 24 px.
export function ArrangeBadge({ track, index, mode }: TrackViewProps & { index: number }) {
  return (
    <button
      className="arrange-badge"
      type="button"
      title={'Arrange · ' + track.name}
      aria-label={'Arrange · ' + track.name}
      aria-pressed={mode === 'arrange'}
      onClick={() => chooseTrackView(track.id, 'arrange')}
    >
      {index + 1}
    </button>
  );
}

export function TrackViews({ track, mode, narrow }: TrackViewProps & { narrow: boolean }) {
  return (
    <span className="track-views" role="group" aria-label={'Track view · ' + track.name}>
      {modes.slice(narrow ? 1 : 0).map(([key, label, Icon]) => (
        <button
          type="button"
          key={key}
          data-mode={key}
          title={label + ' · ' + track.name}
          aria-label={label + ' · ' + track.name}
          aria-pressed={mode === key}
          onClick={(e) => {
            e.stopPropagation();
            chooseTrackView(track.id, mode === key ? 'arrange' : key);
          }}
        >
          <Icon size={15} />
        </button>
      ))}
    </span>
  );
}

const automationDrawing = [
  drawing[0],
  ['select', 'Select points in range', SquareDashed],
  ['pencil', 'Draw freehand', Paintbrush],
  drawing[2],
  drawing[3],
] as const;
export function DrawingTools({ track, automation = false }: { track: Track; automation?: boolean }) {
  const tools = automation ? automationDrawing : drawing;
  const active = useConsole((s) => s.laneTools[track.id]?.[automation ? 'automationTool' : 'drawing'] ?? 'point');
  const [anchor, set] = useState<DOMRect>();
  const [, label, Icon] = tools.find(([id]) => id === active);
  return (
    <>
      <button
        className="drawing-picker"
        onTouchStart={tapAfterDrag}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-label={'Curve tools · ' + track.name}
        title={label + ' · Choose drawing tool'}
        onClick={(e) => set(e.currentTarget.getBoundingClientRect())}
      >
        <Icon size={15} />
        <ChevronDown size={11} />
      </button>
      {anchor && (
        <Popover title="Curve tools" className="curve-tools" anchor={anchor} close={() => set(undefined)}>
          {tools.map(([id, name, Symbol]) => (
            <button
              key={id}
              aria-pressed={active === id}
              aria-label={name}
              onClick={() => {
                setLaneTools(track.id, automation || id === 'select' ? { automationTool: id } : { drawing: id });
                setSession({ track: track.id, pointSelection: undefined, region: undefined });
                adjust({ regionTool: false });
                set(undefined);
              }}
            >
              <Symbol size={16} />
              {automation && id === 'pencil' ? 'Brush · draw freehand' : name}
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

function RegionSummary() {
  const region = useConsole((s) => s.region);
  const [open, setOpen] = useState(false);
  const clear = () => {
    setOpen(false);
    setSession({ region: undefined });
    adjust({ regionTool: false });
  };
  const tracksInSession = useConsole((s) => displayedTracks(s.project));
  if (!region) return null;
  const { start, end, tracks } = region;
  const audioOrMidi = tracksInSession.some((t) => tracks.includes(t.id) && (t.kind === 'audio' || t.instrument));
  return (
    <span className="timeline-group region-summary">
      <button
        onClick={() => setOpen(true)}
        aria-label="Region settings"
        title={timecode(start, true) + ' – ' + timecode(end, true)}
      >
        <span>
          {tracks.length}
          <span className="region-duration">
            {' '}
            {tracks.length === 1 ? 'track' : 'tracks'} · {timecode(end - start, true)}
          </span>
        </span>
        <ChevronDown size={14} />
      </button>
      <button aria-label="Clear region" title="Clear region" onClick={clear} onTouchStart={tapAfterDrag}>
        <X size={15} />
      </button>
      {open && (
        <Dialog title="Selected region" icon={<SquareDashed />} close={() => setOpen(false)}>
          <span className="region-tracks">
            {tracksInSession
              .filter((t) => tracks.includes(t.id))
              .map((t) => (
                <b key={t.id} style={{ color: t.color }}>
                  {t.name}
                </b>
              ))}
          </span>
          <div className="track-options">
            {(['start', 'end'] as const).map((k) => (
              <label key={k}>
                {k === 'start' ? 'Start (s)' : 'End (s)'}
                <input
                  type="number"
                  min={k === 'start' ? 0 : start + 0.001}
                  max={k === 'start' ? end - 0.001 : 86400}
                  step={0.001}
                  defaultValue={region[k].toFixed(3)}
                  onBlur={(e) => {
                    const n = +e.currentTarget.value;
                    if (Number.isFinite(n) && n >= 0 && n <= 86400 && (k === 'start' ? n < end : n > start))
                      setSession({ region: { ...region, [k]: n } });
                    else e.currentTarget.value = region[k].toFixed(3);
                  }}
                />
              </label>
            ))}
          </div>
          {audioOrMidi && (
            <div className="track-options">
              {(
                [
                  ['split', 'Split at edges'],
                  ['duplicate', 'Duplicate'],
                  ['copy', 'Copy'],
                  ['cut', 'Cut'],
                  ['delete', 'Delete contents'],
                ] as const
              ).map(([action, name]) => (
                <button
                  key={action}
                  className="desk-button"
                  type="button"
                  onClick={() => {
                    clipAction(action);
                    setOpen(false);
                    adjust({ regionTool: false });
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          <button
            className="desk-button"
            onClick={() => {
              commit('Loop region', (p) => ({ ...p, range: { start, end }, loop: true }));
              setOpen(false);
            }}
          >
            Set playback loop to region
          </button>
        </Dialog>
      )}
    </span>
  );
}

export type LaneSize = { height: number; minimum: number };
export function RegionTools() {
  const regionTool = useDesk((s) => s.regionTool);
  return (
    <div className="region-tools">
      <button
        className="desk-button region-toggle"
        title="Region · Alt-drag or hold for two seconds"
        onTouchStart={tapAfterDrag}
        aria-label="Select region"
        aria-pressed={regionTool}
        onClick={() => {
          setSession({ pointSelection: undefined });
          adjust({ regionTool: !regionTool });
        }}
      >
        <SquareDashed size={17} />
        <span>Region</span>
      </button>
      <RegionSummary />
    </div>
  );
}

export function TrackHeight({ height, minimum }: LaneSize) {
  const resized = useConsole((s) => !!s.project.trackSizes || !!s.project.videos?.some((v) => v.heightScale));
  const clearSizes = () => commit('Reset track heights', resetLaneSizes);
  const [anchor, set] = useState<DOMRect>();
  return (
    <>
      <button
        className="desk-button height-launch"
        title="Track height"
        aria-label="Track height"
        onClick={(e) => set(e.currentTarget.getBoundingClientRect())}
      >
        <BetweenHorizontalStart size={17} />
        <span>{height} px</span>
      </button>
      {anchor && (
        <Popover title="Track height" anchor={anchor} close={() => set(undefined)} className="height-menu">
          <label>
            Track height · {height} px
            <input
              type="range"
              aria-label="Track height"
              min={minimum}
              max={maxRowHeight}
              value={height}
              onChange={(e) => adjust({ rowHeight: +e.target.value })}
            />
          </label>
          {resized && <button onClick={clearSizes}>Reset individual heights</button>}
          <button onClick={() => adjust({ rowHeight: undefined })}>Automatic height</button>
          <button
            onClick={() => {
              clearSizes();
              adjust({ rowHeight: undefined, zoom: 1, offset: 0 });
            }}
          >
            Fit both axes
          </button>
          <small>Drag the bottom of a track header to resize it. Double-tap the edge to reset.</small>
        </Popover>
      )}
    </>
  );
}
