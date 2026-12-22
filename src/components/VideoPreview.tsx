import { playbackRegions, timelineMode } from '../lib/dsp/audition';
import { type KeyboardEvent, type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GripHorizontal, VideoOff, X } from 'lucide-react';
import { useAppStore } from '../store';
import type { VideoSource } from '../lib/importAudio';
import { type followCursor, followMotionJpeg, followNativeVideo, loopsToVideoEnd } from '../lib/videoSync';
import { consoleCursor, consoleLooping } from '../lib/console/videoClock';
import { enableVideo } from '../lib/console/video';
import { timecode } from '../lib/console/model';
import { commit, useConsole } from '../lib/console/session';
import { useTransport } from '../lib/console/transport';
import { initialPlacement, placeVideo, videoRect, type VideoArea, type VideoPlacement } from '../lib/videoLayout';
import './videoPreview.css';

type Handle = 'move' | 'left' | 'right';
type Gesture = { handle: Handle; x: number; y: number; distance: number; box: ReturnType<typeof videoRect> };
type Point = { x: number; y: number };
// Keep the ruler and all picture lanes exposed when entering Console.
const consolePlacement: VideoPlacement = { x: 1, y: 1 };

function Picture({ source, onRatio, framesFirst, follow }: {
  source: VideoSource; onRatio: (ratio: number) => void; framesFirst: boolean;
  follow?: typeof followCursor;
}) {
  const media = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'loading' | 'native' | 'frames' | 'error'>('loading');
  useEffect(() => {
    setStatus('loading');
    const controller = new AbortController();
    const { signal } = controller;
    const failed = () => { if (!signal.aborted) setStatus('error'); };
    const frameReady = (ratio: number) => {
      onRatio(ratio);
      setStatus('frames');
    };
    if (source.jpeg && typeof createImageBitmap === 'function') {
      return followMotionJpeg(canvas.current, source, frameReady, failed, follow);
    }
    let stop: (() => void) | undefined;
    // Try each decoder at most once. Some Safari versions support a
    // track in a native element but cannot expose its individual frames.
    const native = () => {
      if (signal.aborted) return;
      stop = followNativeVideo(media.current, source, ratio => {
        onRatio(ratio);
        setStatus('native');
      }, () => {
        stop?.();
        if (framesFirst) return failed();
        setStatus('loading');
        frames();
      }, follow);
    };
    const frames = () => {
      const fallback = framesFirst ? native : failed;
      void import('../lib/videoFrames').then(module => {
        if (signal.aborted) return;
        return module.followVideoFrames(canvas.current, source, signal, frameReady, fallback, follow, follow ? consoleLooping : undefined);
      }).catch(fallback);
    };
    if (framesFirst) frames();
    else native();
    return () => {
      controller.abort();
      stop?.();
    };
  }, [source, onRatio, framesFirst, follow]);

  return <>
    <video ref={media} muted playsInline disablePictureInPicture disableRemotePlayback preload="auto"
      aria-label="Video picture" hidden={status === 'error' || status === 'frames'} />
    <canvas ref={canvas} aria-label="Video picture" hidden={status !== 'frames'} />
    {status === 'loading' && <span role="status" className="picture-loading">Loading video…</span>}
    {status === 'error' && (
      <span role="status" className="picture-error">
        <VideoOff size={20} />Video unsupported here. Audio still works.
      </span>
    )}
  </>;
}

export default function VideoPreview({ source, metering, consoleMode }: {
  source?: VideoSource; metering: boolean; consoleMode?: boolean;
}) {
  return consoleMode ? <ConsolePicture metering={metering} /> : <EditorPicture source={source} metering={metering} />;
}

function ConsolePicture({ metering }: { metering: boolean }) {
  const lane = useConsole(s => s.project.videos?.find(v => v.enabled));
  const id = lane?.source;
  const source = useConsole(s => s.library.get(id)?.video);
  const follow = useMemo(() => consoleCursor(id), [id]);
  const framesFirst = useConsole(s => !!lane && typeof VideoDecoder !== 'undefined' && s.project.loop &&
    (s.project.range?.end ?? Infinity) >= lane.start + lane.length - .15);
  return <PictureWindow source={source} id={id} visible={!!source} metering={metering} follow={follow} framesFirst={framesFirst} />;
}

function ClipBoundary() {
  const lane = useConsole(s => s.project.videos?.find(v => v.enabled));
  const outside = useTransport(s => !lane ? 0 : s.seconds < lane.start ? -1 : s.seconds >= lane.start + lane.length ? 1 : 0);
  return outside ? <span className="picture-boundary">{outside < 0 ? 'Video starts at ' + timecode(lane.start, true) : 'End of video'}</span> : null;
}

