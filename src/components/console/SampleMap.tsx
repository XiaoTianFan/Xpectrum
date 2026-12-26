import { ride, useRide } from './liveControls';
import type { SampleWindow } from '../../lib/console/samplerWindow';
import { tapAfterDrag } from './Controls';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Maximize, Minus, Plus, Scissors, Trash2, ZoomIn, Hand } from 'lucide-react';
import { PcmAudio } from '../../lib/dsp/pcm';
import { clamp, type Track } from '../../lib/console/model';
import { sampleRange, sliceEnd, sliceLimit, type SamplerPatch } from '../../lib/console/sampler';
import { nearZero } from '../../lib/console/sampleAnalysis';
import { finishChange } from '../../lib/console/session';
import { observeSample } from '../../lib/console/sampleScope';
import { useTransport } from '../../lib/console/transport';
import { Waveform } from './Waveform';
import { editSample } from './samplerEdit';

type Marker = 'start' | 'end' | 'loopIn' | 'loopOut' | number;
type View = { left: number; length: number };
type Drag = {
  origin: SamplerPatch;
  x: number;
  at: number;
  marker?: Marker;
  view: View;
  moved?: boolean;
  pan: boolean;
  pinch?: number;
};
export function SampleMap({
  track,
  index,
  select,
  audition,
  snap,
  setSnap,
  proposed,
  looping,
  reverse,
  span,
}: {
  track: Track;
  index: number;
  select: (i: number) => void;
  audition: (i: number) => void;
  snap: boolean;
  setSnap: (snap: boolean) => void;
  proposed: number[];
  looping: boolean;
  reverse: boolean;
  span: SampleWindow;
  key?: string;
}) {
  const { sampler: p, sample: s } = track.instrument;
  const pcm = useMemo(() => PcmAudio.fromChannels(s.planes, s.rate), [s]);
  const sliced = p.mode !== 'keys';
  const writing = useRide(track.id);
  const automated = (key: Marker) =>
    !writing && !sliced && typeof key === 'string' && !!track.mix.curves['sampler.' + key]?.length;
  const trimMotion = automated('start') || automated('end');
  const [tool, pick] = useState<'edit' | 'pan' | 'cut'>('edit');
  const [view, setView] = useState<View>({ left: 0, length: s.frames });
  const { left, length } = view,
    end = left + length,
    right = s.frames - length;
  const el = useRef<HTMLDivElement>(null);
  const markers = useRef<SVGPathElement>(null);
  const bounds = useRef(view);
  useEffect(() => {
    bounds.current = view;
  }, [view]);
  useEffect(() => {
    function draw(frames?: Int32Array) {
      const { left, length } = bounds.current;
      let path = '';
      if (frames)
        for (let i = 0; i < frames.length && frames[i] >= 0; i++) {
          const delta = frames[i] - left;
          if (delta >= 0 && delta < length) path += 'M' + ((delta * 4096) / length).toFixed(2) + ' 0v100';
        }
      const node = markers.current;
      if (node && node.getAttribute('d') !== path) node.setAttribute('d', path);
    }
    const stop = observeSample(track.id, draw);
    const off = useTransport.subscribe((s, old) => {
      if (s.phase !== old.phase) draw();
    });
    return () => {
      stop();
      off();
    };
  }, [track.id]);
  const fingers = useRef(new Map<number, number>()).current;
  const motion = useRef<Drag>(null);
  const chosen = p.slices[index]?.frame ?? p.start;
  const after = sliceEnd(p, index);
  const x = (i: number) => ((i - left) * 100) / length + '%';
  const visible = (f: number) => f >= left && f <= end;
  const pos = (f: number) => clamp((f - left) / length, 0, 1);
  const short = Math.min(s.frames, 32);
  const place = (frame: number, alpha: number, span: number) => {
    const length = clamp(span, short, s.frames);
    setView({ length, left: clamp(frame - alpha * length, 0, s.frames - length) });
  };
  function zoom(factor: number, at = 0.5) {
    place(left + at * length, at, length / factor);
  }
  function focus() {
    const start = sliced ? chosen : span.start,
      stop = sliced ? after : span.end;
    place((start + stop) / 2, 0.5, (stop - start) * 1.14);
  }
  useEffect(() => {
    const graph = el.current;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = graph.getBoundingClientRect();
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))
        place(left + ((e.deltaX || e.deltaY) * length) / r.width, 0, length);
      else zoom(Math.exp(-clamp(e.deltaY, -300, 300) * 0.004), (e.clientX - r.x) / r.width);
    };
    graph.addEventListener('wheel', wheel, { passive: false });
    return () => graph.removeEventListener('wheel', wheel);
  }, [left, length]);
  const frame = (v: number, lo: number, hi: number) => (snap ? nearZero(s, v, lo, hi) : clamp(Math.round(v), lo, hi));
  function cut(at: number) {
    const i = p.slices.reduce((k, c, j) => (c.frame <= at ? j : k), 0);
    if (!sliced || p.slices.length >= sliceLimit || at <= p.start || at >= p.end || p.slices[i].frame === at) return;
    const position = frame(at, p.slices[i].frame + 1, sliceEnd(p, i) - 1);
    const slices = p.slices.slice();
    slices.splice(i + 1, 0, { ...p.slices[i], frame: position });
    editSample(track, { slices }, undefined, 'Split sample');
    select(i + 1);
  }
  function moveMarker(key: Marker, at: number) {
    if (automated(key)) return;
    if (writing && !sliced && typeof key === 'string') {
      const lo =
        key === 'start' ? 0 : key === 'loopOut' ? span.loopIn + 1 : key === 'end' ? span.start + 1 : span.start;
      const hi =
        key === 'end' ? s.frames : key === 'loopIn' ? span.loopOut - 1 : key === 'start' ? span.end - 1 : span.end;
      if (ride(track.id, { ['sampler.' + key]: frame(at, lo, hi) / s.rate })) return;
    }
    if (typeof key === 'number') {
      const lower = p.slices[key - 1].frame + 1;
      const slices = p.slices.slice();
      slices[key] = { ...slices[key], frame: frame(at, lower, sliceEnd(p, key) - 1) };
      editSample(track, { slices }, 'boundary');
    } else if (key === 'start') {
      // The start handle cannot unintentionally discard the next slice.
      const f = frame(at, 0, sliced ? sliceEnd(p, 0) - 1 : p.end - 1);
      editSample(track, sampleRange(motion.current?.origin ?? p, f, p.end), 'boundary');
    } else if (key === 'end') {
      const f = frame(at, (sliced ? p.slices.at(-1).frame : p.start) + 1, s.frames);
      editSample(track, sampleRange(motion.current?.origin ?? p, p.start, f), 'boundary');
    } else {
      editSample(
        track,
        { [key]: key === 'loopIn' ? frame(at, p.start, p.loopOut - 1) : frame(at, p.loopIn + 1, p.end) },
        'boundary',
      );
    }
  }
  function point(clientX: number) {
    const r = el.current.getBoundingClientRect();
    return clamp((clientX - r.x) / r.width, 0, 1);
  }
  function down(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button > 2 || fingers.size >= 2) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const x = point(e.clientX);
    fingers.set(e.pointerId, x);
    if (fingers.size === 2) {
      const [a, b] = [...fingers.values()],
        mid = (a + b) * 0.5;
      motion.current = {
        origin: p,
        x: mid,
        at: left + length * mid,
        view,
        pan: false,
        pinch: Math.max(0.01, Math.abs(a - b)),
      };
      return;
    }
    let marker: Marker;
    const node = (e.target as HTMLElement).closest<HTMLElement>('[data-marker]');
    if (node) {
      const label = node.dataset.marker;
      marker = Number.isNaN(+label) ? (label as Marker) : +label;
      if (typeof marker === 'number') select(marker);
    }
    const at =
      marker === undefined
        ? Math.round(left + x * length)
        : typeof marker === 'number'
          ? p.slices[marker].frame
          : writing && !sliced
            ? span[marker]
            : p[marker];
    motion.current = { origin: p, x, at, view, marker, pan: tool === 'pan' || e.button !== 0 || e.shiftKey };
  }
  function move(e: ReactPointerEvent<HTMLDivElement>) {
    const d = motion.current;
    if (!d || !fingers.has(e.pointerId)) return;
    const x = point(e.clientX);
    fingers.set(e.pointerId, x);
    if (d.pinch) {
      if (fingers.size < 2) return;
      const [a, b] = [...fingers.values()];
      place(d.at, 0.5 * (a + b), (d.view.length * d.pinch) / Math.max(0.01, Math.abs(a - b)));
      return;
    }
    const delta = (x - d.x) * d.view.length;
    if (!d.moved && Math.abs(x - d.x) * el.current.clientWidth < 3) return;
    d.moved = true;
    if (d.pan) place(d.view.left - delta, 0, d.view.length);
    else if (d.marker !== undefined) moveMarker(d.marker, Math.round(d.at + delta));
    else if (!sliced && !trimMotion) {
      const a = frame(d.at, 0, s.frames - 1),
        b = frame(d.at + delta, 0, s.frames);
      if (
        writing &&
        a !== b &&
        ride(track.id, { 'sampler.start': Math.min(a, b) / s.rate, 'sampler.end': Math.max(a, b) / s.rate })
      )
        return;
      if (a !== b) editSample(track, sampleRange(d.origin, Math.min(a, b), Math.max(a, b)), 'sample trim');
    } else if (right) place(d.view.left - delta, 0, d.view.length);
  }
  function up(e: ReactPointerEvent<HTMLDivElement>) {
    if (!fingers.delete(e.pointerId) || fingers.size) return;
    const d = motion.current;
    motion.current = null;
    finishChange();
    if (!d || d.moved || d.pinch || d.pan || d.marker !== undefined || e.type !== 'pointerup') return;
    const at = d.at;
    if (at < span.start || at >= span.end) return;
    if (sliced && (tool === 'cut' || e.ctrlKey || e.metaKey)) cut(at);
    else {
      const i = sliced ? p.slices.reduce((k, c, j) => (c.frame <= at ? j : k), 0) : 0;
      select(i);
      audition(i);
    }
  }
  function flag(key: Marker, f: number, label: string, kind: string) {
    return (
      visible(f) && (
        <div
          role="slider"
          key={key}
          tabIndex={0}
          aria-label={typeof key === 'number' ? 'Move slice ' + (key + 1) : 'Move ' + key}
          aria-valuenow={f}
          aria-valuemin={0}
          aria-valuemax={s.frames}
          title={label + ' · ' + (f / s.rate).toFixed(4) + ' s'}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            e.stopPropagation();
            moveMarker(key, f + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 100 : 1));
          }}
          onKeyUp={finishChange}
          onBlur={finishChange}
          className={'sample-flag ' + kind + (pos(f) > 0.94 ? ' flip' : '')}
          data-marker={key}
          data-lane-key={typeof key === 'string' && !sliced ? 'sampler.' + key : undefined}
          aria-disabled={automated(key)}
          style={{ left: x(f) }}
        >
          <span>{label}</span>
        </div>
      )
    );
  }
  return (
    <>
      <div className="sample-map-controls">
        <strong>
          {s.channels === 1 ? 'Mono' : 'Stereo'} · {s.rate / 1000} kHz · {(s.frames / s.rate).toFixed(2)} s
        </strong>
        <label className="sample-snap">
          <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
          Zero crossings
        </label>
        <button
          onTouchStart={tapAfterDrag}
          aria-pressed={tool === 'pan'}
          aria-label="Pan sample"
          title="Pan sample"
          onClick={() => pick(tool === 'pan' ? 'edit' : 'pan')}
        >
          <Hand size={15} />
        </button>
        {sliced && (
          <>
            <button
              onTouchStart={tapAfterDrag}
              disabled={p.slices.length >= sliceLimit}
              aria-pressed={tool === 'cut'}
              onClick={() => pick(tool === 'cut' ? 'edit' : 'cut')}
              title="Click the waveform to insert markers"
            >
              <Scissors size={15} />
              Split
            </button>
            <button
              onTouchStart={tapAfterDrag}
              disabled={!index}
              onClick={() => {
                editSample(track, { slices: p.slices.filter((_, i) => i !== index) }, undefined, 'Remove slice marker');
                select(index - 1);
              }}
              title="Remove selected marker"
              aria-label="Remove selected marker"
            >
              <Trash2 size={15} />
            </button>
          </>
        )}
        <button
          onTouchStart={tapAfterDrag}
          onClick={() => zoom(0.5)}
          disabled={length >= s.frames}
          aria-label="Zoom sample out"
        >
          <Minus size={15} />
        </button>
        <button
          onTouchStart={tapAfterDrag}
          onClick={() => zoom(2)}
          disabled={length <= short}
          aria-label="Zoom sample in"
        >
          <Plus size={15} />
        </button>
        <button onTouchStart={tapAfterDrag} onClick={focus} title="Zoom to selection" aria-label="Zoom to selection">
          <ZoomIn size={15} />
        </button>
        <button
          onTouchStart={tapAfterDrag}
          onClick={() => place(0, 0, s.frames)}
          title="Fit waveform"
          aria-label="Fit waveform"
        >
          <Maximize size={15} />
        </button>
      </div>
      <div
        className="sample-map"
        ref={el}
        data-tool={tool}
        role="group"
        aria-label="Sample waveform"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onLostPointerCapture={up}
      >
        <div className="sample-time">
          {Array.from({ length: 5 }, (_, i) => (
            <span key={i}>{((left + (length * i) / 4) / s.rate).toFixed(length / s.rate < 0.25 ? 4 : 2)}s</span>
          ))}
        </div>
        <div className="sample-waves">
          <svg className="sample-heads" viewBox="0 0 4096 100" aria-hidden preserveAspectRatio="none">
            <path ref={markers} vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="sample-span" style={{ left: 0, right: 100 - 100 * pos(span.start) + '%' }} />
          <div className="sample-span" style={{ left: x(Math.min(end, Math.max(left, span.end))), right: 0 }} />
          {(sliced || looping) && (
            <div
              className={sliced ? 'sample-pad-highlight' : 'sample-loop-highlight'}
              style={{
                left: pos(sliced ? chosen : span.loopIn) * 100 + '%',
                right: 100 - 100 * pos(sliced ? after : span.loopOut) + '%',
              }}
            />
          )}
          <Waveform
            audio={pcm}
            offset={left / s.rate}
            duration={length / s.rate}
            from={0}
            to={1}
            scale={s.rate / length}
            color="#1745b6"
            gain={0}
            fadeIn={0}
            fadeOut={0}
          />
          {flag('start', span.start, 'In', 'in')}
          {flag('end', span.end, 'Out', 'out')}
          {looping && (
            <>
              {flag('loopIn', span.loopIn, 'Loop', 'loop')}
              {flag('loopOut', span.loopOut, 'End', 'loop')}
              {!!p.crossfade && (
                <div
                  className="sample-cross"
                  style={{
                    left: x(
                      reverse
                        ? span.loopIn
                        : span.loopOut - Math.min(s.rate * p.crossfade * 0.001, (span.loopOut - span.loopIn) / 2),
                    ),
                    width:
                      (100 * Math.min(s.rate * p.crossfade * 0.001, (span.loopOut - span.loopIn) / 2)) / length + '%',
                  }}
                />
              )}
            </>
          )}
          {sliced &&
            tool !== 'cut' &&
            proposed.map((frame) =>
              visible(frame) ? (
                <div key={frame} className="sample-suggestion" style={{ left: x(frame) }} aria-hidden />
              ) : null,
            )}
          {sliced &&
            p.slices.map((slice, i) =>
              i ? flag(i, slice.frame, String(i + 1), i === index ? 'marker chosen' : 'marker') : null,
            )}
        </div>
      </div>
      {right > 0 && (
        <input
          className="sample-scroll"
          aria-label="Scroll sample"
          type="range"
          min={0}
          max={right}
          step={1}
          value={left}
          onChange={(e) => place(+e.target.value, 0, length)}
        />
      )}
      <div className="sample-hint">
        {sliced
          ? tool === 'cut'
            ? 'Tap to split. Drag a numbered marker to move the cut.'
            : proposed.length
              ? 'Dashed lines preview new cuts. Choose Create to map them to pads.'
              : 'Tap a region to hear it. Drag the numbered markers or use Split to add one.'
          : trimMotion
            ? 'Automated trim follows the next note. Hold a marker to edit its lane.'
            : 'Drag to trim. Tap to audition. Pinch or scroll to zoom.'}
        <button
          onTouchStart={tapAfterDrag}
          onClick={() => editSample(track, sampleRange(p, 0, s.frames), undefined, 'Restore sample range')}
          disabled={trimMotion || (!p.start && p.end === s.frames)}
        >
          Reset trim
        </button>
      </div>
    </>
  );
}
