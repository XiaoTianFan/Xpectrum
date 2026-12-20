import type { AppState, AudioHistoryState, FingerprintConfig } from '../store';

// Only immutable editor values belong here. In particular, do not retain PCM,
// previews, authentication keys, transport state or a snapshot of the store.
type Region = Pick<AppState, 'selections' | 'addingSelection' | 'selectionInverted' | 'previewGainEdges'>;
type Controls = Pick<AppState, 'gain' | 'hardness' | 'brushSize' | 'editMode' | 'trackTools' | 'gatePreview' | 'similarity'>;
type FingerprintLevels = Pick<FingerprintConfig, 'strength' | 'minFrequency' | 'maxFrequency' | 'redundancy'>;
type Patch = Partial<Region & Controls & { fingerprint: Partial<FingerprintLevels> }>;
type Step = { before: Patch; after: Patch; audio?: boolean };
export type EditorHistory = { past: Step[]; future: Step[]; gesture?: Step };
type Document = Pick<AppState, 'editorHistory' | 'audioHistory' | 'currentHistoryIndex'>;
export const emptyHistory = (): EditorHistory => ({ past: [], future: [] });

export function fingerprintLevels({ strength, minFrequency, maxFrequency, redundancy }: FingerprintLevels) {
  return { strength, minFrequency, maxFrequency, redundancy };
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || ArrayBuffer.isView(a) || ArrayBuffer.isView(b))
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && same(Reflect.get(a, k), Reflect.get(b, k)))
  );
}

// The audio cursor advances only for rendered edits. A new branch, even a
// selection change, discards both kinds of redo in a single transaction.
function commit(s: Document, step: Step, revision?: AudioHistoryState): Document {
  let audioHistory =
    s.currentHistoryIndex === s.audioHistory.length - 1
      ? s.audioHistory
      : s.audioHistory.slice(0, s.currentHistoryIndex + 1);
  if (revision) audioHistory = [...audioHistory, revision];
  const past = [...s.editorHistory.past, step];
  let drop = 0;
  let revisions = 0;
  while (past.length - drop > 256 || audioHistory.length - revisions > 50) {
    if (past[drop++].audio) revisions++;
  }
  if (revisions) audioHistory = audioHistory.slice(revisions);
  return {
    editorHistory: { past: drop ? past.slice(drop) : past, future: [] },
    audioHistory,
    currentHistoryIndex: audioHistory.length - 1,
  };
}

export function finishGesture<T extends Document>(s: T): T {
  const { past, future, gesture } = s.editorHistory;
  if (!gesture) return s;
  if (same(gesture.before, gesture.after)) return { ...s, editorHistory: { past, future } };
  return { ...s, ...commit(s, gesture) };
}

export function beginGesture(s: AppState): AppState {
  if (s.currentHistoryIndex < 0 || s.isProcessing) return s;
  const state = finishGesture(s);
  return { ...state, editorHistory: { ...state.editorHistory, gesture: { before: {}, after: {} } } };
}

export function canUndo(s: AppState) {
  const { past, gesture } = s.editorHistory;
  return !s.isProcessing && (past.length > 0 || (!!gesture && !same(gesture.before, gesture.after)));
}

export function canRedo(s: AppState) {
  const { future, gesture } = s.editorHistory;
  return !s.isProcessing && future.length > 0 && (!gesture || same(gesture.before, gesture.after));
}

function restore(s: AppState, patch: Patch): Partial<AppState> {
  const { fingerprint, ...values } = patch;
  return fingerprint ? { ...values, fingerprint: { ...s.fingerprint, ...fingerprint } } : values;
}

export function change(s: AppState, patch: Patch, extra: Partial<AppState> = {}): Partial<AppState> {
  const before: Patch = {};
  const after: Patch = {};
  for (const key of Object.keys(patch) as (keyof Patch)[]) {
    const original = key === 'fingerprint' ? fingerprintLevels(s.fingerprint) : s[key];
    const next = key === 'fingerprint' ? { ...fingerprintLevels(s.fingerprint), ...patch.fingerprint } : patch[key];
    if (!same(original, next)) {
      Object.assign(before, { [key]: original });
      Object.assign(after, { [key]: next });
    }
  }
  if (!Object.keys(after).length) return s;
  const values = { ...restore(s, after), ...extra };
  if (s.currentHistoryIndex < 0) return values;
  const { gesture } = s.editorHistory;
  if (!gesture) return { ...values, ...commit(s, { before, after }) };
  return {
    ...values,
    editorHistory: {
      ...s.editorHistory,
      gesture: {
        before: { ...before, ...gesture.before },
        after: { ...gesture.after, ...after },
      },
    },
  };
}

export function regionState({ selections, addingSelection, selectionInverted, previewGainEdges }: Region): Region {
  return { selections, addingSelection, selectionInverted, previewGainEdges };
}

export function appendRevision(doc: Document & Region, revision: AudioHistoryState, after: Region) {
  const s = finishGesture(doc);
  return { ...commit(s, { audio: true, before: regionState(s), after }, revision), ...after };
}

export function travel(
  s: AppState,
  direction: 1 | -1,
  moveAudio: (state: AppState, step: number) => Partial<AppState>,
): Partial<AppState> {
  if (s.isProcessing) return s;
  const state = finishGesture(s);
  const { past, future } = state.editorHistory;
  const undo = direction === -1;
  const step = (undo ? past : future).at(-1);
  if (!step) return state;
  const patch = undo ? step.before : step.after;
  const selectionChanged =
    (patch.selections && patch.selections !== state.selections) ||
    (patch.selectionInverted !== undefined && patch.selectionInverted !== state.selectionInverted);
  const tool = state.processorPanel ?? 'eq';
  const changedTool = patch.trackTools && patch.trackTools[tool] !== state.trackTools[tool];
  const needsPreview = selectionChanged && (state.processorPanel === 'repair' || state.processorPanel === 'fade');
  return {
    audioHistory: state.audioHistory,
    currentHistoryIndex: state.currentHistoryIndex + (step.audio ? direction : 0),
    editorHistory: undo
      ? { past: past.slice(0, -1), future: [...future, step] }
      : { past: [...past, step], future: future.slice(0, -1) },
    ...(step.audio && { ...moveAudio(state, direction), processingWarning: null, detectionResult: null }),
    ...((step.audio || changedTool || needsPreview) && { monitor: null }),
    ...(selectionChanged && { loopOverride: null }),
    ...(patch.selections?.length === 0 && { audition: null }),
    ...restore(state, patch),
  };
}
