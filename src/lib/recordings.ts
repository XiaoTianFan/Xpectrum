import { editorDuration } from './processors/mixing';
import { defaultSimilarity } from './similarity';
import { emptyHistory, finishGesture, fingerprintLevels } from './editorHistory';
import { correspondingTime } from './processors/alignment';
import { toolsFor } from './processors/model';
import type { AppState, AudioHistoryState, SelectionArea } from '../store';
import type { AudioTracks, VideoSource } from './importAudio';
import { timelineMode } from './dsp/audition';
import { auditionSpans } from './dsp/playbackLoop';

type ConsoleOrigin = {
  consolePrint?: import('./console/model').Print;
  placement?: { lane?:string; time:number; replace?:boolean; crossfade?:number; dropped?:boolean };
};

export interface ImportedRecording extends ConsoleOrigin {
  audio: AudioHistoryState;
  tracks?: AudioTracks;
  video?: VideoSource;
}

type Document = Pick<AppState, 'similarity' | 'gain' | 'hardness' | 'brushSize' | 'editMode' | 'editorHistory' | 'previewGainEdges' | 'audioHistory' | 'currentHistoryIndex' | 'audioTracks' | 'video' |
  'trackTools' | 'volumeDb' | 'videoVisible' | 'addingSelection' | 'selectionInverted' | 'selections' | 'spectrogramView' | 'detectionResult'> & { fingerprint: ReturnType<typeof fingerprintLevels> };

export interface Recording extends ConsoleOrigin {
  id: number;
  label: string;
  color: string;
  name: string;
  // The active document lives in the editor. Park only inactive histories,
  // by reference, so switching never copies PCM or spectrogram tiles.
  parked?: Document;
  soundtrackGains?: Record<number, number>;
}

const colors = ['#1545c0', '#cc3040', '#ad7200', '#008365', '#8d43bc', '#137a9b', '#c05410', '#b02c88'];
function label(index: number) {
  let result = '';
  do {
    result = String.fromCharCode(65 + index % 26) + result;
    index = Math.floor(index / 26) - 1;
  } while (index >= 0);
  return result;
}

function park(s: Document): Document {
  const { audioHistory, currentHistoryIndex, audioTracks, video, videoVisible, trackTools, volumeDb, addingSelection,
    selections, selectionInverted, spectrogramView, detectionResult, similarity, gain, hardness, brushSize, editMode,
    editorHistory, previewGainEdges, fingerprint } = finishGesture(s);
  return { audioHistory, currentHistoryIndex, audioTracks, video, videoVisible, trackTools, volumeDb, addingSelection,
    selections, selectionInverted, spectrogramView, detectionResult, similarity, gain, hardness, brushSize, editMode,
    editorHistory, previewGainEdges, fingerprint: fingerprintLevels(fingerprint) };
}

function documentFor(state: AppState, input?: ImportedRecording): Document {
  return {
    similarity:defaultSimilarity, gain: 0, hardness: 100, brushSize: 10, editMode: 'manual', previewGainEdges: false, editorHistory: emptyHistory(),
    fingerprint: fingerprintLevels(state.fingerprint),
    audioHistory: input ? [input.audio] : [], currentHistoryIndex: input ? 0 : -1,
    audioTracks: input?.tracks ?? null, video: input?.video ?? null, videoVisible: !!input?.video,
    trackTools: toolsFor(input?.audio.sampleRate ?? 48000), volumeDb: 0, addingSelection: false, selectionInverted: false, selections: [], spectrogramView: { startX: 0, endX: 1 }, detectionResult: null,
  };
}

export function openRecordings(state: AppState, inputs: ImportedRecording[], mode: 'open' | 'append' | 'track') {
  const fresh = {
    alignmentPreview:null,
    ...(mode!=='append' || !inputs.length ? {alignment:null} : {}),
    ...(!inputs.length || mode === 'open' ? { loudnessMatch: null, matchDialogOpen: false } : {}),
    monitor: null, gatePreview: false, findingSimilar:false, processorPanel: null,
    documentId: state.documentId + 1, playheadProgress: 0, isLooping: false,
    isPlaying: false, loopOverride: null, processingWarning: null, audition: null,
  };
  if (!inputs.length) return {
    ...fresh, ...documentFor(state), fingerprint: state.fingerprint, recordings: [], activeRecording: -1, comparison: [],
  };
  const doc = documentFor(state, inputs[0]);
  if (doc.video?.file === state.video?.file) doc.videoVisible = !!doc.video && state.videoVisible;
  if (mode === 'track' && state.activeRecording >= 0) {
    const recordings = state.recordings.map(r => {
      if (r.id !== state.activeRecording) return r;
      const soundtrackGains = { ...r.soundtrackGains, [state.audioTracks?.selected ?? 0]: state.volumeDb };
      doc.volumeDb = soundtrackGains[doc.audioTracks?.selected ?? 0] ?? 0;
      return { ...r, name: inputs[0].audio.sourceFileName, soundtrackGains, consolePrint: inputs[0].consolePrint };
    });
    return { ...fresh, ...doc, fingerprint: state.fingerprint, recordings, activeRecording: state.activeRecording, comparison: state.comparison };
  }
  const recordings = mode === 'append' ? state.recordings.map(r =>
    r.id === state.activeRecording ? { ...r, parked: park(state) } : r) : [];
  const activeRecording = (recordings.at(-1)?.id ?? -1) + 1;
  inputs.forEach((input, i) => {
    const id = activeRecording + i;
    recordings.push({
      consolePrint: input.consolePrint, placement: input.placement,
      id, label: label(id), name: input.audio.sourceFileName,
      color: colors[id] ?? 'hsl(' + (id * 137.508 % 360) + ', 66%, 36%)',
      parked: i ? documentFor(state, input) : undefined,
    });
  });
  if (mode === 'append' && state.processorPanel === 'ambience') {
    const pair = state.trackTools.ambience;
    doc.trackTools = {...doc.trackTools, ambience: pair.target === -1 ? {...pair, target: activeRecording} : pair};
    return { ...fresh, ...doc, fingerprint: state.fingerprint, recordings, activeRecording, comparison: [], processorPanel: state.processorPanel };
  }
  return { ...fresh, ...doc, fingerprint: state.fingerprint, recordings, activeRecording, comparison: [] };
}

