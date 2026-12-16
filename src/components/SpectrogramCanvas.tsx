import { CSSProperties, PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { SelectionArea, SpectrogramTimeView } from '../store';
import { useAppStore } from '../store';
import {
  getFrequencyTicks,
  getDisplayBrushSize,
  getNormalizedBrushSize,
  getViewSpan,
  getVisibleTimeTicks,
  measurePinch,
  pinchTimeView,
  type NormalizedPoint,
  type Pinch,
  isSpectrogramViewZoomed,
  normalizeSelection,
  pointerToNormalizedPoint,
  displayPointToSelectionPoint,
  displayPointToPaneLocalPoint,
  displayXToWorldX,
  panTimeView,
  selectionToDisplaySelections,
  selectionToVisibleDisplaySelection,
  worldXToDisplayX,
  zoomTimeView,
} from '../lib/spectrogramView';
import { createSpectrogramRenderer, SpectrogramRenderer } from '../lib/spectrogramRenderer';
import { applyGainEdit } from '../lib/gainEditCommand';
import { seekPlaybackToProgress, toggleAudioPlayback } from '../lib/useAudioPlayback';

const MIN_AREA_SELECTION_DELTA = 0.004;
const MIN_PATH_SELECTION_DISTANCE = 0.01;

export function SpectrogramCanvas() {
  const {
    activeTool,
    setActiveTool,
    brushSize,
    selections,
    addSelection,
    replaceSelections,
    clearSelections,
    undo,
    redo,
    playheadProgress,
    audioHistory,
    currentHistoryIndex,
    isProcessing,
    editMode,
    gain,
    spectrogramView,
    setSpectrogramView,
  } = useAppStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<SpectrogramRenderer | null>(null);
  const hasWebGlRef = useRef(true);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadedPixelsRef = useRef<Uint8ClampedArray | null>(null);
  const draftSelectionRef = useRef<Partial<SelectionArea> | null>(null);
  const pointersRef = useRef(new Map<number, NormalizedPoint>());
  const gestureRef = useRef<
    | { kind: 'single'; start: NormalizedPoint; view: SpectrogramTimeView; dragged: boolean }
    | { kind: 'pinch'; start: Pinch; view: SpectrogramTimeView }
    | null
  >(null);
  const replaceOnCommitRef = useRef(true);

  const [currentSelection, setCurrentSelection] = useState<Partial<SelectionArea> | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });

  const currentAudioState = currentHistoryIndex >= 0 ? audioHistory[currentHistoryIndex] : null;
  const channelCount = currentAudioState?.channels ?? currentAudioState?.audioBuffer?.numberOfChannels ?? 1;

  const minSpan = Math.max(0.01, 4 / Math.max(currentAudioState?.frames ?? 0, 1));
  const timeTickCount = canvasSize.width < 480 ? 3 : 5;
  const frequencyTickCount = Math.max(2, Math.min(6, Math.floor(canvasSize.height / channelCount / 36)));
  const timeTicks = useMemo(
    () => getVisibleTimeTicks(currentAudioState?.duration ?? currentAudioState?.audioBuffer?.duration ?? 20, spectrogramView, timeTickCount),
    [currentAudioState?.audioBuffer?.duration, currentAudioState?.duration, spectrogramView, timeTickCount],
  );

  const frequencyTicks = useMemo(
    () => getFrequencyTicks(currentAudioState?.sampleRate ?? currentAudioState?.audioBuffer?.sampleRate ?? 40000, frequencyTickCount),
    [currentAudioState?.audioBuffer?.sampleRate, currentAudioState?.sampleRate, frequencyTickCount],
  );
  const frequencyScalePanes = useMemo(
    () => channelCount === 2
      ? [
          { id: 'left', label: 'L', top: 0, height: 50 },
          { id: 'right', label: 'R', top: 50, height: 50 },
        ]
      : [{ id: 'mono', label: null, top: 0, height: 100 }],
    [channelCount],
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }

      if (e.code === 'Space' && !isEditableKeyboardTarget(e.target)) {
        e.preventDefault();
        toggleAudioPlayback();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [redo, undo]);

  useEffect(() => {
    if (!containerRef.current) return;

    const resizeObserver = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setCanvasSize({ width, height });
    });

    resizeObserver.observe(containerRef.current);
    return () => resizeObserver.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || canvasSize.width <= 0 || canvasSize.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(canvasSize.width * dpr));
    const height = Math.max(1, Math.floor(canvasSize.height * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas.style.width = `${canvasSize.width}px`;
    canvas.style.height = `${canvasSize.height}px`;

    if (!rendererRef.current && hasWebGlRef.current) {
      rendererRef.current = createSpectrogramRenderer(canvas);
      hasWebGlRef.current = rendererRef.current !== null;
    }

    if (!currentAudioState?.spectrogramPixels || currentAudioState.frames <= 0 || currentAudioState.bins <= 0) {
      uploadedPixelsRef.current = null;
      rendererRef.current?.renderViewport(spectrogramView);
      return;
    }

    if (rendererRef.current) {
      if (uploadedPixelsRef.current !== currentAudioState.spectrogramPixels) {
        rendererRef.current.uploadSpectrogram({
          pixels: currentAudioState.spectrogramPixels,
          frames: currentAudioState.frames,
          bins: currentAudioState.bins,
        });
        uploadedPixelsRef.current = currentAudioState.spectrogramPixels;
      }
      rendererRef.current.renderViewport(spectrogramView);
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);
    ctx.fillStyle = '#F2F0ED';
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);
    drawGrid(ctx, canvasSize.width, canvasSize.height);

    // Reuse the bitmap when pinching on devices without WebGL.
    if (!sourceCanvasRef.current || uploadedPixelsRef.current !== currentAudioState.spectrogramPixels) {
      const source = document.createElement('canvas');
      source.width = currentAudioState.frames;
      source.height = currentAudioState.bins;
      const sourceCtx = source.getContext('2d');
      if (!sourceCtx) return;
      sourceCtx.putImageData(new ImageData(
        new Uint8ClampedArray(currentAudioState.spectrogramPixels),
        source.width,
        source.height,
      ), 0, 0);
      sourceCanvasRef.current = source;
      uploadedPixelsRef.current = currentAudioState.spectrogramPixels;
    }

    ctx.globalAlpha = 0.82;
    ctx.globalCompositeOperation = 'multiply';
    ctx.imageSmoothingEnabled = false;
    const sourceX = Math.floor(Math.min(spectrogramView.startX, spectrogramView.endX) * currentAudioState.frames);
    const sourceWidth = Math.max(
      1,
      Math.ceil(Math.abs(spectrogramView.endX - spectrogramView.startX) * currentAudioState.frames),
    );
    ctx.drawImage(
      sourceCanvasRef.current,
      sourceX,
      0,
      Math.min(sourceWidth, currentAudioState.frames - sourceX),
      currentAudioState.bins,
      0,
      0,
      canvasSize.width,
      canvasSize.height,
    );
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }, [
    canvasSize.height,
    canvasSize.width,
    currentAudioState?.bins,
    currentAudioState?.frames,
    currentAudioState?.spectrogramPixels,
    spectrogramView,
  ]);

  useEffect(() => {
    return () => {
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, []);

  const syncDraftSelection = (nextSelection: Partial<SelectionArea> | null) => {
    draftSelectionRef.current = nextSelection;
    setCurrentSelection(nextSelection);
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Keep a fast stroke from starting a browser fling that consumes the
    // next tap on a control. Pointer events handle all interaction here.
    const preventNativeGesture = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    container.addEventListener('touchstart', preventNativeGesture, { passive: false });
    return () => container.removeEventListener('touchstart', preventNativeGesture);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleWheel = (e: WheelEvent) => {
      if (!containerRef.current) return;

      const rect = containerRef.current.getBoundingClientRect();
      const displayPoint = pointerToNormalizedPoint(e.clientX, e.clientY, rect);

      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (isProcessing || !currentAudioState) return;

        setSpectrogramView(zoomTimeView(spectrogramView, displayPoint.x, e.deltaY, { minSpan }));
        return;
      }

      if (isProcessing || !currentAudioState || !isSpectrogramViewZoomed(spectrogramView)) return;

      e.preventDefault();
      const dominantDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      setSpectrogramView(panTimeView(spectrogramView, dominantDelta * getViewSpan(spectrogramView) * 0.0015));
    };

    const wheelOptions: AddEventListenerOptions = { passive: false, capture: true };
    container.addEventListener('wheel', handleWheel, wheelOptions);
    return () => container.removeEventListener('wheel', handleWheel, wheelOptions);
  }, [currentAudioState, isProcessing, minSpan, setSpectrogramView, spectrogramView]);

  const startGesture = (e: PointerEvent<HTMLDivElement>) => {
    if (isProcessing || !currentAudioState || e.button !== 0) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const displayPoint = pointerToNormalizedPoint(e.clientX, e.clientY, rect);
    e.currentTarget.setPointerCapture(e.pointerId);
    const pointers = pointersRef.current;
    pointers.set(e.pointerId, displayPoint);

    if (pointers.size > 1) {
      // Discard the draft, including in instant mode. Never turn the remaining
      // finger back into a drawing or seek gesture when the other one lifts.
      syncDraftSelection(null);
      const [a, b] = pointers.values();
      gestureRef.current = pointers.size === 2
        ? { kind: 'pinch', start: measurePinch(a, b, rect.width, rect.height), view: spectrogramView }
        : null;
      return;
    }

    gestureRef.current = { kind: 'single', start: displayPoint, view: spectrogramView, dragged: false };
    if (!activeTool) return;

    const point = displayPointToSelectionPoint(
      { x: displayXToWorldX(displayPoint.x, spectrogramView), y: displayPoint.y },
      channelCount,
    );
    const brushReferenceHeight = point.coordinateSpace === 'channel-local' ? rect.height / 2 : rect.height;

    replaceOnCommitRef.current = !e.metaKey && !e.ctrlKey;

    const nextSelection: Partial<SelectionArea> = {
      id: crypto.randomUUID(),
      type: activeTool,
      startX: point.x,
      startY: point.y,
      endX: point.x,
      endY: point.y,
      points: activeTool === 'lasso' || activeTool === 'brush' ? [point] : undefined,
      brushSize,
      brushSizeNorm: activeTool === 'brush'
        ? getNormalizedBrushSize(brushSize, rect.width, brushReferenceHeight)
        : undefined,
      brushSizeXNorm: activeTool === 'brush'
        ? (brushSize / Math.max(1, rect.width)) * getViewSpan(spectrogramView)
        : undefined,
      brushSizeYNorm: activeTool === 'brush'
        ? brushSize / Math.max(1, brushReferenceHeight)
        : undefined,
      coordinateSpace: point.coordinateSpace,
      channels: point.coordinateSpace === 'channel-local' ? 'all' : undefined,
      sourcePane: point.coordinateSpace === 'channel-local' ? point.channelIndex : undefined,
    };

    syncDraftSelection(nextSelection);
  };

  const updateGesture = (e: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    const pointers = pointersRef.current;
    if (!gesture || !pointers.has(e.pointerId) || isProcessing) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const displayPoint = pointerToNormalizedPoint(e.clientX, e.clientY, rect);
    pointers.set(e.pointerId, displayPoint);
    if (gesture.kind === 'pinch') {
      const [a, b] = pointers.values();
      const current = measurePinch(a, b, rect.width, rect.height);
      setSpectrogramView(pinchTimeView(gesture.view, gesture.start, current, minSpan));
      return;
    }

    const dx = displayPoint.x - gesture.start.x;
    const dy = displayPoint.y - gesture.start.y;
    if (!gesture.dragged && e.pointerType === 'touch' && Math.hypot(dx * rect.width, dy * rect.height) < 5) return;
    gesture.dragged = gesture.dragged || dx !== 0 || dy !== 0;

    const draft = draftSelectionRef.current;
    if (!draft) {
      if (gesture.dragged && isSpectrogramViewZoomed(gesture.view)) {
        setSpectrogramView(panTimeView(gesture.view, -dx * getViewSpan(gesture.view)));
      }
      return;
    }

    const worldDisplayPoint = {
      x: displayXToWorldX(displayPoint.x, gesture.view),
      y: displayPoint.y,
    };
    const point = draft.coordinateSpace === 'channel-local'
      ? displayPointToPaneLocalPoint(worldDisplayPoint, draft.sourcePane ?? 0, channelCount)
      : worldDisplayPoint;

    syncDraftSelection(draft.type === 'lasso' || draft.type === 'brush'
      ? appendPathPoint(draft, point, getViewSpan(gesture.view))
      : { ...draft, endX: point.x, endY: point.y });
  };

  const finishGesture = (e: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!pointersRef.current.has(e.pointerId)) return;
    if (gesture?.kind === 'single' && !isProcessing) updateGesture(e);
    const draft = draftSelectionRef.current;
    cancelGesture(e);
    if (!gesture || gesture.kind !== 'single' || isProcessing) return;

    if (!gesture.dragged && (!draft || e.pointerType === 'touch')) {
      if (!draft) clearSelections();
      void seekPlaybackToProgress(displayXToWorldX(gesture.start.x, gesture.view) * 100);
      return;
    }
    if (draft && isValidSelection(draft, getViewSpan(gesture.view))) {
      const committedSelection = normalizeSelection(draft as SelectionArea);
      if (editMode === 'instant') {
        void applyGainEdit({
          selections: [committedSelection],
          gainDb: gain,
          channelStrategy: 'all',
        });
      } else if (replaceOnCommitRef.current) {
        replaceSelections(committedSelection);
      } else {
        addSelection(committedSelection);
      }
    } else if (draft && e.pointerType !== 'touch') {
      setActiveTool(null);
    }
  };

  const cancelGesture = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.delete(e.pointerId)) return;
    gestureRef.current = null;
    syncDraftSelection(null);
  };

  useEffect(() => {
    pointersRef.current.clear();
    gestureRef.current = null;
    syncDraftSelection(null);
  }, [currentAudioState, isProcessing, activeTool, canvasSize]);

  const playheadDisplayX = worldXToDisplayX(playheadProgress / 100, spectrogramView);
  const isPlayheadVisible = playheadDisplayX >= 0 && playheadDisplayX <= 1;

  return (
    <main
      className="flex-1 relative bg-surface-main overflow-hidden cursor-crosshair touch-none isolate"
      ref={containerRef}
      aria-label="Spectrogram"
      onPointerDown={startGesture}
      onPointerMove={updateGesture}
      onPointerUp={finishGesture}
      onPointerCancel={cancelGesture}
      onLostPointerCapture={cancelGesture}
    >
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />

      {!currentAudioState && !isProcessing ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center px-10 text-center text-stone-600 font-mono text-sm pointer-events-none">
          Upload an audio file to get started
        </div>
      ) : null}

      {isProcessing ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-stone-100/50 backdrop-blur-sm z-50 pointer-events-none">
          <div className="w-8 h-8 border-4 border-brand-blue border-t-transparent rounded-full animate-spin" />
          <div className="mt-4 text-xs font-bold tracking-widest text-brand-blue uppercase">Processing Audio</div>
        </div>
      ) : null}

      <div hidden={!currentAudioState} className="absolute left-3 inset-y-0 w-16 text-[10px] font-mono text-stone-500 pointer-events-none select-none z-10">
        {frequencyScalePanes.map((pane) => (
          <div
            key={pane.id}
            className="absolute left-0 right-0"
            style={{ top: `${pane.top}%`, height: `${pane.height}%` }}
          >
            {pane.label ? (
              <span className="absolute left-0 top-1/2 -translate-y-1/2 -translate-x-1/2 -rotate-90 rounded-sm bg-surface-main/80 px-1.5 py-0.5 text-[9px] font-bold text-stone-500 shadow-sm">
                {pane.label}
              </span>
            ) : null}
            <div className="absolute left-3 right-0 top-1 bottom-1">
              {frequencyTicks.map((tick) => (
                <div
                  key={`${pane.id}-${tick.progress}-${tick.label}`}
                  className="absolute left-0 flex items-center gap-1"
                  style={getFrequencyTickStyle(tick.progress, pane.top + pane.height === 100)}
                >
                  <span className="min-w-9 rounded-sm bg-surface-main/75 px-1 py-0.5 text-right leading-none shadow-sm">
                    {tick.label}
                  </span>
                  <span className="h-px w-3 bg-stone-500/40" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className={`absolute bottom-0 inset-x-1 ${currentAudioState ? 'flex' : 'hidden'} justify-between text-[10px] font-mono text-stone-600 pointer-events-none select-none z-10`}>
        {timeTicks.map((tick) => (
          <span className="px-1 bg-surface-main/80 rounded-sm" key={`${tick.progress}-${tick.label}`}>{tick.label}</span>
        ))}
      </div>

      {selections
        .flatMap((selection) => selectionToDisplaySelections(selection, channelCount))
        .map((selection) => selectionToVisibleDisplaySelection(selection, spectrogramView))
        .filter((selection): selection is SelectionArea => selection !== null)
        .map((selection) => renderSelection(selection, canvasSize))}
      {currentSelection ? renderSelectionCopies(currentSelection, channelCount, canvasSize, spectrogramView) : null}

      {channelCount === 2 ? (
        <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-stone-800/20 pointer-events-none z-10">
          <div className="absolute right-4 top-1/2 -translate-y-1/2 rounded-sm bg-surface-main/80 px-1.5 py-0.5 text-[10px] font-mono font-bold text-stone-500 shadow-sm">
            L / R
          </div>
        </div>
      ) : null}

      {currentAudioState && isPlayheadVisible ? (
        <div
          className="absolute top-0 bottom-0 w-px bg-stone-800 z-20 shadow-[0_0_8px_rgba(41,37,36,0.35)] pointer-events-none"
          style={{ left: `${playheadDisplayX * 100}%` }}
        >
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-0 h-0 border-l-4 border-r-4 border-t-[6px] border-l-transparent border-r-transparent border-t-stone-800" />
        </div>
      ) : null}
    </main>
  );
}

function getFrequencyTickStyle(progress: number, lastPane: boolean): CSSProperties {
  if (progress <= 0) {
    return { top: 0 };
  }

  if (progress >= 1) {
    return { bottom: lastPane ? 14 : 0 };
  }

  return { top: `${progress * 100}%`, transform: 'translateY(-50%)' };
}

function isEditableKeyboardTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName.toLowerCase();
  return tagName === 'input' || tagName === 'textarea' || tagName === 'select' || tagName === 'button' || target.isContentEditable;
}

function drawGrid(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.save();
  ctx.strokeStyle = '#e5e5e5';
  ctx.lineWidth = 1;

  for (let x = 0; x <= width; x += 20) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
    ctx.stroke();
  }

  for (let y = 0; y <= height; y += 20) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
    ctx.stroke();
  }

  ctx.restore();
}

function isValidSelection(selection: Partial<SelectionArea>, span: number) {
  if (!selection.type || selection.startX === undefined || selection.startY === undefined || selection.endX === undefined || selection.endY === undefined) {
    return false;
  }

  if (selection.type === 'lasso') {
    return isValidPathSelection(selection, 3, span);
  }

  if (selection.type === 'brush') {
    return isValidPathSelection(selection, 2, span);
  }

  if (selection.type === 'time') {
    return Math.abs(selection.endX - selection.startX) > MIN_AREA_SELECTION_DELTA * span;
  }

  if (selection.type === 'frequency') {
    return Math.abs(selection.endY - selection.startY) > MIN_AREA_SELECTION_DELTA;
  }

  return Math.abs(selection.endX - selection.startX) > MIN_AREA_SELECTION_DELTA * span &&
    Math.abs(selection.endY - selection.startY) > MIN_AREA_SELECTION_DELTA;
}

// Evaluate minimum movement in the visible view, even at maximum time zoom.
function displayDistance(a: NormalizedPoint, b: NormalizedPoint, span: number) {
  return Math.hypot((a.x - b.x) / span, a.y - b.y);
}

function appendPathPoint(selection: Partial<SelectionArea>, point: NormalizedPoint, span: number) {
  const points = selection.points || [];
  const lastPoint = points[points.length - 1];

  if (lastPoint && displayDistance(lastPoint, point, span) < 0.002) {
    return {
      ...selection,
      endX: point.x,
      endY: point.y,
    };
  }

  return {
    ...selection,
    points: [...points, point],
    endX: point.x,
    endY: point.y,
  };
}

function isValidPathSelection(selection: Partial<SelectionArea>, minimumPoints: number, span: number) {
  const points = selection.points;
  if (!points || points.length < minimumPoints) return false;

  const bounds = getPointBounds(points);
  if (
    Math.abs(bounds.maxX - bounds.minX) < MIN_AREA_SELECTION_DELTA * span &&
    Math.abs(bounds.maxY - bounds.minY) < MIN_AREA_SELECTION_DELTA
  ) {
    return false;
  }

  let totalDistance = 0;
  for (let index = 1; index < points.length; index++) {
    totalDistance += displayDistance(points[index - 1], points[index], span);
  }

  return totalDistance >= MIN_PATH_SELECTION_DISTANCE;
}

function getPointBounds(points: { x: number; y: number }[]) {
  return points.reduce(
    (bounds, point) => ({
      minX: Math.min(bounds.minX, point.x),
      maxX: Math.max(bounds.maxX, point.x),
      minY: Math.min(bounds.minY, point.y),
      maxY: Math.max(bounds.maxY, point.y),
    }),
    {
      minX: points[0].x,
      maxX: points[0].x,
      minY: points[0].y,
      maxY: points[0].y,
    },
  );
}

function renderSelectionCopies(
  selection: Partial<SelectionArea>,
  channelCount: number,
  canvasSize: { width: number; height: number },
  spectrogramView: SpectrogramTimeView,
) {
  if (
    !selection.id ||
    !selection.type ||
    selection.startX === undefined ||
    selection.startY === undefined ||
    selection.endX === undefined ||
    selection.endY === undefined
  ) {
    return renderSelection(selection, canvasSize);
  }

  const displaySelections = selection.coordinateSpace === 'channel-local'
    ? selectionToDisplaySelections(selection as SelectionArea, channelCount)
    : [selection];

  return displaySelections
    .map((displaySelection) => selectionToVisibleDisplaySelection(displaySelection as SelectionArea, spectrogramView))
    .filter((displaySelection): displaySelection is SelectionArea => displaySelection !== null)
    .map((displaySelection) => renderSelection(displaySelection, canvasSize));
}

function renderSelection(selection: Partial<SelectionArea>, canvasSize: { width: number; height: number }) {
  if (selection.startX === undefined || selection.startY === undefined || selection.endX === undefined || selection.endY === undefined) {
    return null;
  }

  let x = Math.min(selection.startX, selection.endX) * 100;
  let y = Math.min(selection.startY, selection.endY) * 100;
  let w = Math.abs(selection.endX - selection.startX) * 100;
  let h = Math.abs(selection.endY - selection.startY) * 100;

  if (selection.type === 'time') {
    y = 0;
    h = 100;
  } else if (selection.type === 'frequency') {
    x = 0;
    w = 100;
  } else if (selection.type === 'lasso' || selection.type === 'brush') {
    if (!selection.points || selection.points.length < 2) return null;
    const pointsStr = selection.points.map((point) => `${point.x * 100},${point.y * 100}`).join(' ');

    if (selection.type === 'brush') {
      // Express the SVG axes in brush diameters so the stroke matches the
      // audio mask when zooming or rotating to a different aspect ratio.
      const fallback = getDisplayBrushSize(selection, canvasSize.width, canvasSize.height);
      const width = selection.brushSizeXNorm ? 1 / selection.brushSizeXNorm : (canvasSize.width || 1) / fallback;
      const height = selection.brushSizeYNorm ? 1 / selection.brushSizeYNorm : (canvasSize.height || 1) / fallback;

      return (
        <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible z-30" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" key={selection.id}>
          <polyline
            points={selection.points.map((point) => `${point.x * width},${point.y * height}`).join(' ')}
            fill="none"
            stroke="currentColor"
            className="text-brand-blue/40"
            strokeWidth={1}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }

    return (
      <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible z-30" viewBox="0 0 100 100" preserveAspectRatio="none" key={selection.id}>
        <polygon
          points={pointsStr}
          fill="currentColor"
          stroke="currentColor"
          className="text-brand-blue/20 stroke-brand-blue"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
          strokeDasharray="2 2"
        />
      </svg>
    );
  }

  return (
    <div
      key={selection.id}
      className="absolute border border-brand-blue bg-brand-blue/10 pointer-events-none z-30"
      style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` }}
    >
      <div className="absolute -top-1 -left-1 w-2 h-2 bg-white border border-brand-blue" />
      <div className="absolute -top-1 -right-1 w-2 h-2 bg-white border border-brand-blue" />
      <div className="absolute -bottom-1 -left-1 w-2 h-2 bg-white border border-brand-blue" />
      <div className="absolute -bottom-1 -right-1 w-2 h-2 bg-white border border-brand-blue" />
    </div>
  );
}
