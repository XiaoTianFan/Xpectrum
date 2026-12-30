import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { RowEdge, orderKey, orderPointer } from './TrackLayout';
import { FileVideo, MonitorPlay, VideoOff } from 'lucide-react';
import { useAppStore } from '../../store';
import type { VideoSource } from '../../lib/importAudio';
import { clamp, snapped, timecode, type Media } from '../../lib/console/model';
import { commit, session } from '../../lib/console/session';
import { seek, stopConsole, transport } from '../../lib/console/transport';
import { adjustVideo, enableVideo, type VideoLane, type VideoEdge } from '../../lib/console/video';
import { drawFilmstrip, pictureRatio } from '../../lib/console/filmstrip';
import { drag } from './Controls';
import { scrollBucket } from '../../lib/console/paintWindow';
import { editBlocked, toTime, type Viewport } from './timelineGestures';
import './videoLanes.css';

type Props = { view: Viewport; rowHeight: number; minimum: number; onDrag?: (moving: boolean) => void };

// A single canvas per visible row. Clip the backing store to viewport tiles
// so the highest zoom never allocates a timeline-sized texture.
const Filmstrip = memo(function Filmstrip({
  source,
  start,
  length,
  first,
  count,
  step,
  seconds,
  height,
  onRatio,
}: {
  source: VideoSource;
  start: number;
  length: number;
  first: number;
  count: number;
  step: number;
  seconds: number;
  height: number;
  onRatio: (ratio: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!visible) {
      canvas.width = 0;
      return;
    }
    setError(false);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.max(1, Math.min(8192, Math.ceil(step * count * dpr)));
    canvas.height = Math.max(1, Math.min(384, Math.ceil(height * dpr)));
    const ctx = canvas.getContext('2d');
    const times = Array.from({ length: count }, (_, i) => start + Math.min(length, (first + i + 0.5) * seconds));
    let painted = 0;
    return drawFilmstrip(
      source,
      times,
      (index, image) => {
        const x = Math.round((index * canvas.width) / count);
        const w = Math.round(((index + 1) * canvas.width) / count) - x;
        const h = canvas.height;
        // Portrait phone recordings need narrower tiles than widescreen takes.
        if (!painted) onRatio(pictureRatio(source.file));
        const scale = Math.min(w / image.width, h / image.height);
        const dw = image.width * scale,
          dh = image.height * scale;
        ctx.fillStyle = '#111827';
        ctx.fillRect(x, 0, w, h);
        ctx.drawImage(image, x + (w - dw) / 2, (h - dh) / 2, dw, dh);
        ctx.fillStyle = '#151c2b8c';
        ctx.fillRect(x, 0, 1, h);
        painted++;
      },
      () => {
        if (!painted) setError(true);
      },
    );
  }, [visible, source, start, length, first, count, step, seconds, height, onRatio]);
  return (
    <>
      <canvas aria-hidden="true" ref={ref} style={{ left: first * step, width: count * step }} />
      {error && (
        <span className="video-offline" style={{ left: first * step + 8 }}>
          Frames unavailable
        </span>
      )}
    </>
  );
});

function busy() {
  return editBlocked() || transport().midi;
}

async function relink(lane: VideoLane, media: Media, file: File) {
  try {
    const { openLinkedVideo } = await import('../../lib/console/videoArchive');
    const video = await openLinkedVideo(lane, file);
    if (
      session().library.get(lane.source) !== media ||
      !session().project.videos?.some((v) => v.source === lane.source)
    )
      return;
    if (busy()) throw new Error('Finish recording or processing before relinking a video.');
    stopConsole();
    useAppStore.setState((state) => {
      const changes = { video, videoVisible: true };
      return state.activeRecording === lane.source
        ? changes
        : {
            recordings: state.recordings.map((r) =>
              r.id !== lane.source || !r.parked ? r : { ...r, parked: { ...r.parked, ...changes } },
            ),
          };
    });
    commit('Show video', (p) => enableVideo(p, lane.source));
  } catch (e) {
    useAppStore.getState().setProcessingWarning(e instanceof Error ? e.message : 'Could not relink this video.');
  }
}

