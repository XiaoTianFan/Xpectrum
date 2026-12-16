import type { SelectionArea, SpectrogramTimeView, ToolType } from '../store';

export type FrequencyScale = 'linear' | 'mel';

export const DEFAULT_FREQUENCY_SCALE: FrequencyScale = 'mel';

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface ChannelPanePoint extends NormalizedPoint {
  channelIndex: number;
  coordinateSpace: 'full-canvas' | 'channel-local';
}

export interface SpectrogramMetrics {
  duration: number;
  sampleRate: number;
  frames: number;
  bins: number;
}

export interface SpectrogramTilePlan {
  tileFrames: number;
  tileBins: number;
  columns: number;
  rows: number;
  overviewLevels: number[];
}

export function clamp01(value: number) {
  return Math.max(0, Math.min(value, 1));
}

export function getViewSpan(view: SpectrogramTimeView) {
  return Math.max(0, clamp01(view.endX) - clamp01(view.startX));
}

export function isSpectrogramViewZoomed(view: SpectrogramTimeView) {
  return getViewSpan(view) < 0.999;
}

export function displayXToWorldX(displayX: number, view: SpectrogramTimeView) {
  const startX = clamp01(Math.min(view.startX, view.endX));
  return clamp01(startX + clamp01(displayX) * Math.max(getViewSpan(view), 0.0001));
}

export function worldXToDisplayX(worldX: number, view: SpectrogramTimeView) {
  const startX = clamp01(Math.min(view.startX, view.endX));
  const span = Math.max(getViewSpan(view), 0.0001);
  return (clamp01(worldX) - startX) / span;
}

export function zoomTimeView(
  view: SpectrogramTimeView,
  anchorDisplayX: number,
  deltaY: number,
  limits: { minSpan?: number } = {},
): SpectrogramTimeView {
  return scaleTimeView(view, anchorDisplayX, anchorDisplayX, Math.exp(deltaY * 0.001), limits.minSpan);
}

export interface Pinch {
  centerX: number;
  distance: number;
}

// Measure distance in CSS pixels so diagonal pinches work in either orientation.
export function measurePinch(a: NormalizedPoint, b: NormalizedPoint, width: number, height: number): Pinch {
  return {
    centerX: (a.x + b.x) / 2,
    distance: Math.max(1, Math.hypot((a.x - b.x) * width, (a.y - b.y) * height)),
  };
}

export function pinchTimeView(view: SpectrogramTimeView, start: Pinch, current: Pinch, minSpan?: number) {
  return scaleTimeView(view, start.centerX, current.centerX, start.distance / current.distance, minSpan);
}

function scaleTimeView(
  view: SpectrogramTimeView,
  fromX: number,
  toX: number,
  factor: number,
  minSpan = 0.01,
): SpectrogramTimeView {
  // Keep the time under the original midpoint under the moving fingers.
  const anchor = displayXToWorldX(fromX, view);
  const span = Math.min(1, Math.max(0.0001, minSpan, getViewSpan(view) * factor));
  const startX = anchor - clamp01(toX) * span;
  return clampTimeViewToBounds({ startX, endX: startX + span });
}

export function panTimeView(
  view: SpectrogramTimeView,
  delta: number,
): SpectrogramTimeView {
  const span = getViewSpan(view);
  if (span >= 0.999) return { startX: 0, endX: 1 };

  const startX = Math.max(0, Math.min(1 - span, Math.min(view.startX, view.endX) + delta));
  return { startX, endX: startX + span };
}

function clampTimeViewToBounds(view: SpectrogramTimeView): SpectrogramTimeView {
  const span = Math.max(0.0001, Math.min(1, view.endX - view.startX));
  let startX = view.startX;
  let endX = view.endX;

  if (startX < 0) {
    endX -= startX;
    startX = 0;
  }

  if (endX > 1) {
    startX -= endX - 1;
    endX = 1;
  }

  startX = Math.max(0, Math.min(1 - span, startX));
  return { startX, endX: startX + span };
}

export function pointerToNormalizedPoint(clientX: number, clientY: number, rect: DOMRect): NormalizedPoint {
  return {
    x: clamp01((clientX - rect.left) / rect.width),
    y: clamp01((clientY - rect.top) / rect.height),
  };
}

export function pointerToSelectionPoint(clientX: number, clientY: number, rect: DOMRect, channels: number): ChannelPanePoint {
  const point = pointerToNormalizedPoint(clientX, clientY, rect);
  return displayPointToSelectionPoint(point, channels);
}

