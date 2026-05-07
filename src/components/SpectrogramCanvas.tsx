import { CSSProperties, PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { SelectionArea, SpectrogramTimeView } from '../store';
import { useAppStore } from '../store';
import {
  getFrequencyTicks,
  getDisplayBrushSize,
  getNormalizedBrushSize,
  getPointDistance,
  getViewSpan,
  getVisibleTimeTicks,
  isAreaTool,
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
import { seekPlaybackToProgress } from '../lib/useAudioPlayback';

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
  const uploadedPixelsRef = useRef<Uint8ClampedArray | null>(null);
  const draftSelectionRef = useRef<Partial<SelectionArea> | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const replaceOnCommitRef = useRef(true);

  const [isDrawing, setIsDrawing] = useState(false);
  const [currentSelection, setCurrentSelection] = useState<Partial<SelectionArea> | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });

  const currentAudioState = currentHistoryIndex >= 0 ? audioHistory[currentHistoryIndex] : null;
  const channelCount = currentAudioState?.channels ?? currentAudioState?.audioBuffer?.numberOfChannels ?? 1;

  const timeTicks = useMemo(
    () => getVisibleTimeTicks(currentAudioState?.duration ?? currentAudioState?.audioBuffer?.duration ?? 20, spectrogramView),
    [currentAudioState?.audioBuffer?.duration, currentAudioState?.duration, spectrogramView],
  );

  const frequencyTicks = useMemo(
    () => getFrequencyTicks(currentAudioState?.sampleRate ?? currentAudioState?.audioBuffer?.sampleRate ?? 40000, 6),
    [currentAudioState?.audioBuffer?.sampleRate, currentAudioState?.sampleRate],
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
        useAppStore.getState().togglePlayback();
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
    canvas.width = Math.max(1, Math.floor(canvasSize.width * dpr));
    canvas.height = Math.max(1, Math.floor(canvasSize.height * dpr));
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

    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = currentAudioState.frames;
    sourceCanvas.height = currentAudioState.bins;

    const sourceCtx = sourceCanvas.getContext('2d');
    if (!sourceCtx) return;

    const imageData = new ImageData(
      new Uint8ClampedArray(currentAudioState.spectrogramPixels),
      currentAudioState.frames,
      currentAudioState.bins,
    );

    sourceCtx.putImageData(imageData, 0, 0);
    ctx.globalAlpha = 0.82;
    ctx.globalCompositeOperation = 'multiply';
    ctx.imageSmoothingEnabled = false;
    const sourceX = Math.floor(Math.min(spectrogramView.startX, spectrogramView.endX) * currentAudioState.frames);
    const sourceWidth = Math.max(
      1,
      Math.ceil(Math.abs(spectrogramView.endX - spectrogramView.startX) * currentAudioState.frames),
    );
    ctx.drawImage(
      sourceCanvas,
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

    const handleWheel = (e: WheelEvent) => {
      if (!containerRef.current) return;

      const rect = containerRef.current.getBoundingClientRect();
      const displayPoint = pointerToNormalizedPoint(e.clientX, e.clientY, rect);

      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (isProcessing || !currentAudioState) return;

        setSpectrogramView(zoomTimeView(spectrogramView, displayPoint.x, e.deltaY, {
          minSpan: Math.max(0.01, 4 / Math.max(currentAudioState.frames, 1)),
        }));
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
  }, [currentAudioState, isProcessing, setSpectrogramView, spectrogramView]);

  const startSelection = (e: PointerEvent<HTMLDivElement>) => {
    if (isProcessing) return;

    if (!activeTool) {
      clearSelections();
      if (containerRef.current && currentAudioState?.audioBuffer) {
        const rect = containerRef.current.getBoundingClientRect();
        const point = pointerToNormalizedPoint(e.clientX, e.clientY, rect);
        void seekPlaybackToProgress(displayXToWorldX(point.x, spectrogramView) * 100);
      }
      return;
    }

    if (!containerRef.current) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    activePointerIdRef.current = e.pointerId;

    const rect = containerRef.current.getBoundingClientRect();
    const displayPoint = pointerToNormalizedPoint(e.clientX, e.clientY, rect);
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

    setIsDrawing(true);
    syncDraftSelection(nextSelection);
  };

  const updateSelection = (e: PointerEvent<HTMLDivElement>) => {
    if (!isDrawing || !draftSelectionRef.current || !containerRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    const rect = containerRef.current.getBoundingClientRect();
    const displayPoint = pointerToNormalizedPoint(e.clientX, e.clientY, rect);
    const worldDisplayPoint = {
      x: displayXToWorldX(displayPoint.x, spectrogramView),
      y: displayPoint.y,
    };
    const draft = draftSelectionRef.current;
    const point = draft.coordinateSpace === 'channel-local'
      ? displayPointToPaneLocalPoint(worldDisplayPoint, draft.sourcePane ?? 0, channelCount)
      : worldDisplayPoint;

    const nextSelection: Partial<SelectionArea> =
      draft.type === 'lasso' || draft.type === 'brush'
        ? appendPathPoint(draft, point)
        : {
            ...draft,
            endX: point.x,
            endY: point.y,
          };

    syncDraftSelection(nextSelection);
  };

  const finishSelection = (e: PointerEvent<HTMLDivElement>) => {
    if (!isDrawing) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    const draft = draftSelectionRef.current;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (draft && isValidSelection(draft)) {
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
    } else if (draft?.type && isAreaTool(draft.type)) {
      setActiveTool(null);
    } else if (draft?.type === 'lasso' || draft?.type === 'brush') {
      setActiveTool(null);
    }

    replaceOnCommitRef.current = true;
    activePointerIdRef.current = null;
    setIsDrawing(false);
    syncDraftSelection(null);
  };

  const cancelSelection = (e: PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    activePointerIdRef.current = null;
    setIsDrawing(false);
    syncDraftSelection(null);
  };

  const playheadDisplayX = worldXToDisplayX(playheadProgress / 100, spectrogramView);
  const isPlayheadVisible = playheadDisplayX >= 0 && playheadDisplayX <= 1;

  return (
    <main
      className="flex-1 relative bg-surface-main overflow-hidden cursor-crosshair touch-none"
      ref={containerRef}
      onPointerDown={startSelection}
      onPointerMove={updateSelection}
      onPointerUp={finishSelection}
      onPointerCancel={cancelSelection}
    >
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />

      {!currentAudioState && !isProcessing ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-stone-400 font-mono text-sm uppercase tracking-widest pointer-events-none">
          Click Upload to open an audio file
        </div>
      ) : null}

      {isProcessing ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-stone-100/50 backdrop-blur-sm z-50 pointer-events-none">
          <div className="w-8 h-8 border-4 border-brand-blue border-t-transparent rounded-full animate-spin" />
          <div className="mt-4 text-xs font-bold tracking-widest text-brand-blue uppercase">Processing Audio</div>
        </div>
      ) : null}

      <div className="absolute left-4 top-4 bottom-8 w-16 text-[10px] font-mono text-stone-500 pointer-events-none select-none z-10">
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
            <div className="absolute left-5 right-0 top-0 bottom-0">
              {frequencyTicks.map((tick) => (
                <div
                  key={`${pane.id}-${tick.progress}-${tick.label}`}
                  className="absolute left-0 flex items-center gap-1"
                  style={getFrequencyTickStyle(tick.progress)}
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

      <div className="absolute bottom-4 left-16 right-4 flex justify-between text-[10px] font-mono text-stone-500 pointer-events-none select-none z-10">
        {timeTicks.map((tick) => (
          <span key={`${tick.progress}-${tick.label}`}>{tick.label}</span>
        ))}
      </div>

      {selections
        .flatMap((selection) => selectionToDisplaySelections(selection, channelCount))
        .map((selection) => selectionToVisibleDisplaySelection(selection, spectrogramView))
        .filter((selection): selection is SelectionArea => selection !== null)
        .map((selection) => renderSelection(selection, canvasSize))}
      {isDrawing && currentSelection ? renderSelectionCopies(currentSelection, channelCount, canvasSize, spectrogramView) : null}

      {channelCount === 2 ? (
        <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-stone-800/20 pointer-events-none z-10">
          <div className="absolute right-4 top-1/2 -translate-y-1/2 rounded-sm bg-surface-main/80 px-1.5 py-0.5 text-[10px] font-mono font-bold text-stone-500 shadow-sm">
            L / R
          </div>
        </div>
      ) : null}

      {isPlayheadVisible ? (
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

function getFrequencyTickStyle(progress: number): CSSProperties {
  if (progress <= 0) {
    return { top: 0 };
  }

  if (progress >= 1) {
    return { top: '100%', transform: 'translateY(-100%)' };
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

function isValidSelection(selection: Partial<SelectionArea>) {
  if (!selection.type || selection.startX === undefined || selection.startY === undefined || selection.endX === undefined || selection.endY === undefined) {
    return false;
  }

  if (selection.type === 'lasso') {
    return isValidPathSelection(selection, 3);
  }

  if (selection.type === 'brush') {
    return isValidPathSelection(selection, 2);
  }

  if (selection.type === 'time') {
    return Math.abs(selection.endX - selection.startX) > MIN_AREA_SELECTION_DELTA;
  }

  if (selection.type === 'frequency') {
    return Math.abs(selection.endY - selection.startY) > MIN_AREA_SELECTION_DELTA;
  }

  return Math.abs(selection.endX - selection.startX) > MIN_AREA_SELECTION_DELTA &&
    Math.abs(selection.endY - selection.startY) > MIN_AREA_SELECTION_DELTA;
}

function appendPathPoint(selection: Partial<SelectionArea>, point: { x: number; y: number }) {
  const points = selection.points || [];
  const lastPoint = points[points.length - 1];

  if (lastPoint && getPointDistance(lastPoint, point) < 0.002) {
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

function isValidPathSelection(selection: Partial<SelectionArea>, minimumPoints: number) {
  const points = selection.points;
  if (!points || points.length < minimumPoints) return false;

  const bounds = getPointBounds(points);
  if (
    Math.abs(bounds.maxX - bounds.minX) < MIN_AREA_SELECTION_DELTA &&
    Math.abs(bounds.maxY - bounds.minY) < MIN_AREA_SELECTION_DELTA
  ) {
    return false;
  }

  let totalDistance = 0;
  for (let index = 1; index < points.length; index++) {
    totalDistance += getPointDistance(points[index - 1], points[index]);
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
      const strokeWidth = getDisplayBrushSize(selection, canvasSize.width, canvasSize.height);

      return (
        <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible z-30" viewBox={`0 0 ${canvasSize.width || 1} ${canvasSize.height || 1}`} preserveAspectRatio="none" key={selection.id}>
          <polyline
            points={selection.points.map((point) => `${point.x * (canvasSize.width || 1)},${point.y * (canvasSize.height || 1)}`).join(' ')}
            fill="none"
            stroke="currentColor"
            className="text-brand-blue/40"
            strokeWidth={strokeWidth}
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
