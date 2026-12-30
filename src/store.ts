import { matchPair } from './lib/processors/ambienceMatch';
import { editorDuration } from './lib/processors/mixing';
import { defaultSimilarity, type Similarity } from './lib/similarity';
import { appendRevision, beginGesture, change, emptyHistory, finishGesture, regionState, travel, type EditorHistory } from './lib/editorHistory';
import type { Alignment } from './lib/processors/alignment';
import { mapRegions, mapTime, scaleRegions, rebaseStretch, type Stretch, type Point } from './lib/processors/warp';
import { toolsFor, type Panel, type Effect, type Monitor, type Tools } from './lib/processors/model';
import type { TargetReport } from './lib/processors/target';
import { adjustGain, resetGain, type LoudnessMatch } from './lib/loudnessMatch';
import { closeRecording, openRecordings, switchRecording, toggleComparison, type ImportedRecording, type Recording } from './lib/recordings';
import type { Speed } from './lib/dsp/playbackRate';
import type { Audition } from './lib/dsp/audition';
import type { PcmAudio } from './lib/dsp/pcm';
import type { AudioTracks, VideoSource } from './lib/importAudio';
import type { Spectrogram } from './lib/audioEngine';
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
  type: 'load' | 'match-time' | 'match-level' | 'gain' | 'watermark-embed' | 'band-cut' | 'copy' | 'move' | 'sonify' | Effect['kind'];
  effect?: Effect;
  anchors?: { before: Stretch; after: Stretch };
  previousVolume?: number;
  report?: TargetReport;
  bandCut?: import('./lib/dsp/bandCut').BandCut;
  createdAt: number;
  gainDb?: number;
  hardness?: number;
  selectionCount?: number;
  channelStrategy?: ChannelStrategy;
  dirtyFrameRange?: { start: number; end: number };
  dirtyBinRange?: { start: number; end: number };
  clippedSamples?: number;
  watermarkPayload?: string;
  watermarkStrength?: number;
  watermarkFrequencyBand?: { minHz: number; maxHz: number };
  watermarkRedundancy?: number;
  watermarkBandProfile?: string;
  watermarkKeyId?: string;
  watermarkVerificationStatus?: string;
  watermarkCarriers?: number;
}

export interface AudioHistoryState {
  sourceFileName: string | null;
  sourceDepth?: number;
  audioBuffer: PcmAudio;
  spectrogram: Spectrogram;
  frames: number;
  bins: number;
  duration: number;
  sampleRate: number;
  channels: number;
  operation?: EditOperationMetadata;
  timeMap?: Point[];
}

export interface FingerprintConfig {
  payload: string;
  privateEmbedKey: string;
  publicDetectorToken: string;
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

function timeHistory(state: AppState, step:number) {
  const before=state.audioHistory[state.currentHistoryIndex];
  const after=state.audioHistory[state.currentHistoryIndex+step];
  const op = (step > 0 ? after : before).operation;
  const tools = op?.anchors ? {trackTools:{...state.trackTools, stretch:step>0 ? op.anchors.after : op.anchors.before}} : {};
  if (op?.type==='match-level') return {volumeDb: step>0 ? 0 : op.previousVolume, loudnessMatch:null};
  if (before.timeMap===after.timeMap && before.duration===after.duration) return tools;
  const seconds=mapTime(before.timeMap,editorDuration(state)*state.playheadProgress/100,true);
  return { ...tools, alignment:null, alignmentPreview:null, documentId:state.documentId+1,
    playheadProgress:100*clamp01(mapTime(after.timeMap,seconds)/after.duration),
  };
}

function selectionMonitor(s: AppState) {
  return s.processorPanel==='repair' || s.processorPanel==='fade' ? null : s.monitor;
}

export interface AppState {
  trackTools: Tools;
  setEffect: (effect: Effect) => void;
  findingSimilar:boolean;
  candidatePreview: { matches: SelectionArea[]; focused: [SelectionArea] | null } | null;
  setFindingSimilar:(open:boolean)=>void;
  similarity:Similarity;
  setSimilarity:(options:Similarity)=>void;
  processorPanel: Panel | null;
  setProcessorPanel: (panel: Panel | null) => void;
  gatePreview: boolean;
  setGatePreview: (on: boolean) => void;
  monitor: Monitor | null;
  setMonitor: (monitor: Monitor | null) => void;
  activeTab: 'edit' | 'analysis' | 'fingerprint';
  blend: number;
  setBlend: (value: number) => void;
  selectionInverted: boolean;
  invertSelection: () => void;
  setActiveTab: (tab: 'edit' | 'analysis' | 'fingerprint') => void;
  
  editMode: 'manual' | 'instant';
  setEditMode: (mode: 'manual' | 'instant') => void;
  
  hardness: number;
  setHardness: (hardness: number) => void;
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
  