// Share loop boundaries in seconds while A/B switching, independent of each
// file's edit selection and zoom level. Never copy a spectral mask to a mix.
function mappedLoop(state: AppState, from: AudioHistoryState, to: AudioHistoryState, convert: (seconds: number) => number): SelectionArea[] {
  if (state.loopOverride) {
    return state.loopOverride.map(range => ({
      ...range, startX: convert(range.startX * from.duration) / to.duration, endX: convert(range.endX * from.duration) / to.duration,
    }));
  }
  if (!state.selections.length) return [];
  // Keep endpoints beyond the next file's length. The playback loop clips
  // them for this pass, and a switch back restores the full selection.
  const intervals = auditionSpans(state.selections, from.audioBuffer.length, timelineMode(state), true, !!state.audition && state.previewGainEdges);
  return intervals.map(({ start, end }, i) => ({
    id: 'loop-' + i, type: 'time', startY: 0, endY: 1,
    startX: convert(start / from.sampleRate) / to.duration,
    endX: convert(end / from.sampleRate) / to.duration,
  }));
}

export function switchRecording(state: AppState, id: number, closing = false): Partial<AppState> {
  const target = state.recordings.find(r => r.id === id);
  if (state.isProcessing || !target?.parked) return {};
  const from = state.audioHistory[state.currentHistoryIndex];
  const doc = target.parked;
  const to = doc.audioHistory[doc.currentHistoryIndex];
  const convert = (t: number) => correspondingTime(state.alignmentPreview ?? state.alignment, state.activeRecording, id, t);
  const seconds = Math.max(0, convert(editorDuration(state) * state.playheadProgress / 100));
  const recordings = state.recordings.filter(r => !closing || r.id !== state.activeRecording).map(r => {
    if (r.id === state.activeRecording) return { ...r, parked: park(state) };
    if (r.id === id) return { ...r, parked: undefined };
    return r;
  });
  const comparison = state.comparison.filter(value => !closing || value !== state.activeRecording);
  if (comparison.length && !comparison.includes(id)) comparison.push(id);
  const loopOverride = state.isLooping ? mappedLoop(state, from, to, convert) : null;
  const isLooping = loopOverride !== null && (!loopOverride.length || loopOverride.some(r => r.startX < 1 && r.endX>0));
  const pastEnd = seconds >= to.duration && !isLooping;
  // The Ambience Match page owns a cross-document A/B pair. Carry just
  // those controls. Selections, audio, and every other tool stay local.
  const keepPair = !closing && state.processorPanel === 'ambience';
  return {
    ...(closing && (recordings.length < 2 || state.loudnessMatch?.reference === state.activeRecording)
      ? { loudnessMatch: null, matchDialogOpen: false } : {}),
    ...(closing && state.alignment ? {alignment: recordings.length<2 || state.alignment.reference===state.activeRecording
      ? null : {...state.alignment, offsets:Object.fromEntries(Object.entries(state.alignment.offsets)
        .filter(([key])=>Number(key)!==state.activeRecording))}} : {}),
    ...doc, fingerprint: {...state.fingerprint, ...doc.fingerprint}, recordings, activeRecording: id, comparison: comparison.length > 1 ? comparison : [],
    monitor: null, gatePreview: false, findingSimilar:false, processorPanel: keepPair ? 'ambience' : null,
    ...(keepPair && { trackTools: { ...doc.trackTools, ambience: state.trackTools.ambience } }),
    documentId: state.documentId + 1, playheadProgress: Math.min(100, seconds / to.duration * 100),
    isPlaying: state.isPlaying && !pastEnd, isLooping, loopOverride: isLooping ? loopOverride : null,
    audition: null,
    processingWarning: state.isLooping && !isLooping ? 'The loop starts beyond this recording. Loop is off.' : null,
  };
}

export function closeRecording(state: AppState, all = false) {
  if (state.isProcessing) return {};
  if (all || state.recordings.length < 2) return openRecordings(state, [], 'open');
  const index = state.recordings.findIndex(r => r.id === state.activeRecording);
  return switchRecording(state, (state.recordings[index + 1] ?? state.recordings[index - 1]).id, true);
}

export function toggleComparison(state: AppState, id: number) {
  const active = state.activeRecording;
  if (id === active || !state.recordings.some(r => r.id === id)) return {};
  const selected = state.comparison.length ? state.comparison : [active];
  const next = selected.includes(id) ? selected.filter(i => i !== id) : [...selected, id];
  return { comparison: next.length > 1 ? next : [] };
}
