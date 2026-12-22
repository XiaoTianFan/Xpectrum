import { StretchToolbar } from './StretchLane';
import { useState, useRef } from 'react';
import {
  BetweenHorizontalStart,
  ChevronDown,
  Eraser,
  MousePointer2,
  Pencil,
  Slash,
  Spline,
  SquareDashed,
  Timer,
  Waves,
  X,
} from 'lucide-react';
import { Dialog, Popover } from './Controls';
import { adjust, useDesk, clipAction } from './desk';
import { maxRowHeight } from './timelineGestures';
import { commit, useConsole, setSession } from '../../lib/console/session';
import { timecode } from '../../lib/console/model';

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

export function DrawingTools() {
  const active = useDesk((s) => s.drawTool);
  return (
    <span className="timeline-group draw-buttons" role="group" aria-label="Curve tools">
      {drawing.map(([id, label, Icon]) => (
        <button
          key={id}
          title={label}
          aria-label={label}
          aria-pressed={active === id}
          onClick={() => adjust({ drawTool: id, regionTool: false })}
        >
          <Icon size={16} />
        </button>
      ))}
    </span>
  );
}

function RegionSummary() {
  const region = useConsole((s) => s.region);
  const [open, setOpen] = useState(false);
  const pointer = useRef<{ x: number; y: number; id: number }>();
  const clear = () => {
    setOpen(false);
    setSession({ region: undefined });
    adjust({ regionTool: false });
  };
  const tracksInSession = useConsole((s) => s.project.tracks);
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
        {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'} · {timecode(end - start, true)}
        <ChevronDown size={14} />
      </button>
      <button
        aria-label="Clear region"
        title="Clear region"
        onClick={clear}
        onPointerDown={(e) => {
          pointer.current =
            e.pointerType === 'touch' && e.isPrimary ? { x: e.clientX, y: e.clientY, id: e.pointerId } : undefined;
        }}
        onPointerCancel={() => {
          pointer.current = undefined;
        }}
        onPointerUp={(e) => {
          // Following an edge drag, mobile Chromium can deliver the full
          // pointer gesture but suppress the compatibility click.
          const start = pointer.current;
          pointer.current = undefined;
          if (start?.id === e.pointerId && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 7) clear();
        }}
      >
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

export function TimelineTools({ height, minimum }: { height: number; minimum: number }) {
  const { viewMode, regionTool } = useDesk();
  const [anchor, set] = useState<DOMRect>();
  return (
    <div className="timeline-tools" data-view={viewMode}>
      <span className="timeline-group track-views" role="group" aria-label="Track view">
        {modes.map(([key, label, Icon]) => (
          <button
            key={key}
            aria-pressed={viewMode === key}
            title={label}
            aria-label={label}
            onClick={() => adjust({ viewMode: key, regionTool: false, showOutputs: true })}
          >
            <Icon size={16} />
            <span>{label}</span>
          </button>
        ))}
      </span>
      <button
        title="Region · Alt-drag or hold for two seconds"
        aria-label="Select region"
        aria-pressed={regionTool}
        onClick={() => adjust({ regionTool: !regionTool })}
      >
        <SquareDashed size={17} />
        <span>Region</span>
      </button>
      <RegionSummary />
      {viewMode === 'automation' && <DrawingTools />}
      {viewMode === 'stretch' && <StretchToolbar draw={<DrawingTools />} />}
      <i />
      <button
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
          <button onClick={() => adjust({ rowHeight: undefined })}>Automatic height</button>
          <button onClick={() => adjust({ rowHeight: undefined, zoom: 1, offset: 0 })}>Fit both axes</button>
          <small>Ctrl + scroll zooms time. Add Shift for track height.</small>
        </Popover>
      )}
    </div>
  );
}