function EditorPicture({ source, metering }: { source: VideoSource; metering: boolean }) {
  const visible = useAppStore(s => s.videoVisible);
  const id = useAppStore(s => s.documentId);
  const audio = useAppStore(s => s.audioHistory[s.currentHistoryIndex]);
  const loop = useAppStore(s => s.isLooping ? playbackRegions(s) : null);
  const audition = useAppStore(timelineMode);
  const gainPreview = useAppStore(s => !!s.audition && s.previewGainEdges);
  const framesFirst = useMemo(() => typeof VideoDecoder !== 'undefined' && loopsToVideoEnd(source, audio, loop, audition, gainPreview),
    [source, audio, loop, audition, gainPreview]);
  return <PictureWindow source={source} id={id} visible={visible} metering={metering} framesFirst={framesFirst} />;
}

function PictureWindow({ source, id, visible, metering, framesFirst, follow }: {
  source: VideoSource; id: number; visible: boolean; metering: boolean; framesFirst: boolean; follow?: typeof followCursor;
}) {
  const backdrop = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const [ratio, setRatio] = useState(16 / 9);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const home = follow ? consolePlacement : initialPlacement;
  const [placement, setPlacement] = useState(home);
  useLayoutEffect(() => {
    if (!visible) return;
    const layer = backdrop.current;
    const measure = () => {
      setSize({ width: layer.clientWidth, height: layer.clientHeight });
      gesture.current = null;
      pointers.current.clear();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  }, [visible]);
  if (!visible) return null;

  const area: VideoArea = { ...size, ratio };
  const box = videoRect(area, placement);
  const reset = () => setPlacement(home);
  const hide = () => {
    if (follow) {
      commit('Hide video', p => enableVideo(p));
      document.querySelector<HTMLButtonElement>(`[data-video-lane="${id}"] .video-head`)?.focus({ preventScroll: true });
      return;
    }
    useAppStore.getState().setVideoVisible(false);
    document.querySelector<HTMLButtonElement>('.video-toggle')?.focus({ preventScroll: true });
  };
  const pinch = () => {
    const [a, b] = pointers.current.values();
    if (!b) return { x: a.x, y: a.y, distance: 0 };
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  };
  const start = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('.picture-hide') || pointers.current.size >= 2) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const handle = (event.target as Element).closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle;
    gesture.current = { ...pinch(), box, handle: handle ?? 'move' };
  };
  const change = (from: Gesture['box'], handle: Handle, dx: number, dy: number) => {
    if (handle === 'move') return setPlacement(placeVideo(area, from.left + dx, from.top + dy, from.width));
    const horizontal = handle === 'left' ? -dx : dx;
    const amount = Math.abs(horizontal) >= Math.abs(dy) ? horizontal : dy * ratio;
    const width = videoRect(area, { ...placement, width: from.width + amount }).width;
    setPlacement(placeVideo(area, from.left + (handle === 'left' ? from.width - width : 0), from.top, width));
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const from = gesture.current;
    if (!from || !pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const point = pinch();
    const dx = point.x - from.x, dy = point.y - from.y;
    if (!from.distance) return change(from.box, from.handle, dx, dy);
    const scale = point.distance / from.distance;
    const b = from.box;
    setPlacement(placeVideo(area, b.left + dx + b.width * (1 - scale) / 2,
      b.top + dy + b.height * (1 - scale) / 2, b.width * scale));
  };
  const finish = (event: PointerEvent<HTMLElement>) => {
    if (!pointers.current.delete(event.pointerId)) return;
    gesture.current = null;
  };
  const key = (event: KeyboardEvent, handle: Handle) => {
    if (event.key === 'Escape') hide();
    else if (event.key === 'Home') reset();
    else {
      const step = event.shiftKey ? 40 : 10;
      const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
      const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
      if (!dx && !dy) return;
      change(box, handle, dx, dy);
    }
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div className={'picture-layer' + (metering ? ' over-meters' : follow ? ' over-console' : '')} ref={backdrop}>
      <section key={id} className="picture-window" role="region" aria-label="Video preview"
        style={{ width: box.width, height: box.height, transform: `translate3d(${box.left}px,${box.top}px,0)` }}
        onPointerDown={start} onPointerMove={move} onPointerUp={finish}
        onPointerCancel={finish} onLostPointerCapture={finish}>
        <Picture source={source} onRatio={setRatio} framesFirst={framesFirst} follow={follow} />
        {follow && <ClipBoundary />}
        <button className="picture-drag" aria-label="Move video" onKeyDown={e => key(e, 'move')}
          title="Drag to move · Double-click to reset" onDoubleClick={reset}>
          <GripHorizontal size={19} />
        </button>
        <button className="picture-hide" aria-label="Hide video" title="Hide video" onClick={hide}>
          <X size={18} />
        </button>
        {(['left', 'right'] as const).map(side => (
          <button className="picture-size" key={side} data-handle={side} title="Drag to resize"
            aria-label={side === 'left' ? 'Resize video from left' : 'Resize video'}
            onKeyDown={e => key(e, side)}>
            <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M 3 15 L 15 3 M 9 15 L 15 9" strokeLinecap="round" />
            </svg>
          </button>
        ))}
      </section>
    </div>
  );
}
