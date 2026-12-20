import { appendRevision, regionState } from '../editorHistory';
import { useAppStore, type AppState, type AudioHistoryState } from '../../store';
import { processAudioToSpectrogram } from '../audioEngine';
import { PcmAudio } from '../dsp/pcm';
import { amplitude } from '../playbackGain';
import { matchedDb, type LoudnessMatch } from '../loudnessMatch';
import { alignedAudio } from './alignedPlayback';
import { renderMap, type MatchLane, type MatchTimeline } from './matchTimeline';
import { joinWarps, mapRegions, mapTime, rebaseStretch } from './warp';

export type RenderMatch = { time: MatchTimeline } | { level: LoudnessMatch };
type Progress = (n: number) => void;
type Document = NonNullable<AppState['recordings'][number]['parked']>;

// Read channel pairs together so the overlap renderer can reuse the same
// cached blocks as audition. Yield between chunks, never allocate a second
// full-length copy of the warped PCM before padding it.
export async function materialize(
  audio: PcmAudio,
  db: number,
  lane: MatchLane | undefined,
  duration: number,
  signal: AbortSignal,
  update: Progress,
) {
  const source = alignedAudio(audio, lane?.offset);
  const start = lane ? Math.round(lane.start * audio.sampleRate) : 0;
  const length = Math.max(start + source.length, Math.round(duration * audio.sampleRate));
  if (!start && !db && length === audio.length && source === audio) return audio;
  if (length * source.numberOfChannels > 160_000_000)
    throw Error('The aligned recording is too large. Choose a closer match or shorter takes.');
  const channels = audio.planes.map(() => new Float32Array(length));
  const gain = amplitude(db);
  let last = performance.now();
  for (let i = 0; i < source.length; i += 8192) {
    signal.throwIfAborted();
    const n = Math.min(source.length - i, 8192);
    channels.forEach((out, c) => {
      source.copyTo(out, start + i, c, i, n);
      if (gain !== 1) for (let j = start + i; j < start + i + n; j++) out[j] *= gain;
    });
    if (performance.now() - last > 9) {
      update((i + n) / source.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
      last = performance.now();
    }
  }
  return PcmAudio.fromChannels(channels, audio.sampleRate);
}

function edited(doc: Document, item: AudioHistoryState, lane?: MatchLane): Document {
  const warp = lane && renderMap(lane);
  const before = doc.trackTools.stretch;
  const after = warp && rebaseStretch(before, warp, item.duration, true);
  const region = regionState(doc);
  if (warp) region.selections = mapRegions(doc.selections, warp, item.duration);
  const history = appendRevision(doc, {
    ...item,
    timeMap: warp ? joinWarps(item.timeMap, warp) : item.timeMap,
    operation: { ...item.operation, ...(warp ? { anchors: { before, after } } : { previousVolume: doc.volumeDb }) },
  }, region);
  return {
    ...doc,
    ...history,
    detectionResult: null,
    ...(warp
      ? {
          trackTools: { ...doc.trackTools, stretch: after },
          spectrogramView: { startX: 0, endX: 1 },
        }
      : { volumeDb: 0 }),
  };
}

// Prepare the entire batch before changing any document. The active history
// and the parked A/B histories must be published in one store transaction.
export async function renderMatch(plan: RenderMatch, signal: AbortSignal, progress: Progress) {
  const state = useAppStore.getState();
  if (state.isProcessing) throw Error('Wait for the current edit to finish.');
  const time = 'time' in plan ? plan.time : null;
  const level = 'level' in plan ? plan.level : null;
  const files = state.recordings.filter((f) => (time ? time.lanes.some((l) => l.id === f.id) : level.gains.has(f.id)));
  if (files.length < 2 || level?.muted) throw Error('Choose two audible recordings to match.');
  state.setIsProcessing(true);
  try {
    const edits = new Map<number, Document>();
    let cursor = state.playheadProgress;
    for (const [index, f] of files.entries()) {
      signal.throwIfAborted();
      const doc = f.parked ?? state;
      const source = doc.audioHistory[doc.currentHistoryIndex];
      const lane = time?.lanes.find((l) => l.id === f.id);
      if ((lane?.audio ?? level?.gains.get(f.id)?.audio) !== source.audioBuffer)
        throw Error('A take has changed. Match again.');
      const db = level ? matchedDb(level, f.id, source.audioBuffer, doc.volumeDb) : 0;
      const update = (x: number) => progress((index + x) / files.length);
      const audio = await materialize(source.audioBuffer, db, lane, time?.duration ?? source.duration, signal, (n) =>
        update(n * 0.55),
      );
      const analysis =
        audio === source.audioBuffer
          ? source
          : await processAudioToSpectrogram(audio, { signal, update: (n) => update(0.55 + 0.45 * n) });
      edits.set(
        f.id,
        edited(
          doc,
          {
            ...source,
            ...analysis,
            operation: {
              type: time ? 'match-time' : 'match-level',
              id: crypto.randomUUID(),
              createdAt: Date.now(),
              gainDb: level ? db : undefined,
            },
          },
          lane,
        ),
      );
      if (lane && f.id === state.activeRecording)
        cursor = (100 * mapTime(renderMap(lane), (cursor * source.duration) / 100)) / audio.duration;
      update(1);
    }
    signal.throwIfAborted();
    const now = useAppStore.getState();
    if (
      now.recordings !== state.recordings ||
      now.audioHistory !== state.audioHistory ||
      now.currentHistoryIndex !== state.currentHistoryIndex
    )
      throw Error('The open recordings changed. Match again.');
    const active = edits.get(state.activeRecording);
    useAppStore.setState({
      ...(active && {
        editorHistory: active.editorHistory,
        audioHistory: active.audioHistory,
        currentHistoryIndex: active.currentHistoryIndex,
        trackTools: active.trackTools,
        selections: active.selections,
        volumeDb: active.volumeDb,
        spectrogramView: active.spectrogramView,
        detectionResult: null,
      }),
      recordings: state.recordings.map((f) => (f.parked && edits.has(f.id) ? { ...f, parked: edits.get(f.id) } : f)),
      ...(time ? { alignment: null, loopOverride: null } : { loudnessMatch: null }),
      alignmentPreview: null,
      documentId: state.documentId + 1,
      playheadProgress: Math.min(100, cursor),
      processorPanel: null,
      monitor: null,
      gatePreview: false,
      audition: null,
      processingWarning: null,
    });
  } finally {
    state.setIsProcessing(false);
  }
}
