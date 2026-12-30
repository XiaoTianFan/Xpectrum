import { scaleRegions } from '../lib/processors/warp';
import {hitSelection,resizeSelection,type ResizeHit} from '../lib/resizeSelection';
import { useEditorHistory } from './EditorHistory';
import { OpenDemo } from './console/OpenDemo';
import { PlacementBar, RegionGhost } from './RegionPlacement';
import { cancelPlacement, placementKey, position, usePlacement } from '../lib/placement';
import { timeRanges, type Placement } from '../lib/dsp/region';
import { dragPlacement } from '../lib/regionDrag';
import { TimeLayer, beginTimeEdit, cancelTimeEdit, commitTimeEdit, currentTool, deletePoint, moveTimeEdit } from './processors/TimeLayer';
import { OverloadWarning, usePreviewGraph } from './processors/PreviewGraph';
import { LevelGuides, beginLevelDrag, moveLevelDrag, finishLevelDrag, cancelLevelDrag, type LevelDrag } from './processors/LevelGuides';
import { waveformY } from '../lib/analysis/levelOverlay';
import { RepairLayer } from './processors/RepairLayer';
import { GateLayer } from './processors/Gate';
import { playbackRegions, timelineMode } from '../lib/dsp/audition';
import { PlaybackMeter } from './PlaybackMeter';
import { LayerStrip, Waveform, layerOpacity, SelectionLayer } from './EditorLayers';
import { useAnalysis } from '../lib/analysis/session';
import { AnalysisPlot, AnalysisLane } from './analysis/AnalysisPlot';
import { CSSProperties, PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, FolderOpen, SlidersVertical } from 'lucide-react';
import { SelectionArea, SpectrogramTimeView } from '../store';
import { selectionTool, useAppStore } from '../store';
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
import { seekPlaybackToProgress } from '../lib/useAudioPlayback';
import { auditionSpans } from '../lib/dsp/playbackLoop';

const MIN_AREA_SELECTION_DELTA = 0.004;
const MIN_PATH_SELECTION_DISTANCE = 0.01;