  addingSelection: boolean;
  toggleAddSelection: () => void;
  selections: SelectionArea[];
  addSelection: (selection: SelectionArea) => void;
  setRegions: (selections: SelectionArea[]) => void;
  replaceSelections: (selection: SelectionArea) => void;
  clearSelections: () => void;
  
  // This stays stable when the oldest undo entries are evicted.
  documentId: number;
  recordings: Recording[];
  activeRecording: number;
  comparison: number[];
  openFiles: (inputs: ImportedRecording[], alternateTrack?: boolean) => void;
  compareCopy: (copy: AudioHistoryState) => void;
  switchRecording: (id: number) => void;
  toggleComparison: (id: number) => void;
  clearComparison: () => void;
  closeAll: () => void;
  audioHistory: AudioHistoryState[];
  currentHistoryIndex: number;
  audioTracks: AudioTracks | null;
  video: VideoSource | null;
  videoVisible: boolean;
  setVideoVisible: (visible: boolean) => void;
  loadAudioDocument: (state: AudioHistoryState, tracks?: AudioTracks, video?: VideoSource) => void;
  closeAudioDocument: () => void;
  pushAudioHistory: (state: AudioHistoryState, options?: { preserveSelections?: boolean; warp?: Point[]; placedAt?: number }) => void;
  editorHistory: EditorHistory;
  beginEdit: () => void;
  endEdit: () => void;
  undo: () => void;
  redo: () => void;
  processingWarning: string | null;
  setProcessingWarning: (warning: string | null) => void;

  fingerprint: FingerprintConfig;
  setFingerprintPayload: (payload: string) => void;
  setFingerprintPrivateEmbedKey: (privateEmbedKey: string) => void;
  setFingerprintPublicDetectorToken: (publicDetectorToken: string) => void;
  setFingerprintStrength: (strength: number) => void;
  setFingerprintFrequencyBand: (band: { minFrequency: number; maxFrequency: number }) => void;
  setFingerprintRedundancy: (redundancy: number) => void;
  detectionResult: FingerprintDetectionResult | null;
  setDetectionResult: (result: FingerprintDetectionResult | null) => void;

  loopOverride: SelectionArea[] | null;
  audition: Audition | null;
  toggleAudition: (mode: Audition) => void;
  previewGainEdges: boolean;
  setPreviewGainEdges: (value: boolean) => void;
  isLooping: boolean;
  toggleLoop: () => void;
  isPlaying: boolean;
  setIsPlaying: (playing: boolean) => void;
  togglePlayback: () => void;
  playheadProgress: number; // 0..100
  setPlayheadProgress: (progress: number) => void;
  
  speed: Speed;
  keepPitch: boolean;
  setSpeed: (speed: Speed) => void;
  setKeepPitch: (value: boolean) => void;
  loudnessMatch: LoudnessMatch | null;
  setLoudnessMatch: (match: LoudnessMatch | null) => void;
  alignment: Alignment | null;
  alignmentPreview: Alignment | null;
  matchDialogOpen: boolean;
  setMatchDialogOpen: (open: boolean) => void;
  volumeDb: number;
  setVolumeDb: (db: number) => void;
  resetVolumeDb: () => void;
  
