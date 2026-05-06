import { create } from 'zustand';

export type ToolType = 'rectangle' | 'time' | 'frequency' | 'lasso' | 'brush' | null;
export type ChannelSelection = 'all' | number[];
export type ChannelStrategy = 'all' | 'left' | 'right';
export type WatermarkStatus = 'idle' | 'embedded' | 'detected' | 'not-detected' | 'weak' | 'invalid';

export interface SpectrogramTimeView {
  startX: number;
  endX: number;
}

export interface SelectionArea {
  id: string;
  type: ToolType;
  startX: number; // Normalized 0..1
  startY: number; // Normalized 0..1
  endX: number;
  endY: number;
  points?: { x: number; y: number }[]; // For lasso/brush, normalized 0..1
  gain?: number;
  brushSize?: number;
  brushSizeNorm?: number;
  brushSizeXNorm?: number;
  brushSizeYNorm?: number;
  coordinateSpace?: 'full-canvas' | 'channel-local';
  channels?: ChannelSelection;
  sourcePane?: number;
}

export interface EditOperationMetadata {
  id: string;
  type: 'load' | 'gain' | 'watermark-embed';
  createdAt: number;
  gainDb?: number;
  selectionCount?: number;
  channelStrategy?: ChannelStrategy;
  dirtyFrameRange?: { start: number; end: number };
  dirtyBinRange?: { start: number; end: number };
  clippedSamples?: number;
  watermarkPayload?: string;
  watermarkStrength?: number;
  watermarkFrequencyBand?: { minHz: number; maxHz: number };
  watermarkRedundancy?: number;
}

export interface AudioHistoryState {
  sourceFileName: string | null;
  audioBuffer: AudioBuffer | null;
  spectrogramUrl: string | null;
  spectrogramPixels: Uint8ClampedArray | null;
  stftReal: Float32Array[][] | null;
  stftImag: Float32Array[][] | null;
  frames: number;
  bins: number;
  duration: number;
  sampleRate: number;
  channels: number;
  operation?: EditOperationMetadata;
}

export interface FingerprintConfig {
  payload: string;
  secretKey: string;
  detectorToken: string;
  strength: number;
  minFrequency: number;
  maxFrequency: number;
  redundancy: number;
}

export interface FingerprintDetectionResult {
  status: WatermarkStatus;
  payload: string | null;
  confidence: number;
  bitErrorRate: number | null;
  validAuth: boolean;
  detectedBits: number;
  totalBits: number;
  message: string;
}

interface AppState {
  activeTab: 'edit' | 'fingerprint';
  setActiveTab: (tab: 'edit' | 'fingerprint') => void;
  
  editMode: 'manual' | 'instant';
  setEditMode: (mode: 'manual' | 'instant') => void;
  
  gain: number;
  setGain: (gain: number) => void;
  
  activeTool: ToolType;
  setActiveTool: (tool: ToolType) => void;

  spectrogramView: SpectrogramTimeView;
  setSpectrogramView: (view: SpectrogramTimeView) => void;
  resetSpectrogramView: () => void;
  zoomSpectrogramView: (anchorDisplayX: number, deltaY: number, minSpan?: number) => void;
  panSpectrogramView: (deltaX: number) => void;
  
  brushSize: number;
  setBrushSize: (size: number) => void;
  
  selections: SelectionArea[];
  addSelection: (selection: SelectionArea) => void;
  replaceSelections: (selection: SelectionArea) => void;
  clearSelections: () => void;
  
  // Unified history for Audio states
  audioHistory: AudioHistoryState[];
  currentHistoryIndex: number;
  loadAudioDocument: (state: AudioHistoryState) => void;
  pushAudioHistory: (state: AudioHistoryState, options?: { preserveSelections?: boolean }) => void;
  undo: () => void;
  redo: () => void;
  processingWarning: string | null;
  setProcessingWarning: (warning: string | null) => void;