export function SpectrogramCanvas({ chooseFile, openMeters }: { chooseFile: (el:Element) => void; openMeters: () => void }) {
  const placing = usePlacement(s => !!s.draft);
  const blend = useAppStore(s => s.blend);
  const inverted = useAppStore(s => s.selectionInverted);
  const analyzing = useAppStore(s => s.activeTab === 'analysis');
  const editTimeline=useAppStore(currentTool);
  const activeTool = useAppStore(state => editTimeline || state.activeTab === 'analysis' ? null : selectionTool(state));
  const brushSize = useAppStore(state => state.brushSize);
  const selections = useAppStore(state => state.selections);
  const loopSelections = useAppStore(playbackRegions);
  const isProcessing = useAppStore(state => state.isProcessing);
  const editMode = useAppStore(state => state.processorPanel || state.findingSimilar ? 'manual' : state.editMode);
  const gain = useAppStore(state => state.gain);
  const spectrogramView = useAppStore(state => state.spectrogramView);
  const {
    setActiveTool,
    addSelection,
    replaceSelections,
    clearSelections,
    setSpectrogramView,
  } = useAppStore.getState();

  const containerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<SpectrogramRenderer | null>(null);
  const draftSelectionRef = useRef<Partial<SelectionArea> | null>(null);
  const pointersRef = useRef(new Map<number, NormalizedPoint>());
  const gestureRef = useRef<
    | { kind: 'single' | 'timeline'; start: NormalizedPoint; view: SpectrogramTimeView; dragged: boolean }
    | { kind: 'place'; rect: DOMRect; origin: Placement; start: NormalizedPoint; view: SpectrogramTimeView; dragged: boolean }
    | {kind:'resize'; hit:ResizeHit; start:NormalizedPoint; view:SpectrogramTimeView; dragged:boolean}
    | LevelDrag
    | { kind: 'pinch'; start: Pinch; view: SpectrogramTimeView }
    | null
  >(null);
  const replaceOnCommitRef = useRef(true);

  const [currentSelection, setCurrentSelection] = useState<Partial<SelectionArea> | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [software, setSoftware] = useState(false);

  const currentAudioState = useAppStore(state => state.audioHistory[state.currentHistoryIndex]);
  const graph=usePreviewGraph(currentAudioState);
  // A new peak preview can rescale the plot. Keep a stable amplitude axis
  // under the finger until the gesture ends.
  const [heldRange, setHeldRange] = useState<number | null>(null);
  const range = heldRange ?? graph.range;
  const spectralTraces = useAnalysis(currentAudioState?.audioBuffer, s => s.visible.some(id => id !== 'onsets' && id !== 'tempo'));
  const length = currentAudioState?.audioBuffer.length ?? 0;
  const projectTime = placing && blend === 100;
  const candidates = useAppStore(s => s.candidatePreview);
  const displayed = useMemo(() => projectTime ? timeRanges(graph.selections, length) : graph.selections,
    [projectTime, graph.selections, length]);
  const amplitudeScale = blend === 100 && !spectralTraces && !displayed.some(s => s.type !== 'time') &&
    (!currentSelection || currentSelection.type === 'time');
  const channelCount = graph.mixScale !== 1 ? graph.wave.channels : currentAudioState?.channels ?? 1;
  const isLooping = useAppStore(state => state.isLooping);
  const audition = useAppStore(timelineMode);
  const monitoring = useAppStore(s => !!s.audition);
  const gainPreview = useAppStore(state => state.previewGainEdges);
  // Extensions are framed in the full view. Pinching zooms the original
  // timeline, and Fit restores both the timeline and the extended margins.
  const fit = !isSpectrogramViewZoomed(spectrogramView);
  const before = usePlacement(s => fit ? s.before : 0);
  const after = usePlacement(s => fit ? s.after : 0);
  const projectedLength = length + before + after || 1;
  const marginLeft = before / projectedLength * 100 + '%';
  const marginRight = after / projectedLength * 100 + '%';
  const loopLength = graph.mixScale !== 1 ? graph.wave.audioBuffer.length : length;
  const loopSpans = useMemo(() => isLooping
    ? auditionSpans(scaleRegions(loopSelections, graph.mixScale), loopLength, audition, true, monitoring && gainPreview)
    : [], [isLooping, loopSelections, graph.mixScale, loopLength, audition, gainPreview, monitoring]);

  const minSpan = Math.max(0.01, 4 / Math.max(currentAudioState?.frames ?? 0, 1));
  const timeTickCount = canvasSize.width < 480 ? 3 : 5;
  const frequencyTickCount = Math.max(2, Math.min(6, Math.floor(canvasSize.height / channelCount / 36)));
  const timeTicks = useMemo(
    () => getVisibleTimeTicks(graph.duration ?? 20, spectrogramView, timeTickCount),
    [graph.duration, spectrogramView, timeTickCount],
  );

  const frequencyTicks = useMemo(
    () => getFrequencyTicks(currentAudioState?.sampleRate ?? 40000, frequencyTickCount),
    [currentAudioState?.sampleRate, frequencyTickCount],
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

  useEditorHistory();
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') ||
          (e.target instanceof Element && e.target.closest('input:not([type=range]), textarea, select, [contenteditable]'))) return;
      if (e.target instanceof HTMLInputElement && !e.ctrlKey && !e.metaKey && e.key !== 'Escape') return;
      if (placementKey(e)) return;
      if (e.target instanceof HTMLInputElement) return;
      if (currentTool(useAppStore.getState())) {
        if (e.key==='Delete' || e.key==='Backspace') { e.preventDefault();deletePoint();return; }
        if (e.key==='Escape') { useAppStore.getState().setProcessorPanel(null);return; }
      }
      if (e.key === 'Escape') {
        if(useAppStore.getState().findingSimilar){useAppStore.getState().setFindingSimilar(false);return;}
        clearSelections();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      cancelPlacement();
    };
  }, [clearSelections]);

  useEffect(() => {
    if (!containerRef.current) return;

    const resizeObserver = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setCanvasSize({ width, height });
    });

    resizeObserver.observe(plotRef.current);
    return () => resizeObserver.disconnect();
  }, []);

  // A canvas that has acquired WebGL cannot switch to 2D in place. Remount
  // just the canvas if the browser evicts the context or rejects the shader.
  useEffect(() => {
    const canvas = canvasRef.current;
    const fallback = () => setSoftware(true);
    canvas?.addEventListener('webglcontextlost', fallback);
    return () => {
      canvas?.removeEventListener('webglcontextlost', fallback);
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, [software]);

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

    try {
      rendererRef.current ??= createSpectrogramRenderer(canvas, software);
      if (currentAudioState) rendererRef.current.render(graph.spectrum, spectrogramView);
    } catch (error) {
      if (software) throw error;
      console.warn('Switching to Canvas 2D for the spectrogram', error);
      setSoftware(true);
    }
  }, [canvasSize, currentAudioState, graph.spectrum, spectrogramView, software]);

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
      if (event.target instanceof Element && event.target.closest('button')) return;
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

      const rect = plotRef.current.getBoundingClientRect();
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

  const findEdge = (point: NormalizedPoint, rect: DOMRect, touch: boolean) =>
    !placing && !analyzing && !editTimeline && (graph.mixScale !== 1 || graph.selections===selections)
      ? hitSelection(graph.selections, channelCount, spectrogramView, point, rect.width, rect.height, touch)
      : null;

  const startGesture = (e: PointerEvent<HTMLDivElement>) => {
    if (isProcessing || !currentAudioState || e.button !== 0) return;

    const rect = plotRef.current.getBoundingClientRect();
    const displayPoint = pointerToNormalizedPoint(e.clientX, e.clientY, rect);
    e.currentTarget.setPointerCapture(e.pointerId);
    const pointers = pointersRef.current;
    pointers.set(e.pointerId, displayPoint);

    if (pointers.size > 1) {
      // Discard the draft, including in instant mode. Never turn the remaining
      // finger back into a drawing or seek gesture when the other one lifts.
      syncDraftSelection(null);
      cancelTimeEdit();
      const drag = gestureRef.current;
      if (drag?.kind === 'level') {
        cancelLevelDrag(drag);
        setHeldRange(null);
      }
      if (drag?.kind === 'place' && usePlacement.getState().draft?.clip === drag.origin.clip)
        usePlacement.setState({ draft: drag.origin });
      const [a, b] = pointers.values();
      gestureRef.current = pointers.size === 2
        ? { kind: 'pinch', start: measurePinch(a, b, rect.width, rect.height), view: spectrogramView }
        : null;
      return;
    }

    const origin = usePlacement.getState().draft;
    if (origin) {
      const start = { x: (e.clientX - rect.left) / rect.width, y: displayPoint.y };
      gestureRef.current = { kind: 'place', rect, origin, start, view: spectrogramView, dragged: false };
      return;
    }
    const level = beginLevelDrag(e.target, e.clientY, range);
    if (level) {
      gestureRef.current = level;
      setHeldRange(range);
      return;
    }
    if (editTimeline && !e.altKey && beginTimeEdit(displayPoint,rect.width,rect.height)) {
      gestureRef.current={kind:'timeline',start:displayPoint,view:spectrogramView,dragged:false};
      return;
    }
    const hit = !e.metaKey && !e.ctrlKey && findEdge(displayPoint,rect,e.pointerType!=='mouse');
    if (hit) {
      gestureRef.current = {kind:'resize',hit,start:displayPoint,view:spectrogramView,dragged:false};
      return;
    }
    gestureRef.current = { kind: 'single', start: displayPoint, view: spectrogramView, dragged: false };
    if (!activeTool) return;

    const point = displayPointToSelectionPoint(
      { x: displayXToWorldX(displayPoint.x, spectrogramView), y: displayPoint.y },
      channelCount,
    );
    const brushReferenceHeight = point.coordinateSpace === 'channel-local' ? rect.height / 2 : rect.height;

    replaceOnCommitRef.current = !e.metaKey && !e.ctrlKey && !useAppStore.getState().addingSelection;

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
    if (!gesture && e.pointerType==='mouse' && !isProcessing && (selections.length || e.currentTarget.style.cursor)) {
      const rect=plotRef.current.getBoundingClientRect();
      const hit=findEdge(pointerToNormalizedPoint(e.clientX,e.clientY,rect),rect,false);
      e.currentTarget.style.cursor=hit?.cursor??'';
    }
    if (!gesture || !pointers.has(e.pointerId) || isProcessing) return;

    // Placement keeps its scale until release. Reuse the original bounds
    // instead of forcing layout after every drag label or transform update.
    const rect = gesture.kind === 'place' ? gesture.rect : plotRef.current.getBoundingClientRect();
    const displayPoint = pointerToNormalizedPoint(e.clientX, e.clientY, rect);
    pointers.set(e.pointerId, displayPoint);
    if (gesture.kind === 'pinch') {
      const [a, b] = pointers.values();
      const current = measurePinch(a, b, rect.width, rect.height);
      setSpectrogramView(pinchTimeView(gesture.view, gesture.start, current, minSpan));
      return;
    }

    if (gesture.kind === 'level') {
      moveLevelDrag(gesture, e.clientY, e.pointerType === 'touch');
      return;
    }
    if (gesture.kind === 'place') {
      if (usePlacement.getState().draft?.clip !== gesture.origin.clip) return;
      const raw = { x: (e.clientX - rect.left) / rect.width, y: displayPoint.y };
      const dx = (raw.x - gesture.start.x) * rect.width;
      const dy = (raw.y - gesture.start.y) * rect.height;
      if (!gesture.dragged && Math.hypot(dx, dy) < (e.pointerType === 'touch' ? 5 : 2)) return;
      gesture.dragged = true;
      // Keep a horizontal move in its original band despite small finger drift.
      if (e.shiftKey || (e.pointerType === 'touch' && Math.abs(dy) < 5)) raw.y = gesture.start.y;
      if (e.pointerType === 'touch' && Math.abs(dx) < 5) raw.x = gesture.start.x;
      usePlacement.setState({ draft: dragPlacement(gesture.origin, gesture.start, raw,
        gesture.view.startX, getViewSpan(gesture.view), false) });
      return;
    }
    const dx = displayPoint.x - gesture.start.x;
    const dy = displayPoint.y - gesture.start.y;
    if (!gesture.dragged && e.pointerType === 'touch' && Math.hypot(dx * rect.width, dy * rect.height) < 5) return;
    gesture.dragged = gesture.dragged || dx !== 0 || dy !== 0;
    if (gesture.kind==='resize') {
      if(gesture.dragged)syncDraftSelection(resizeSelection(gesture.hit,gesture.view,dx,dy,channelCount));
      return;
    }
    if (gesture.kind==='timeline') {
      moveTimeEdit(displayPoint);
      return;
    }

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
    if (gesture && gesture.kind !== 'pinch' && !isProcessing) updateGesture(e);
    if (gesture?.kind === 'level' && !isProcessing) {
      finishLevelDrag(gesture, e.clientX, e.clientY);
      setHeldRange(null);
      gestureRef.current = null;
    }
    if (gesture?.kind === 'place') {
      const p = usePlacement.getState().draft;
      if (p?.clip === gesture.origin.clip && !isProcessing) {
        position(gesture.dragged ? p : dragPlacement(p, gesture.start, gesture.start,
          gesture.view.startX, getViewSpan(gesture.view), true), gesture.origin);
      }
      gestureRef.current = null;
    }
    if (gesture?.kind==='timeline') commitTimeEdit();
    const draft = draftSelectionRef.current;
    cancelGesture(e);
    // The visible delay preview includes a tail. Store normalized edits
    // against the original track until Apply commits the new duration.
    const toSource = (area: SelectionArea) => scaleRegions([area], 1 / graph.mixScale)[0];
    if(gesture?.kind==='resize' && !isProcessing){
      if(draft && isValidSelection(draft,getViewSpan(gesture.view)) && graph.selections.includes(gesture.hit.selection)){
        useAppStore.getState().setRegions(selections.map(s=>s.id===gesture.hit.selection.id ? toSource(draft as SelectionArea) : s));
      }
      return;
    }
    if (!gesture || gesture.kind !== 'single' || isProcessing) return;

    if (!gesture.dragged && (!draft || e.pointerType === 'touch')) {
      if (!draft && !analyzing && !editTimeline && !isLooping && !audition) clearSelections();
      void seekPlaybackToProgress(graph.sourceX(displayXToWorldX(gesture.start.x, gesture.view)) * 100);
      return;
    }
    if (draft && isValidSelection(draft, getViewSpan(gesture.view))) {
      const committedSelection = toSource(normalizeSelection(draft as SelectionArea));
      if (editMode === 'instant') {
        replaceSelections(committedSelection);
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
    const drag = gestureRef.current;
    if (drag?.kind === 'level') {
      cancelLevelDrag(drag);
      setHeldRange(null);
    }
    if (drag?.kind === 'place' && usePlacement.getState().draft?.clip === drag.origin.clip)
      usePlacement.setState({ draft: drag.origin });
    cancelTimeEdit();
    gestureRef.current = null;
    syncDraftSelection(null);
  };

  // Placement reads the live plot bounds on pointer down and keeps that
  // scale until release. A delayed resize notification for an extension
  // must not cancel a drag that already started on the resized plot.
  const gestureWidth = placing ? null : canvasSize.width;
  useEffect(() => {
    // Warning lines can change the graph height while a point is held.
    // Automation positions use the current rect, so a height change needs no reset.
    cancelTimeEdit();
    pointersRef.current.clear();
    setHeldRange(null);
    gestureRef.current = null;
    syncDraftSelection(null);
  }, [currentAudioState, isProcessing, activeTool, gestureWidth, editTimeline, placing]);

  const props = { audio: currentAudioState, view: spectrogramView, size: canvasSize };
  const map = ((gainPreview && !placing) || inverted) && selections.length > 0;
  return (
    <div className="editor-plot">
    {placing && <PlacementBar />}
    <div className="editor-row">
    <div className="editor-timeline">
    <main
      className={'flex-1 relative bg-surface-main overflow-hidden isolate' + (currentAudioState ? placing ? ' region-moving touch-none' : heldRange ? ' level-drag touch-none' : ' cursor-crosshair touch-none' : '')}
      ref={containerRef}
      aria-label="Spectrogram"
      onPointerDown={startGesture}
      onPointerMove={updateGesture}
      onPointerLeave={e=>{e.currentTarget.style.cursor='';}}
      onPointerUp={finishGesture}
      onPointerCancel={cancelGesture}
      onLostPointerCapture={cancelGesture}
    >
      {before > 0 && <div className="region-extend" style={{ left: 0, width: marginLeft }}/>}
      {after > 0 && <div className="region-extend" style={{ right: 0, width: marginRight }}/>}
      <div ref={plotRef} className="absolute inset-y-0" style={{ left: marginLeft, right: marginRight }}>
      <canvas key={software ? '2d' : 'gpu'} hidden={!currentAudioState} ref={canvasRef}
        className="absolute inset-0 w-full h-full pointer-events-none" style={{ opacity: layerOpacity(blend).spectrum }} />
      {currentAudioState && <>
        <Waveform {...props} audio={graph.wave} remap={graph.remap} page={graph.page} range={range} color={graph.color} />
        <RepairLayer {...props} range={range}/>
        <GateLayer {...props} />
        <LevelGuides channels={channelCount} height={canvasSize.height} range={range} />
        {editTimeline && <TimeLayer {...props}/>}
        {map && <SelectionLayer {...props} selections={placing || graph.mixScale !== 1 ? displayed : selections} preview={!placing && gainPreview} />}
        <AnalysisPlot {...props} />
      </>}

      {!currentAudioState && !isProcessing ? (
        <div className="open-audio">
          <AudioLines size={44} strokeWidth={1.5} className="text-brand-blue" />
          <h2>Audio editor</h2>
          <p>Open audio or video, record a take, or turn images and text into sound. Files stay on this device.</p>
          <div>
            <button className="utility-button primary" onClick={e=>chooseFile(e.currentTarget)} aria-haspopup="dialog"><FolderOpen size={18} />Open or record</button>
            <button className="utility-button" onClick={openMeters}><SlidersVertical size={17} />Live meters</button>
          </div>
          <OpenDemo placement="editor" />
        </div>
      ) : null}

      {isProcessing ? (
        <div className="processing-overlay absolute inset-0 flex flex-col items-center justify-center bg-stone-100/50 z-50 pointer-events-none">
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
              {(amplitudeScale ? [{ progress: waveformY(1,range), label: '+1' }, { progress: .5, label: '0' },
                { progress: waveformY(-1,range), label: '−1' }] : frequencyTicks).map((tick) => (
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

      <div className={map ? "outline-selections" : ""}>
      {displayed
        .filter(s=>s.id!==currentSelection?.id)
        .flatMap((selection) => selectionToDisplaySelections(selection, channelCount))
        .map((selection) => selectionToVisibleDisplaySelection(selection, spectrogramView))
        .filter((selection): selection is SelectionArea => selection !== null)
        .map((selection) => renderSelection(selection, canvasSize))}
      </div>
      {!!candidates?.matches.length && !currentSelection && <div className="similar-preview" aria-label="Similar regions preview">
        {candidates.matches.map(s => <div key={s.id} className={s === candidates.focused?.[0] ? 'match-shape focused' : 'match-shape'}>
          {renderSelectionCopies(s,channelCount,canvasSize,spectrogramView)}
        </div>)}
      </div>}
      {currentSelection ? renderSelectionCopies(currentSelection, channelCount, canvasSize, spectrogramView) : null}

      {channelCount === 2 ? (
        <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-stone-800/20 pointer-events-none z-10">
          <div className="absolute right-4 top-1/2 -translate-y-1/2 rounded-sm bg-surface-main/80 px-1.5 py-0.5 text-[10px] font-mono font-bold text-stone-500 shadow-sm">
            L / R
          </div>
        </div>
      ) : null}

      {loopSpans.map(({ start, end }) => {
        const left = worldXToDisplayX(graph.displayX(start / loopLength), spectrogramView);
        const right = worldXToDisplayX(graph.displayX(end / loopLength), spectrogramView);
        if (right <= 0 || left >= 1) return null;
        return <div key={start} aria-hidden="true"
          className="loop-span absolute top-0 z-20 h-2 border-x-[3px] border-t-[3px] border-brand-blue pointer-events-none"
          style={{ left: left * 100 + '%', width: (right - left) * 100 + '%' }} />;
      })}
      {currentAudioState && <Playhead displayX={graph.displayX} view={spectrogramView} />}
      {placing && <RegionGhost {...props} range={range} />}
      </div>
    </main>
    {currentAudioState && <AnalysisLane {...props}/>}
    </div>
    {currentAudioState && <PlaybackMeter audio={graph.output ?? currentAudioState.audioBuffer}/>}
    </div>
    {currentAudioState && <OverloadWarning source={graph.sourceOvers}/>}
    {currentAudioState && <LayerStrip />}
    </div>
  );
}

function Playhead({ view, displayX }: { view: SpectrogramTimeView; displayX:(x:number)=>number }) {
  const progress = useAppStore(state => state.playheadProgress);
  const x = worldXToDisplayX(displayX(progress / 100), view);
  if (x < -1e-8 || x > 1 + 1e-8) return null;
  return (
    <div
      className="editor-playhead absolute inset-y-0 w-px bg-stone-900 pointer-events-none"
      style={{ left: `clamp(0px, ${x * 100}%, 100% - 1px)` }}
    >
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-0 h-0 border-l-4 border-r-4 border-t-[6px] border-l-transparent border-r-transparent border-t-stone-800" />
    </div>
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
      data-region={selection.type}
      className="absolute border border-brand-blue bg-brand-blue/10 pointer-events-none z-30"
      style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` }}
    >
      {selection.type!=='frequency' && <><i className="edge-grip inset-y-1/2 -left-px"/><i className="edge-grip inset-y-1/2 -right-px"/></>}
      {selection.type!=='time' && <><i className="edge-grip horizontal inset-x-1/2 -top-px"/><i className="edge-grip horizontal inset-x-1/2 -bottom-px"/></>}
      <div className="absolute -top-1 -left-1 w-2 h-2 bg-white border border-brand-blue" />
      <div className="absolute -top-1 -right-1 w-2 h-2 bg-white border border-brand-blue" />
      <div className="absolute -bottom-1 -left-1 w-2 h-2 bg-white border border-brand-blue" />
      <div className="absolute -bottom-1 -right-1 w-2 h-2 bg-white border border-brand-blue" />
    </div>
  );
}