export function displayPointToSelectionPoint(point: NormalizedPoint, channels: number): ChannelPanePoint {
  if (channels !== 2) {
    return {
      ...point,
      channelIndex: 0,
      coordinateSpace: 'full-canvas',
    };
  }

  const channelIndex = point.y < 0.5 ? 0 : 1;
  const paneTop = channelIndex === 0 ? 0 : 0.5;

  return {
    x: point.x,
    y: clamp01((point.y - paneTop) * 2),
    channelIndex,
    coordinateSpace: 'channel-local',
  };
}

export function displayPointToPaneLocalPoint(point: NormalizedPoint, sourcePane: number, channels: number): NormalizedPoint {
  if (channels !== 2) {
    return point;
  }

  const paneTop = sourcePane === 0 ? 0 : 0.5;
  return {
    x: point.x,
    y: clamp01((point.y - paneTop) * 2),
  };
}

export function channelLocalYToDisplayY(localY: number, channelIndex: number, channels: number) {
  if (channels !== 2) {
    return clamp01(localY);
  }

  return clamp01(channelIndex * 0.5 + clamp01(localY) * 0.5);
}

export function selectionToDisplaySelections(selection: SelectionArea, channels: number): SelectionArea[] {
  if (channels !== 2 || selection.coordinateSpace !== 'channel-local') {
    return [selection];
  }

  const targetChannels = selection.channels === 'all'
    ? [0, 1]
    : selection.channels ?? [selection.sourcePane ?? 0];

  return targetChannels.map((channelIndex) => selectionToDisplaySelection(selection, channelIndex, channels));
}

export function selectionToVisibleDisplaySelection(
  selection: SelectionArea,
  view: SpectrogramTimeView,
): SelectionArea | null {
  if (!selectionOverlapsView(selection, view)) return null;

  return {
    ...selection,
    brushSizeXNorm: selection.brushSizeXNorm && selection.brushSizeXNorm / getViewSpan(view),
    startX: worldXToDisplayX(selection.startX, view),
    endX: worldXToDisplayX(selection.endX, view),
    points: selection.points?.map((point) => ({
      x: worldXToDisplayX(point.x, view),
      y: point.y,
    })),
  };
}

function selectionOverlapsView(selection: SelectionArea, view: SpectrogramTimeView) {
  if (selection.type === 'frequency') return true;

  const points = selection.points;
  const bounds = points && points.length > 0
    ? points.reduce(
        (current, point) => ({
          minX: Math.min(current.minX, point.x),
          maxX: Math.max(current.maxX, point.x),
        }),
        { minX: points[0].x, maxX: points[0].x },
      )
    : {
        minX: Math.min(selection.startX, selection.endX),
        maxX: Math.max(selection.startX, selection.endX),
      };

  const viewStart = Math.min(view.startX, view.endX);
  const viewEnd = Math.max(view.startX, view.endX);
  const radius = (selection.brushSizeXNorm ?? 0) / 2;
  return bounds.maxX + radius >= viewStart && bounds.minX - radius <= viewEnd;
}

function selectionToDisplaySelection(selection: SelectionArea, channelIndex: number, channels: number): SelectionArea {
  return {
    ...selection,
    id: `${selection.id}:${channelIndex}`,
    brushSizeYNorm: selection.brushSizeYNorm && selection.brushSizeYNorm / channels,
    startY: channelLocalYToDisplayY(selection.startY, channelIndex, channels),
    endY: channelLocalYToDisplayY(selection.endY, channelIndex, channels),
    points: selection.points?.map((point) => ({
      x: point.x,
      y: channelLocalYToDisplayY(point.y, channelIndex, channels),
    })),
    coordinateSpace: 'full-canvas',
    sourcePane: channelIndex,
  };
}

export function selectionToFrameRange(selection: Pick<SelectionArea, 'startX' | 'endX'>, frames: number) {
  const start = Math.floor(Math.min(selection.startX, selection.endX) * Math.max(frames - 1, 0));
  const end = Math.ceil(Math.max(selection.startX, selection.endX) * Math.max(frames - 1, 0));

  return {
    start: Math.max(0, Math.min(start, Math.max(frames - 1, 0))),
    end: Math.max(0, Math.min(end, Math.max(frames - 1, 0))),
  };
}