  fingerprint: FingerprintConfig;
  setFingerprintPayload: (payload: string) => void;
  setFingerprintSecretKey: (secretKey: string) => void;
  setFingerprintDetectorToken: (detectorToken: string) => void;
  generateFingerprintSecretKey: () => void;
  setFingerprintStrength: (strength: number) => void;
  setFingerprintFrequencyBand: (band: { minFrequency: number; maxFrequency: number }) => void;
  setFingerprintRedundancy: (redundancy: number) => void;
  detectionResult: FingerprintDetectionResult | null;
  setDetectionResult: (result: FingerprintDetectionResult | null) => void;

  isPlaying: boolean;
  setIsPlaying: (playing: boolean) => void;
  togglePlayback: () => void;
  playheadProgress: number; // 0..100
  setPlayheadProgress: (progress: number) => void;
  
  volume: number;
  setVolume: (vol: number) => void;
  
  isProcessing: boolean;
  setIsProcessing: (proc: boolean) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  activeTab: 'edit',
  setActiveTab: (tab) => set({ activeTab: tab }),
  
  editMode: 'manual',
  setEditMode: (mode) => set({ editMode: mode }),
  
  gain: 0,
  setGain: (gain) => set({ gain }),
  
  activeTool: 'rectangle',
  setActiveTool: (tool) => set({ activeTool: tool }),

  spectrogramView: { startX: 0, endX: 1 },
  setSpectrogramView: (view) => set({ spectrogramView: normalizeSpectrogramView(view) }),
  resetSpectrogramView: () => set({ spectrogramView: { startX: 0, endX: 1 } }),
  zoomSpectrogramView: (anchorDisplayX, deltaY, minSpan = 0.01) => set((state) => ({
    spectrogramView: zoomSpectrogramTimeView(state.spectrogramView, anchorDisplayX, deltaY, minSpan),
  })),
  panSpectrogramView: (deltaX) => set((state) => ({
    spectrogramView: panSpectrogramTimeView(state.spectrogramView, deltaX),
  })),
  
  brushSize: 10,
  setBrushSize: (size) => set({ brushSize: size }),
  
  selections: [],
  addSelection: (sel) => set((state) => ({ selections: [...state.selections, sel] })),
  replaceSelections: (sel) => set({ selections: [sel] }),
  clearSelections: () => set({ selections: [] }),
  
  audioHistory: [],
  currentHistoryIndex: -1,

  loadAudioDocument: (audioState: AudioHistoryState) => set({
    audioHistory: [audioState],
    currentHistoryIndex: 0,
    selections: [],
    spectrogramView: { startX: 0, endX: 1 },
    playheadProgress: 0,
    isPlaying: false,
    processingWarning: null,
    detectionResult: null,
  }),
  
  pushAudioHistory: (audioState: AudioHistoryState, options) => set((state) => {
    const newHistory = state.audioHistory.slice(0, state.currentHistoryIndex + 1);
    newHistory.push(audioState);
    if (newHistory.length > 50) newHistory.shift(); // Keep bounded while leaving enough room for editing sessions.
    
    return {
      audioHistory: newHistory,
      currentHistoryIndex: newHistory.length - 1,
      selections: options?.preserveSelections ? state.selections : []
    };
  }),

  undo: () => set((state) => {
    if (state.currentHistoryIndex > 0) {
      return { currentHistoryIndex: state.currentHistoryIndex - 1, selections: [] };
    }
    return state;
  }),
  redo: () => set((state) => {
    if (state.currentHistoryIndex < state.audioHistory.length - 1) {
      return { currentHistoryIndex: state.currentHistoryIndex + 1, selections: [] };
    }
    return state;
  }),

  processingWarning: null,
  setProcessingWarning: (warning) => set({ processingWarning: warning }),

