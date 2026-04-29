import { SelectionArea, ToolType } from '../store';

export interface NormalizedPoint {
  x: number;
  y: number;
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

export function pointerToNormalizedPoint(clientX: number, clientY: number, rect: DOMRect): NormalizedPoint {
  return {
    x: clamp01((clientX - rect.left) / rect.width),
    y: clamp01((clientY - rect.top) / rect.height),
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

export function selectionToBinRange(selection: Pick<SelectionArea, 'startY' | 'endY'>, bins: number) {
  const visualTop = Math.min(selection.startY, selection.endY);
  const visualBottom = Math.max(selection.startY, selection.endY);
  const topBin = Math.floor((1 - visualBottom) * Math.max(bins - 1, 0));
  const bottomBin = Math.ceil((1 - visualTop) * Math.max(bins - 1, 0));

  return {
    start: Math.max(0, Math.min(topBin, Math.max(bins - 1, 0))),
    end: Math.max(0, Math.min(bottomBin, Math.max(bins - 1, 0))),
  };
}

export function normalizedToFrameIndex(x: number, frames: number) {
  return Math.round(clamp01(x) * Math.max(frames - 1, 0));
}

export function normalizedToBinIndex(y: number, bins: number) {
  return Math.round((1 - clamp01(y)) * Math.max(bins - 1, 0));
}

export function frameIndexToNormalized(frameIndex: number, frames: number) {
  if (frames <= 1) return 0;
  return clamp01(frameIndex / (frames - 1));
}

export function binIndexToNormalized(binIndex: number, bins: number) {
  if (bins <= 1) return 1;
  return clamp01(1 - binIndex / (bins - 1));
}

export function normalizedToTime(x: number, duration: number) {
  return clamp01(x) * duration;
}

export function normalizedToFrequency(y: number, sampleRate: number) {
  return (1 - clamp01(y)) * (sampleRate / 2);
}

export function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';

  const wholeSeconds = Math.floor(seconds);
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

export function getFrequencyTicks(sampleRate: number, count = 5) {
  const nyquist = sampleRate / 2;
  return Array.from({ length: count }, (_, index) => {
    const progress = count === 1 ? 0 : index / (count - 1);
    const frequency = nyquist * (1 - progress);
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
  if (selection.brushSizeNorm) {
    return selection.brushSizeNorm * Math.max(1, Math.min(width, height));
  }

  return selection.brushSize ?? 10;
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