export function selectionToBinRange(
  selection: Pick<SelectionArea, 'startY' | 'endY'>,
  bins: number,
  sampleRate?: number,
  frequencyScale: FrequencyScale = sampleRate ? DEFAULT_FREQUENCY_SCALE : 'linear',
) {
  const visualTop = Math.min(selection.startY, selection.endY);
  const visualBottom = Math.max(selection.startY, selection.endY);
  let topBin: number;
  let bottomBin: number;

  if (sampleRate) {
    const nyquist = getNyquist(sampleRate);
    const maxBin = Math.max(bins - 1, 0);
    topBin = visualBottom >= 1
      ? 0
      : Math.floor((normalizedToFrequency(visualBottom, sampleRate, frequencyScale) / Math.max(nyquist, 1)) * maxBin);
    bottomBin = Math.ceil((normalizedToFrequency(visualTop, sampleRate, frequencyScale) / Math.max(nyquist, 1)) * maxBin);
  } else {
    topBin = Math.floor((1 - visualBottom) * Math.max(bins - 1, 0));
    bottomBin = Math.ceil((1 - visualTop) * Math.max(bins - 1, 0));
  }

  return {
    start: Math.max(0, Math.min(topBin, Math.max(bins - 1, 0))),
    end: Math.max(0, Math.min(bottomBin, Math.max(bins - 1, 0))),
  };
}

export function normalizedToFrameIndex(x: number, frames: number) {
  return Math.round(clamp01(x) * Math.max(frames - 1, 0));
}

export function normalizedToBinIndex(
  y: number,
  bins: number,
  sampleRate?: number,
  frequencyScale: FrequencyScale = sampleRate ? DEFAULT_FREQUENCY_SCALE : 'linear',
) {
  if (!sampleRate) {
    return Math.round((1 - clamp01(y)) * Math.max(bins - 1, 0));
  }

  return frequencyToBinIndex(normalizedToFrequency(y, sampleRate, frequencyScale), bins, sampleRate);
}

export function frameIndexToNormalized(frameIndex: number, frames: number) {
  if (frames <= 1) return 0;
  return clamp01(frameIndex / (frames - 1));
}

export function binIndexToNormalized(
  binIndex: number,
  bins: number,
  sampleRate?: number,
  frequencyScale: FrequencyScale = sampleRate ? DEFAULT_FREQUENCY_SCALE : 'linear',
) {
  if (bins <= 1) return 1;
  if (sampleRate) {
    return frequencyToNormalized(binIndexToFrequency(binIndex, bins, sampleRate), sampleRate, frequencyScale);
  }

  return clamp01(1 - binIndex / (bins - 1));
}

export function normalizedToTime(x: number, duration: number) {
  return clamp01(x) * duration;
}

export function normalizedToFrequency(
  y: number,
  sampleRate: number,
  frequencyScale: FrequencyScale = DEFAULT_FREQUENCY_SCALE,
) {
  const nyquist = getNyquist(sampleRate);
  const normalizedY = clamp01(y);

  if (frequencyScale === 'linear') {
    return (1 - normalizedY) * nyquist;
  }

  return melToHz((1 - normalizedY) * hzToMel(nyquist));
}

export function frequencyToNormalized(
  frequency: number,
  sampleRate: number,
  frequencyScale: FrequencyScale = DEFAULT_FREQUENCY_SCALE,
) {
  const nyquist = getNyquist(sampleRate);
  if (nyquist <= 0) return 1;

  if (frequencyScale === 'linear') {
    return clamp01(1 - frequency / nyquist);
  }

  const nyquistMel = hzToMel(nyquist);
  if (nyquistMel <= 0) return 1;

  const safeFrequency = Math.max(0, Math.min(nyquist, frequency));
  return clamp01(1 - hzToMel(safeFrequency) / nyquistMel);
}

export function binIndexToFrequency(binIndex: number, bins: number, sampleRate: number) {
  if (bins <= 1) return 0;
  return clamp01(binIndex / (bins - 1)) * getNyquist(sampleRate);
}

export function frequencyToBinIndex(frequency: number, bins: number, sampleRate: number) {
  if (bins <= 1) return 0;
  const nyquist = getNyquist(sampleRate);
  if (nyquist <= 0) return 0;

  return Math.max(0, Math.min(
    Math.max(bins - 1, 0),
    Math.round((Math.max(0, Math.min(frequency, nyquist)) / nyquist) * Math.max(bins - 1, 0)),
  ));
}

function getNyquist(sampleRate: number) {
  return Math.max(0, sampleRate / 2);
}

function hzToMel(frequency: number) {
  return 2595 * Math.log10(1 + Math.max(0, frequency) / 700);
}