  fingerprint: {
    payload: '',
    secretKey: '',
    detectorToken: '',
    strength: 80,
    minFrequency: 800,
    maxFrequency: 6500,
    redundancy: 8,
  },
  setFingerprintPayload: (payload) => set((state) => ({
    fingerprint: { ...state.fingerprint, payload: payload.slice(0, 24) },
  })),
  setFingerprintSecretKey: (secretKey) => set((state) => ({
    fingerprint: { ...state.fingerprint, secretKey: secretKey.slice(0, 96) },
  })),
  setFingerprintDetectorToken: (detectorToken) => set((state) => ({
    fingerprint: { ...state.fingerprint, detectorToken: detectorToken.slice(0, 512) },
  })),
  generateFingerprintSecretKey: () => set((state) => ({
    fingerprint: { ...state.fingerprint, secretKey: generateReadableKey() },
  })),
  setFingerprintStrength: (strength) => set((state) => ({
    fingerprint: { ...state.fingerprint, strength: Math.max(60, Math.min(100, strength)) },
  })),
  setFingerprintFrequencyBand: (band) => set((state) => ({
    fingerprint: {
      ...state.fingerprint,
      minFrequency: Math.max(80, Math.min(18000, band.minFrequency)),
      maxFrequency: Math.max(120, Math.min(20000, band.maxFrequency)),
    },
  })),
  setFingerprintRedundancy: (redundancy) => set((state) => ({
    fingerprint: { ...state.fingerprint, redundancy: Math.max(1, Math.min(8, Math.round(redundancy))) },
  })),
  detectionResult: null,
  setDetectionResult: (detectionResult) => set({ detectionResult }),
  
  isPlaying: false,
  setIsPlaying: (playing: boolean) => set({ isPlaying: playing }),
  togglePlayback: () => set((state) => {
    const hasAudio = state.currentHistoryIndex >= 0 && !!state.audioHistory[state.currentHistoryIndex]?.audioBuffer;
    if (!hasAudio || state.isProcessing) return { isPlaying: false };
    return { isPlaying: !state.isPlaying };
  }),
  
  playheadProgress: 0,
  setPlayheadProgress: (progress) => set({ playheadProgress: progress }),
  
  volume: 80,
  setVolume: (volume) => set({ volume }),
  
  isProcessing: false,
  setIsProcessing: (proc) => set(proc ? { isProcessing: proc, isPlaying: false } : { isProcessing: proc }),
}));

function generateReadableKey() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function clamp01(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(value, 1));
}

function normalizeSpectrogramView(view: SpectrogramTimeView): SpectrogramTimeView {
  const startX = clamp01(Math.min(view.startX, view.endX));
  const endX = clamp01(Math.max(view.startX, view.endX));
  if (endX <= startX) return { startX: 0, endX: 1 };
  return { startX, endX };
}

function zoomSpectrogramTimeView(
  view: SpectrogramTimeView,
  anchorDisplayX: number,
  deltaY: number,
  minSpan: number,
): SpectrogramTimeView {
  const normalizedView = normalizeSpectrogramView(view);
  const span = normalizedView.endX - normalizedView.startX;
  const anchor = clamp01(anchorDisplayX);
  const anchorWorldX = normalizedView.startX + anchor * span;
  const zoomFactor = Math.exp(deltaY * 0.001);
  const nextSpan = Math.max(Math.min(span * zoomFactor, 1), Math.max(0.0001, minSpan));
  let startX = anchorWorldX - anchor * nextSpan;
  let endX = startX + nextSpan;

  if (startX < 0) {
    endX -= startX;
    startX = 0;
  }

  if (endX > 1) {
    startX -= endX - 1;
    endX = 1;
  }

  return normalizeSpectrogramView({ startX, endX });
}

function panSpectrogramTimeView(view: SpectrogramTimeView, deltaX: number): SpectrogramTimeView {
  const normalizedView = normalizeSpectrogramView(view);
  const span = normalizedView.endX - normalizedView.startX;
  if (span >= 1) return { startX: 0, endX: 1 };

  const maxStart = 1 - span;
  const startX = Math.max(0, Math.min(maxStart, normalizedView.startX + deltaX));
  return { startX, endX: startX + span };
}