  isProcessing: boolean;
  setIsProcessing: (proc: boolean) => void;
}

export function selectionTool(s: AppState): ToolType {
  return s.blend === 100 && s.activeTool ? 'time' : s.activeTool;
}

export const useAppStore = create<AppState>((set) => ({
  trackTools: toolsFor(48000),
  findingSimilar:false,
  candidatePreview: null,
  similarity:defaultSimilarity,
  setSimilarity: similarity=>set(s=>change(s,{similarity})),
  setFindingSimilar: findingSimilar=>set(s=>({findingSimilar:findingSimilar && !!s.selections.length,monitor:null})),
  processorPanel: null,
  gatePreview: false,
  monitor: null,
  setMonitor: monitor => set({ monitor }),
  setProcessorPanel: processorPanel => set(s => ({
    processorPanel, findingSimilar:false, gatePreview: processorPanel === 'gate', monitor: null,
    ...(processorPanel === 'ambience' && {trackTools: {...s.trackTools, ambience: matchPair(s)}}),
  })),
  setGatePreview: gatePreview => set(s => change(s, { gatePreview })),
  setEffect: effect => set(s => change(s, {
    trackTools: { ...s.trackTools, [effect.kind]: effect },
    ...(effect.kind === 'gate' && {gatePreview:true}),
  }, {
    // Keep the current monitor sounding until the new settings are ready.
    monitor: s.monitor?.kind === 'rendered' && s.monitor.effect.kind === effect.kind ? s.monitor :
      effect.kind === 'eq' && effect.phase === 'low' && s.monitor?.kind === 'live' ? s.monitor : null,
  })),
  activeTab: 'edit',
  blend: -100,
  setBlend: blend => set(s => ({
    blend, activeTool: blend === 100 && s.blend !== 100 ? s.activeTool ?? 'time' : s.activeTool,
  })),
  selectionInverted: false,
  invertSelection: () => set(s => !s.selections.length || s.isProcessing ? s :
    change(s, { selectionInverted: !s.selectionInverted }, {monitor: selectionMonitor(s), loopOverride: null})),
  setActiveTab: (tab) => set(s => tab === s.activeTab ? s : { activeTab: tab, findingSimilar:false, monitor: null, processorPanel: null, gatePreview: false }),
  
  editMode: 'manual',
  setEditMode: (mode) => set(s => change(s, { editMode: mode, addingSelection: false })),
  
  hardness: 100,
  setHardness: hardness => set(s => change(s, { hardness })),
  gain: 0,
  setGain: (gain) => set(s => change(s, { gain })),
  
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
  setBrushSize: (size) => set(s => change(s, { brushSize: size })),
  
  addingSelection: false,
  toggleAddSelection: () => set(s => change(s, {addingSelection: !s.addingSelection}, {activeTool: s.activeTool ?? 'time'})),
  selections: [],
  addSelection: sel => set(s => change(s, { selections: [...s.selections, sel] }, {monitor: selectionMonitor(s), loopOverride: null})),
  setRegions: selections => set(s => change(s, { selections }, {monitor: selectionMonitor(s), loopOverride:null})),
  replaceSelections: sel => set(s => change(s, { selections: [sel], selectionInverted: false }, {monitor: selectionMonitor(s), loopOverride: null})),
  clearSelections: () => set(s => !s.selections.length && s.loopOverride
    ? {loopOverride: null, addingSelection: false}
    : change(s, { selections: [], selectionInverted: false, addingSelection: false, previewGainEdges: false },
      {monitor: selectionMonitor(s), loopOverride: null, audition: null})),

  documentId: 0,
  recordings: [],
  activeRecording: -1,
  comparison: [],
  openFiles: (inputs, alternateTrack) => set(state => inputs.length
    ? openRecordings(state, inputs, alternateTrack ? 'track' : 'append') : state),
  compareCopy: audio => set(state => {
    const next = openRecordings(state, [{ audio, tracks: state.audioTracks, video: state.video }], 'append');
    return {
      ...next, volumeDb: state.volumeDb, comparison: [state.activeRecording, next.activeRecording],
      selections: state.selections, selectionInverted: state.selectionInverted, spectrogramView: state.spectrogramView,
      isLooping: state.isLooping, loopOverride: state.loopOverride, playheadProgress: state.playheadProgress,
    };
  }),
  switchRecording: id => set(state => switchRecording(state, id)),
  toggleComparison: id => set(state => toggleComparison(state, id)),
  clearComparison: () => set({ comparison: [] }),
  closeAll: () => set(state => closeRecording(state, true)),
  audioTracks: null,
  video: null,
  videoVisible: false,
  setVideoVisible: (visible) => set(state => ({ videoVisible: visible && !!state.video })),
  audioHistory: [],
  currentHistoryIndex: -1,

  closeAudioDocument: () => set(state => closeRecording(state)),
  loadAudioDocument: (audio, tracks, video) => set(state => openRecordings(state, [{ audio, tracks, video }], 'open')),

  pushAudioHistory: (audioState: AudioHistoryState, options) => set((state) => {
    const old=state.audioHistory[state.currentHistoryIndex];
    if (old?.timeMap && !audioState.timeMap) audioState={...audioState,timeMap:old.timeMap};
    const warp=options?.warp;
    let trackTools=state.trackTools;
    if (warp && audioState.operation?.type==='stretch') {
      const before=state.trackTools.stretch;
      const applied=audioState.operation.effect;
      const after = rebaseStretch(applied?.kind === 'stretch' ? applied : before, warp, audioState.duration);
      audioState={...audioState,operation:{...audioState.operation,anchors:{before,after}}};
      trackTools={...trackTools,stretch:after};
    }
    const region = options?.preserveSelections ? regionState(state) : {
      selections: [], addingSelection: false, selectionInverted: false, previewGainEdges: false,
    };
    if (warp) region.selections = mapRegions(state.selections,warp);
    const extended = audioState.operation?.type === 'mixing' && audioState.duration > old.duration;
    const scale = extended ? old.audioBuffer.length / audioState.audioBuffer.length : 1;
    if (extended) region.selections = scaleRegions(region.selections, scale);
    return {
      ...appendRevision(state, audioState, region),
      trackTools, monitor: null, gatePreview: false,
      audition: options?.preserveSelections ? state.audition : null,
      loopOverride: options?.preserveSelections ? state.loopOverride : null,
      ...(extended && {
        alignment: null, alignmentPreview: null,
        loopOverride: state.loopOverride && scaleRegions(state.loopOverride, scale),
        playheadProgress: Math.min(100, state.playheadProgress * editorDuration(state) / audioState.duration),
        documentId: state.documentId + 1,
      }),
      ...(options?.placedAt !== undefined && {
        playheadProgress: 100 * options.placedAt / audioState.audioBuffer.length,
        documentId: state.documentId + 1,
        ...(old.duration !== audioState.duration && {
          alignment: null, alignmentPreview: null, spectrogramView: { startX: 0, endX: 1 },
        }),
      }),
      ...(warp && {
        alignment:null, alignmentPreview:null,
        loopOverride:state.loopOverride && mapRegions(state.loopOverride,warp),
        playheadProgress:100*mapTime(warp,old.duration*state.playheadProgress/100)/audioState.duration,
        documentId:state.documentId+1,
      })
    };
  }),

  editorHistory: emptyHistory(),
  beginEdit: () => set(beginGesture),
  endEdit: () => set(finishGesture),
  undo: () => set(s => travel(s, -1, timeHistory)),
  redo: () => set(s => travel(s, 1, timeHistory)),

  processingWarning: null,
  setProcessingWarning: (warning) => set({ processingWarning: warning }),

  fingerprint: {
    payload: '',
    privateEmbedKey: '',
    publicDetectorToken: '',
    strength: 80,
    minFrequency: 800,
    maxFrequency: 6500,
    redundancy: 16,
  },
  setFingerprintPayload: (payload) => set((state) => ({
    fingerprint: { ...state.fingerprint, payload: payload.slice(0, 24) },
  })),
  setFingerprintPrivateEmbedKey: (privateEmbedKey) => set((state) => ({
    fingerprint: { ...state.fingerprint, privateEmbedKey: privateEmbedKey.slice(0, 4096) },
  })),
  setFingerprintPublicDetectorToken: (publicDetectorToken) => set((state) => ({
    fingerprint: { ...state.fingerprint, publicDetectorToken: publicDetectorToken.slice(0, 4096) },
  })),
  setFingerprintStrength: strength => set(s => change(s, {
    fingerprint: { strength: Math.max(60, Math.min(100, strength)) },
  })),
  setFingerprintFrequencyBand: band => set(s => change(s, {
    fingerprint: {
      minFrequency: Math.max(80, Math.min(18000, band.minFrequency)),
      maxFrequency: Math.max(120, Math.min(20000, band.maxFrequency)),
    },
  })),
  setFingerprintRedundancy: redundancy => set(s => change(s, {
    fingerprint: { redundancy: Math.max(8, Math.min(32, Math.round(redundancy))) },
  })),
  detectionResult: null,
  setDetectionResult: (detectionResult) => set({ detectionResult }),
  
  loopOverride: null,
  audition: null,
  toggleAudition: mode => set(state => {
    if (state.isProcessing || !state.selections.length || state.currentHistoryIndex < 0) return state;
    if (state.audition === mode) return { audition: null };
    return { audition: mode, loopOverride: null };
  }),
  previewGainEdges: false,
  setPreviewGainEdges: value => set(s => change(s, { previewGainEdges: !!s.selections.length && value })),
  isLooping: false,
  toggleLoop: () => set(state => state.currentHistoryIndex < 0 || state.isProcessing
    ? state : { isLooping: !state.isLooping, loopOverride: null }),
  isPlaying: false,
  setIsPlaying: (playing: boolean) => set({ isPlaying: playing }),
  togglePlayback: () => set((state) => {
    const hasAudio = state.currentHistoryIndex >= 0 && !!state.audioHistory[state.currentHistoryIndex]?.audioBuffer;
    if (!hasAudio || state.isProcessing) return { isPlaying: false };
    return { isPlaying: !state.isPlaying };
  }),
  
  playheadProgress: 0,
  setPlayheadProgress: (progress) => set({ playheadProgress: progress }),
  
  speed: 1,
  keepPitch: true,
  setSpeed: speed => set({ speed }),
  setKeepPitch: keepPitch => set({ keepPitch }),
  volumeDb: 0,
  setVolumeDb: db => set(state => adjustGain(state, db)),
  resetVolumeDb: () => set(resetGain),
  loudnessMatch: null,
  setLoudnessMatch: loudnessMatch => set({ loudnessMatch }),
  alignment: null, alignmentPreview: null,
  matchDialogOpen: false,
  setMatchDialogOpen: matchDialogOpen => set({ matchDialogOpen, alignmentPreview: null }),
  
  isProcessing: false,
  setIsProcessing: (proc) => set(proc ? { isProcessing: proc, isPlaying: false } : { isProcessing: proc }),
}));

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