function melToHz(mel: number) {
  return 700 * (Math.pow(10, Math.max(0, mel) / 2595) - 1);
}

export function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';

  // A decoder can resample an exact second one sample short. Round to the
  // same millisecond precision as the time axis before dropping fractions.
  const wholeSeconds = Math.floor(Math.round(seconds * 1000) / 1000);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainingSeconds = wholeSeconds % 60;

  if (minutes < 60) {
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}:${remainingMinutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
}

export function formatFrequency(hz: number) {
  if (!Number.isFinite(hz) || hz <= 0) return '0Hz';
  if (hz >= 1000) {
    const khz = hz / 1000;
    return `${khz >= 10 ? khz.toFixed(0) : khz.toFixed(1)}kHz`;
  }
  return `${Math.round(hz)}Hz`;
}

export function getTimeTicks(duration: number, count = 5) {
  return Array.from({ length: count }, (_, index) => {
    const progress = count === 1 ? 0 : index / (count - 1);
    return {
      progress,
      label: formatTime(progress * duration),
    };
  });
}

export function getVisibleTimeTicks(duration: number, view: SpectrogramTimeView, count = 5) {
  const interval = duration * getViewSpan(view) / Math.max(1, count - 1);
  const precision = interval < 0.1 ? 3 : interval < 1 ? 2 : interval < 2 ? 1 : 0;
  const scale = 10 ** precision;
  return Array.from({ length: count }, (_, index) => {
    const progress = count === 1 ? 0 : index / (count - 1);
    const units = Math.round(displayXToWorldX(progress, view) * duration * scale);
    const fraction = precision ? '.' + String(units % scale).padStart(precision, '0') : '';
    return {
      progress,
      label: formatTime(units / scale) + fraction,
    };
  });
}

export function getFrequencyTicks(
  sampleRate: number,
  count = 5,
  frequencyScale: FrequencyScale = DEFAULT_FREQUENCY_SCALE,
) {
  return Array.from({ length: count }, (_, index) => {
    const progress = count === 1 ? 0 : index / (count - 1);
    const frequency = normalizedToFrequency(progress, sampleRate, frequencyScale);
    return {
      progress,
      label: formatFrequency(frequency),
    };
  });
}

export function getSpectrogramTilePlan(frames: number, bins: number, tileFrames = 512, tileBins = 512): SpectrogramTilePlan {
  const safeFrames = Math.max(1, frames);
  const safeBins = Math.max(1, bins);
  const overviewLevels = [1];
  let level = 2;

  while (safeFrames / level > tileFrames || safeBins / level > tileBins) {
    overviewLevels.push(level);
    level *= 2;
  }

  return {
    tileFrames,
    tileBins,
    columns: Math.ceil(safeFrames / tileFrames),
    rows: Math.ceil(safeBins / tileBins),
    overviewLevels,
  };
}

export function isAreaTool(tool: ToolType) {
  return tool === 'rectangle' || tool === 'time' || tool === 'frequency';
}

export function getPointDistance(a: NormalizedPoint, b: NormalizedPoint) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

export function getNormalizedBrushSize(brushSizePx: number, width: number, height: number) {
  const referenceSize = Math.max(1, Math.min(width, height));
  return brushSizePx / referenceSize;
}

export function getDisplayBrushSize(selection: Pick<SelectionArea, 'brushSize' | 'brushSizeNorm'>, width: number, height: number) {
  if (selection.brushSize) {
    return selection.brushSize;
  }

  if (selection.brushSizeNorm) {
    return selection.brushSizeNorm * Math.max(1, Math.min(width, height));
  }

  return 10;
}

export function normalizeSelection(selection: SelectionArea): SelectionArea {
  if (selection.type === 'time') {
    return {
      ...selection,
      startY: 0,
      endY: 1,
      points: undefined,
    };
  }

  if (selection.type === 'frequency') {
    return {
      ...selection,
      startX: 0,
      endX: 1,
      points: undefined,
    };
  }

  if (selection.type === 'rectangle') {
    return {
      ...selection,
      points: undefined,
    };
  }

  if (selection.type === 'lasso' && selection.points && selection.points.length > 2) {
    const [firstPoint] = selection.points;
    const lastPoint = selection.points[selection.points.length - 1];
    const points = getPointDistance(firstPoint, lastPoint) < 0.001
      ? selection.points
      : [...selection.points, firstPoint];

    return {
      ...selection,
      points,
    };
  }

  return selection;
}