export function VideoRow({
  lane,
  media,
  view,
  rowHeight,
  base,
  minimum,
  onDrag,
}: Props & { base: number; key?: number; lane: VideoLane; media: Media }) {
  const input = useRef<HTMLInputElement>(null);
  const moved = useRef(false);
  const [linking, setLinking] = useState(false);
  const [ratio, setRatio] = useState(() => pictureRatio(media.video?.file));
  const x = lane.start * view.scale;
  const width = lane.length * view.scale;
  const tiles = Math.max(1, Math.round(width / clamp((rowHeight - 10) * ratio, Math.max(24, view.visible / 64), 480)));
  const step = width / tiles;
  const first = Math.max(0, Math.floor((view.offset - x - scrollBucket) / step) - 1);
  const last = Math.min(tiles, Math.ceil((view.offset + view.visible - x + scrollBucket * 2) / step) + 1);
  const active = lane.enabled && !!media.video;
  const label = media.video ? (active ? 'Hide video' : 'Show video') : 'Relink video';
  const title = label + ' · ' + media.name;
  function toggle() {
    if (!media.video) {
      if (busy())
        useAppStore.getState().setProcessingWarning('Finish recording or processing before relinking a video.');
      else input.current?.click();
    } else commit(label, (p) => enableVideo(p, active ? undefined : lane.source));
  }
  function begin(e: PointerEvent<HTMLButtonElement>) {
    moved.current = false;
    if (busy() || e.button !== 0) return;
    const edge = ((e.target as HTMLElement).dataset.videoTrim as VideoEdge) ?? 'move';
    const scroller = view.scroller.current;
    const origin = e.clientX + scroller.scrollLeft;
    const top = scroller.scrollTop,
      y = e.clientY;
    let panning = false;
    drag(
      e,
      (event) => {
        const dx = event.clientX + scroller.scrollLeft - origin;
        const dy = event.clientY - y;
        if (!moved.current && event.pointerType === 'touch') {
          if (Math.hypot(dx, dy) < 7) return;
          panning = Math.abs(dy) > Math.abs(dx);
        }
        if (panning) {
          moved.current = true;
          scroller.scrollTop = top - dy;
          return;
        }
        if (!moved.current && Math.abs(dx) < 3) return;
        if (!moved.current) {
          moved.current = true;
          onDrag?.(true);
        }
        const bounds = scroller.getBoundingClientRect();
        if (event.clientX > bounds.right - 12) scroller.scrollLeft += 18;
        else if (event.clientX < bounds.left + view.rail + 10) scroller.scrollLeft -= 18;
        commit(
          edge === 'move' ? 'Move video' : 'Trim video',
          (p) => {
            const time = snapped(
              lane.start + (edge === 'right' ? lane.length : 0) + dx / view.scale,
              p,
              event.shiftKey,
            );
            const result = adjustVideo(lane, edge, time);
            if (
              !p.videos?.some(
                (v) =>
                  v.source === lane.source &&
                  (v.start !== result.start || v.offset !== result.offset || v.length !== result.length),
              )
            )
              return p;
            return {
              ...p,
              videos: p.videos.map((v) =>
                v.source === lane.source
                  ? { ...v, start: result.start, offset: result.offset, length: result.length }
                  : v,
              ),
            };
          },
          // The timeline rolls back this gesture if a second touch begins a pinch.
          'timeline',
        );
      },
      (event) => {
        if (moved.current && !panning) onDrag?.(false);
        // WebKit suppresses the synthetic click after a captured touch.
        // Handle that tap here and ignore a second click on other engines.
        else if (!moved.current && event.type === 'pointerup' && event.pointerType === 'touch') {
          moved.current = true;
          toggle();
        }
        if (event.type !== 'pointerup') moved.current = true;
      },
    );
  }
  return (
    <div
      className={'arrange-row' + (rowHeight < 62 ? ' short-lanes' : '')}
      data-video-lane={lane.source}
      data-video-enabled={active}
      style={{ '--strip': media.color, height: rowHeight } as CSSProperties}
    >
      <div className="track-head video-rail">
        <RowEdge id={lane.source} name={media.name} size={rowHeight} base={base} min={minimum} />
        <button
          className="video-head"
          onPointerDown={(e) => orderPointer(e, lane.source, media.name, 'video')}
          onKeyDown={(e) => orderKey(e, lane.source, 'video')}
          aria-label={title}
          aria-pressed={active}
          disabled={linking}
          title={title}
          onClick={toggle}
        >
          {active ? <MonitorPlay size={20} /> : media.video ? <VideoOff size={19} /> : <FileVideo size={19} />}
          <b>{media.name}</b>
          <small>{linking ? 'Linking…' : label}</small>
        </button>
      </div>
      <div
        className="arrange-lane"
        onClick={(e) => {
          if (busy() || e.target !== e.currentTarget || e.button !== 0) return;
          seek(snapped(toTime(e, view), session().project, e.shiftKey));
        }}
      >
        <button
          className="video-clip"
          style={{ left: x, width: Math.max(width, 3) }}
          aria-label={title + ' at ' + timecode(lane.start, true)}
          aria-pressed={active}
          title={title + ' · Drag to move · Drag edges to trim'}
          disabled={linking}
          onPointerDown={begin}
          onClick={(e) => {
            if (!e.detail || !moved.current) toggle();
            moved.current = false;
          }}
        >
          {media.video ? (
            last > first && (
              <Filmstrip
                source={media.video}
                start={lane.offset}
                length={lane.length}
                first={first}
                count={last - first}
                step={step}
                seconds={lane.length / tiles}
                height={Math.max(1, rowHeight - 10)}
                onRatio={setRatio}
              />
            )
          ) : (
            <span className="video-offline" style={{ left: Math.max(12, view.offset - x + 12) }}>
              Relink original video
            </span>
          )}
          {width > 40 &&
            (['left', 'right'] as const).map((edge) => (
              <span key={edge} className="video-trim" data-video-trim={edge} title={'Trim video ' + edge} />
            ))}
        </button>
        {!media.video && (
          <input
            hidden
            type="file"
            ref={input}
            aria-label={'Relink ' + media.name}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setLinking(true);
              void relink(lane, media, file).finally(() => setLinking(false));
            }}
          />
        )}
      </div>
    </div>
  );
}
