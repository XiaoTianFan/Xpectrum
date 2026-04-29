import { create } from 'zustand';

export type ToolType = 'rectangle' | 'time' | 'frequency' | 'lasso' | 'brush' | null;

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
}

export interface AudioHistoryState {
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
  
  brushSize: number;
  setBrushSize: (size: number) => void;
  
  selections: SelectionArea[];
  addSelection: (selection: SelectionArea) => void;
  replaceSelections: (selection: SelectionArea) => void;
  clearSelections: () => void;
  
  // Unified history for Audio states
  audioHistory: AudioHistoryState[];
  currentHistoryIndex: number;
  pushAudioHistory: (state: AudioHistoryState) => void;
  undo: () => void;
  redo: () => void;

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
  
  brushSize: 10,
  setBrushSize: (size) => set({ brushSize: size }),
  
  selections: [],
  addSelection: (sel) => set((state) => ({ selections: [...state.selections, sel] })),
  replaceSelections: (sel) => set({ selections: [sel] }),
  clearSelections: () => set({ selections: [] }),
  
  audioHistory: [],
  currentHistoryIndex: -1,
  
  pushAudioHistory: (audioState: AudioHistoryState) => set((state) => {
    const newHistory = state.audioHistory.slice(0, state.currentHistoryIndex + 1);
    newHistory.push(audioState);
    if (newHistory.length > 10) newHistory.shift(); // Keep max 10 steps to prevent massive memory usage
    
    return {
      audioHistory: newHistory,
      currentHistoryIndex: newHistory.length - 1,
      selections: [] // clear selections on new operation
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
  
  isPlaying: false,
  setIsPlaying: (playing: boolean) => set({ isPlaying: playing }),
  togglePlayback: () => set((state) => ({ isPlaying: !state.isPlaying })),
  
  playheadProgress: 0,
  setPlayheadProgress: (progress) => set({ playheadProgress: progress }),
  
  volume: 80,
  setVolume: (volume) => set({ volume }),
  
  isProcessing: false,
  setIsProcessing: (proc) => set({ isProcessing: proc }),
}));
