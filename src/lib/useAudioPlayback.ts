import { connectHardware, createOutput, currentDevice, resumeOutput } from './console/devices';
import { registerPlaybackModule } from './playbackModule';
import { editorDuration, extendedMix, mixTimeScale } from './processors/mixing';
import { activeAlignment, alignedAudio, playbackMap as previewWarp } from './processors/alignedPlayback';
import { correspondingTime, offsetBetween } from './processors/alignment';
import { shouldReturn } from './pauseMode';
import { mapRegions, mapTime, scaleRegions } from './processors/warp';
import { getViewSpan, panTimeView } from './spectrogramView';
import { playbackDb } from './loudnessMatch';
import { amplitude } from './playbackGain';
import { playbackRegions, timelineMode } from './dsp/audition';
import { claimAudioSession, releaseAudioSession, restoreAudioSession } from './audioSession';
import { PcmAudio, playbackUpdate, playbackPages } from './dsp/pcm';
import { RateWindow, sourceSample, type Speed } from './dsp/playbackRate';
import { needsPlaybackWindow, PlaybackWindow } from './dsp/playbackWindow';
import { PlaybackLoop, adjacentBoundary, selectionSpan, sharesTimeline, type PlaybackSource } from './dsp/playbackLoop';
import { useEffect, useMemo, useRef } from 'react';
import { useAppStore, type AppState, type SelectionArea } from '../store';
import { coefficients } from './processors/eq';

let audioCtx: AudioContext | null = null;
let workletNode: AudioWorkletNode | null = null;
let loadedBuffer: PcmAudio | null = null;
let playbackModule: Promise<void> | null = null;
let resuming: Promise<void> | null = null;
let pauseOffsetSeconds = 0;
let latestWorkletPositionSeconds = 0;
let endedPlayback = false;
let session = 0;
// Remember the Play gesture in source seconds. Worklet replacements (speed,
// A/B, looping or a changed preview) must not create a different cue.
let playOrigin: { recording: number; seconds: number } | undefined;
let returnedSession = -1;
let playbackWindow: PlaybackWindow | RateWindow | null = null;
let resident: PcmAudio | null = null;
let clock: {
  session: number; recording: number; source: PlaybackSource;
  warp?: ReturnType<typeof previewWarp>;
  position: number; start: number; speed: Speed; keepPitch: boolean;
} | null = null;

let currentLoop: PlaybackLoop | null = null;

type PlayedRange = (buffer: PcmAudio, start: number, end: number, source: PlaybackSource, peaks: Float32Array) => void;
const rangeListeners = new Set<PlayedRange>();
export function observePlayback(listener: PlayedRange) {
  rangeListeners.add(listener);
  return () => { rangeListeners.delete(listener); };
}

// Tap the actual output after preview processing, rate changes and gain.
// Use the existing position reports for timing, including after a new
// worklet replaces the previous one on a sample-rate change.
export function observePlaybackOutput(draw: (node: AudioWorkletNode, session: number, end:number) => void) {
  return observePlayback((_,start,end,source) => {
    if (workletNode && useAppStore.getState().isPlaying) draw(workletNode, session,source instanceof PlaybackLoop ? source.sampleAt(end) : end);
  });
}

// Mobile browsers may only unlock audio during the original click or key event.
export function toggleAudioPlayback() {
  const state = useAppStore.getState();
  const buffer = getCurrentBuffer();
  if (!state.isPlaying && !state.isProcessing && buffer) {
    if (!unlockOutput(buffer)) return;
    const restart = endedPlayback || pauseOffsetSeconds >= buffer.duration;
    const at = playbackPosition(restart ? 0 : pauseOffsetSeconds, buffer);
    playOrigin = { recording: state.activeRecording, seconds: mapTime(previewWarp(state), at, true) };
  }
  state.togglePlayback();
  if (state.isPlaying && buffer) returnToCue(state, buffer);
}

function returnToCue(state: AppState, buffer: PcmAudio) {
  if (!playOrigin || !shouldReturn()) return false;
  const { recording, seconds } = playOrigin;
  const at = recording === state.activeRecording ? seconds :
    correspondingTime(state.alignmentPreview ?? state.alignment, recording, state.activeRecording, seconds);
  const position = clampSeconds(mapTime(previewWarp(state), at), buffer.duration);
  returnedSession = session;
  endedPlayback = false;
  latestWorkletPositionSeconds = pauseOffsetSeconds = position;
  const progress = secondsToProgress(position, buffer.duration);
  state.setPlayheadProgress(progress);
  const preview = state.monitor?.kind === 'rendered' && state.monitor.listen && state.monitor.map;
  revealPosition(preview ? position / buffer.duration : progress / 100);
  return true;
}

// A/B switching can change the sample rate and require a new context. Keep
// its resume call inside the gesture on phones, just like pressing Play.
export function selectRecording(id: number) {
  const state = useAppStore.getState();
  if (state.isProcessing || id === state.activeRecording) return;
  state.switchRecording(id);
  const buffer = getCurrentBuffer();
  if (buffer && useAppStore.getState().isPlaying && audioCtx?.sampleRate !== buffer.sampleRate) {
    unlockOutput(buffer);
  }
}

function unlockOutput(buffer: PcmAudio) {
  try {
    const context = getPlaybackContext(buffer);
    // Queue resume even if a fast pause has not finished suspending yet.
    const ready = resuming = resumeOutput(context);
    // Start registering the already-local processor while the OS opens
    // the device and React updates the transport. The graph below awaits
    // the same promise and reports an error if playback is still requested.
    if (context.audioWorklet && !playbackModule) {
      playbackModule = registerPlaybackModule(context.audioWorklet);
      // A pause or a switch to another rate may dispose this context
      // before a graph is requested. Observe that rejection as well.
      void playbackModule.catch(() => {});
    }
    void ready.catch(error => {
      if (ready === resuming && useAppStore.getState().isPlaying) reportPlaybackError(error);
    }).finally(() => {
      if (ready === resuming) resuming = null;
    });
  } catch (error) {
    reportPlaybackError(error);
    return false;
  }
  return true;
}

function reportPlaybackError(error: unknown) {
  console.error('Failed to start audio playback', error);
  closePlayback();
  useAppStore.getState().setProcessingWarning('Playback failed. Check that this page uses HTTPS and allows audio, then try again.');
}

export function useAudioPlayback() {
  const isPlaying = useAppStore(state => state.isPlaying);
  const volumeDb = useAppStore(playbackDb);
  const speed = useAppStore(state => state.speed);
  const stretch = useAppStore(state => state.speed !== 1 && state.keepPitch);
  const repeat = useAppStore(state => state.isLooping);
  const audition = useAppStore(timelineMode);
  const gainEdges = useAppStore(state => state.audition && state.previewGainEdges ? state.hardness : undefined);
  const loopSelections = useAppStore(state => state.isLooping || state.audition ? playbackRegions(state) : null);
  const documentId = useAppStore(state => state.documentId);
  const continued = useRef(false);
  const { setIsPlaying, setPlayheadProgress } = useAppStore.getState();

  const currentBuffer = useAppStore(monitorBuffer);
  const liveEQ = useAppStore(s => s.monitor?.kind === 'live' ? s.trackTools.eq : null);
  const warp = useAppStore(previewWarp);
  const mixScale = useAppStore(mixTimeScale);
  const previousWarp = useRef(warp);
  const loop = useMemo(() => currentBuffer?.length && loopSelections
    ? new PlaybackLoop(currentBuffer, warp ? mapRegions(loopSelections,warp) : scaleRegions(loopSelections, mixScale), audition, repeat, gainEdges) : null,
    [currentBuffer, loopSelections, audition, repeat, gainEdges, warp, mixScale]);

  useEffect(() => {
    // Navigation may preserve this page in the back/forward cache. Relinquish
    // the device and resume from the last position on the next explicit Play.
    window.addEventListener('pagehide', closePlayback);
    return () => {
      window.removeEventListener('pagehide', closePlayback);
      closePlayback();
    };
  }, []);

  useEffect(() => {
    const state = useAppStore.getState();
    const duration = editorDuration(state);
    pauseOffsetSeconds = mapTime(warp, duration * state.playheadProgress / 100);
    latestWorkletPositionSeconds = pauseOffsetSeconds;
    endedPlayback = false;
    continued.current = !!currentBuffer && state.isPlaying && continueRecording(currentBuffer, loop);
    if (continued.current) return;
    session++;
    playbackWindow = null;
    if (loadedBuffer) workletNode?.port.postMessage({ type: 'unload' });
    loadedBuffer = resident = null;
    clock = null;
  }, [documentId]);

  useEffect(() => {
    currentLoop = loop;
    if (!currentBuffer) {
      closePlayback();
      pauseOffsetSeconds = 0;
      latestWorkletPositionSeconds = 0;
      setPlayheadProgress(0);
      return;
    }

    if (previousWarp.current !== warp) {
      const state=useAppStore.getState();
      const source=state.audioHistory[state.currentHistoryIndex];
      pauseOffsetSeconds=mapTime(warp,source.duration*state.playheadProgress/100);
      previousWarp.current=warp;
    }
    // A paused search can inspect an exact boundary even when Invert
    // excludes that sample. Starting playback still uses playable ranges.
    const state = useAppStore.getState();
    if (state.isPlaying || !state.findingSimilar || !state.candidatePreview?.focused)
      pauseOffsetSeconds = playbackPosition(pauseOffsetSeconds, currentBuffer);
    latestWorkletPositionSeconds = pauseOffsetSeconds;
    setPlayheadProgress(secondsToProgress(pauseOffsetSeconds, currentBuffer.duration));

    if (!useAppStore.getState().isPlaying) {
      workletNode?.port.postMessage({ type: 'seek', session: ++session,
        offsetSamples: secondsToSamples(pauseOffsetSeconds, currentBuffer.sampleRate) });
    }
  }, [documentId, currentBuffer, loop, setPlayheadProgress]);

  useEffect(() => {
    if (clock?.session === session && clock.recording === useAppStore.getState().activeRecording) {
      workletNode?.port.postMessage({ type: 'eq', session, eq: liveFilters() });
    }
  }, [liveEQ]);

  useEffect(() => {
    // Playback starts and A/B handoffs already carry their own gain.
    if (clock?.session === session && clock.recording === useAppStore.getState().activeRecording) {
      workletNode?.port.postMessage({ type: 'gain', session, gain: amplitude(volumeDb) });
    }
  }, [volumeDb]);

  useEffect(() => {
    if (!currentBuffer) return;

    if (continued.current) {
      continued.current = false;
      return;
    }
    if (isPlaying) {
      const restart = endedPlayback || pauseOffsetSeconds >= currentBuffer.duration;
      pauseOffsetSeconds = playbackPosition(restart ? 0 : pauseOffsetSeconds, currentBuffer);
      latestWorkletPositionSeconds = pauseOffsetSeconds;
      setPlayheadProgress(secondsToProgress(pauseOffsetSeconds, currentBuffer.duration));

      void startWorkletPlayback(currentBuffer, pauseOffsetSeconds, true);
      return;
    }

    workletNode?.port.postMessage({ type: 'pause' });
    playbackWindow = null;
    if (audioCtx && (resuming || audioCtx.state !== 'suspended')) suspendOutput(audioCtx);
    resuming = null;
    releaseAudioSession(closePlayback);
    if (!endedPlayback) {
      pauseOffsetSeconds = latestWorkletPositionSeconds;
    }
  }, [documentId, currentBuffer, isPlaying, loop, speed, stretch, setPlayheadProgress]);

  const jump = (direction: -1 | 1) => {
    if (!currentBuffer) return;
    const state = useAppStore.getState();
    const { length, sampleRate, duration } = currentBuffer;
    const regions = scaleRegions(state.loopOverride ?? state.selections, mixScale);
    const cursor = mapTime(warp, editorDuration(state) * state.playheadProgress / 100);
    const target = adjacentBoundary(warp ? mapRegions(regions, warp) : regions, length, cursor * sampleRate, direction);
    // A loop exit isn't playable (ranges are half-open). Park exactly on
    // that sample rather than letting offsetAt rewind it to the first cut.
    seekToSeconds(target / sampleRate, duration, sampleRate);
    revealPosition(state.monitor?.kind === 'rendered' && state.monitor.listen && state.monitor.map
      ? target / length : useAppStore.getState().playheadProgress / 100);
    if (state.isPlaying) {
      if (target === length || (loop && !loop.ranges.some(r => target >= r.start && target < r.end))) setIsPlaying(false);
      else void startWorkletPlayback(currentBuffer, pauseOffsetSeconds);
    }
  };

  return { jumpPrevious: () => jump(-1), jumpNext: () => jump(1), jumpToProgress: seekPlaybackToProgress };
}

function revealPosition(start: number, end = start) {
  const { spectrogramView: view, setSpectrogramView } = useAppStore.getState();
  const span = getViewSpan(view);
  if (start >= view.startX && end <= view.endX) return;
  const anchor = start + Math.min(end - start, span * 0.8) / 2;
  setSpectrogramView(panTimeView(view, anchor - span / 2 - view.startX));
}

export function seekCandidate(region: SelectionArea) {
  const state = useAppStore.getState();
  const audio = state.audioHistory[state.currentHistoryIndex]?.audioBuffer;
  const buffer = monitorBuffer(state);
  if (!audio || !buffer) return;
  const { start, end } = selectionSpan(region, audio.length);
  revealPosition(start / audio.length, end / audio.length);
  const position = mapTime(previewWarp(state), start / audio.sampleRate);
  seekToSeconds(position, buffer.duration, buffer.sampleRate);
  // A new loop or solo projection restarts playback in useAudioPlayback.
  if (state.isPlaying && ((!state.isLooping && !state.audition) || state.candidatePreview?.focused?.[0] === region))
    void startWorkletPlayback(buffer, position);
}

// The paused comparison uses the same projection and timeline as playback.
export function playbackSource(buffer: PcmAudio): PlaybackSource {
  return currentLoop?.audio === buffer ? currentLoop : buffer;
}

function playbackPosition(seconds: number, buffer: PcmAudio) {
  const position = clampSeconds(seconds, buffer.duration);
  if (!currentLoop || currentLoop.audio !== buffer) return position;
  const offset = currentLoop.offsetAt(secondsToSamples(position, buffer.sampleRate));
  return currentLoop.sampleAt(offset) / buffer.sampleRate;
}

export async function seekPlaybackToProgress(progressPercent: number) {
  const state = useAppStore.getState();
  const currentBuffer = monitorBuffer(state);

  if (!currentBuffer) return;

  const nextOffset = mapTime(previewWarp(state),clampProgress(progressPercent) / 100 * editorDuration(state));
  seekToSeconds(playbackPosition(nextOffset, currentBuffer), currentBuffer.duration, currentBuffer.sampleRate);

  if (state.isPlaying) {
    await startWorkletPlayback(currentBuffer, pauseOffsetSeconds);
  }
}

async function startWorkletPlayback(buffer: PcmAudio, offsetSeconds: number, allowSwitch = false) {
  const requested = ++session;
  const loop = currentLoop;
  const source = loop ?? buffer;
  const previous = clock?.source;
  const warp=previewWarp(useAppStore.getState());
  const prior=clock?.warp;
  const sameMap=prior===warp || (prior && warp && prior.length===warp.length &&
    prior.every((p,i)=>p.x===warp[i].x && p.y===warp[i].y));
  const switching = allowSwitch && previous && previous !== source && sameMap &&
    sharesTimeline(previous,source);
  // Loading resident PCM clamps the worklet clock to the file length. Keep
  // streaming on a monitor switch, even after many passes of a short loop.
  const stream = !!loop?.mode || !!switching || needsPlaybackWindow(buffer);
  try {
    await Promise.all([ensurePlaybackGraph(buffer, stream), loop?.prepare()]);
    if (!audioCtx || !workletNode || requested !== session || !useAppStore.getState().isPlaying) return;
    if (resuming) await resuming;
    else if (audioCtx.state !== 'running') await resumeOutput(audioCtx);
  } catch (error) {
    if (requested === session && useAppStore.getState().isPlaying && getCurrentBuffer() === buffer) {
      reportPlaybackError(error);
    }
    return;
  }
  // The user can pause or load a new file while the worklet downloads.
  if (requested !== session || !useAppStore.getState().isPlaying || getCurrentBuffer() !== buffer) return;

  // If only the monitor changed, keep the exact next sample rather than
  // replaying up to one screen tick of the preceding selection.
  if (switching && continueRecording(buffer, loop, true)) return;

  const clampedOffset = clampSeconds(offsetSeconds, buffer.duration);
  pauseOffsetSeconds = clampedOffset;
  latestWorkletPositionSeconds = clampedOffset;
  endedPlayback = false;
  const sample = secondsToSamples(clampedOffset, buffer.sampleRate);
  const offsetSamples = loop?.offsetAt(sample) ?? sample;
  const { speed, keepPitch, activeRecording } = useAppStore.getState();
  const monitor = speed === 1 ? null : new RateWindow(source, offsetSamples, speed, keepPitch);
  clock = { session: requested, warp, recording: activeRecording, source, position: monitor ? 0 : offsetSamples,
    start: offsetSamples, speed, keepPitch };
  playbackWindow = monitor ?? (stream ? new PlaybackWindow(source, offsetSamples) : null);
  if (playbackWindow) resident = null;
  workletNode.port.postMessage({
    type: 'play',
    session: requested, gain: amplitude(playbackDb(useAppStore.getState())), eq: liveFilters(),
    offsetSamples: monitor ? 0 : offsetSamples,
    ranges: playbackWindow ? undefined : loop?.ranges,
    streamLength: playbackWindow ? monitor?.length ?? source.length : undefined,
  });
  if (playbackWindow) {
    enqueue();
    enqueue();
  }
}

// Send the first blocks and the change of recording atomically. The worklet
// is still playing A while the page prepares B. Only the worklet knows the
// exact next frame, which can be well past the last 25 Hz cursor update.
function continueRecording(buffer: PcmAudio, loop: PlaybackLoop | null, monitorChange = false) {
  const { activeRecording, comparison, speed, keepPitch } = useAppStore.getState();
  const source = loop ?? buffer;
  const previous = monitorChange ? session - 1 : session;
  if (!clock || clock.session !== previous || !workletNode || audioCtx?.state !== 'running' ||
      (clock.recording === activeRecording) !== monitorChange || !sharesTimeline(clock.source, source) ||
      workletNode.channelCount !== outputChannels(buffer) || speed !== clock.speed ||
      (speed !== 1 && keepPitch !== clock.keepPitch)) return false;

  const state=useAppStore.getState();
  const shift=Math.round(buffer.sampleRate*offsetBetween(state.alignmentPreview ?? state.alignment,clock.recording,activeRecording));
  if (shift && (loop || clock.source instanceof PlaybackLoop)) return false;
  if (clock.source instanceof PlaybackLoop && !monitorChange && !loop) return false;
  const position=clock.position+(speed===1 ? shift : 0);
  const start=clock.start+shift;
  if (position<0 || (speed!==1 && start<0)) return false;
  const monitor = speed === 1 ? null : new RateWindow(source, start, speed, keepPitch, position);
  // A/B of recorded takes can adopt immutable pages and the new trim
  // together. No queued page from the old recording can leak into it.
  const paged = !monitor && !loop && position < buffer.length ? playbackPages(buffer) : undefined;
  const stream = paged ? null : monitor ?? new PlaybackWindow(source, position);
  const blocks: { start: number; channels: Float32Array[] }[] = [];
  for (let i = 0; stream && i < (monitor ? 3 : 2); i++) {
    const block = stream.next();
    if (!block) break;
    blocks.push(block);
  }
  if (!paged && !blocks.length) return false;
  const next = previous + 1;
  workletNode.port.postMessage({
    type: 'play', session: next, continueSession: previous, shift:speed===1 ? shift : 0, compare: !monitorChange && comparison.includes(clock.recording),
    gain: amplitude(playbackDb(useAppStore.getState())), eq: liveFilters(),
    offsetSamples: position,
    ...(paged ? { length: buffer.length, pages: paged.pages, pageSize: paged.pageSize }
      : { streamLength: monitor?.length ?? source.length, blocks }),
  }, paged?.transfer ?? blocks.flatMap(block => block.channels.map(s => s.buffer as ArrayBuffer)));
  session = next;
  loadedBuffer = buffer;
  resident = paged ? buffer : null;
  playbackWindow = stream;
  clock = { ...clock, session, warp:previewWarp(state), recording: activeRecording, source, position, start };
  return true;
}

function enqueue(recycled?: Float32Array[]) {
  const block = playbackWindow?.next(recycled);
  if (block) {
    workletNode.port.postMessage({ type: 'block', session, ...block },
      block.channels.map(s => s.buffer) as ArrayBuffer[]);
  }
}

async function ensurePlaybackGraph(buffer: PcmAudio, stream: boolean) {
  const context = getPlaybackContext(buffer);
  if (workletNode && workletNode.channelCount !== outputChannels(buffer)) stopPlaybackGraph();
  if (!workletNode) {
    // Cache the module per context. Pausing during download must not connect
    // the output until the next Play, or register the processor twice.
    playbackModule ??= registerPlaybackModule(context.audioWorklet);
    try {
      await playbackModule;
    } catch (error) {
      if (context === audioCtx) playbackModule = null;
      throw error;
    }
    if (context !== audioCtx || getCurrentBuffer() !== buffer || !useAppStore.getState().isPlaying) return;
    if (!workletNode) createPlaybackGraph(context, buffer);
  }

  if (workletNode && getCurrentBuffer() === buffer) {
    if (resident !== buffer && !stream && useAppStore.getState().speed === 1) {
      const { message, transfer } = playbackUpdate(resident, buffer);
      workletNode.port.postMessage(message, transfer);
      resident = buffer;
    }
    loadedBuffer = buffer;
  }
}

function suspendOutput(context: AudioContext) {
  if (context.state === 'closed') return;
  void context.suspend().catch(() => {
    if (context === audioCtx && !useAppStore.getState().isPlaying) closePlayback();
  });
}

function disposePlaybackContext() {
  stopPlaybackGraph();
  // A closing context can still have a pending resume or worklet download.
  // A new output must not wait on either of them.
  playbackModule = null;
  resuming = null;
  if (audioCtx) {
    audioCtx.onstatechange = null;
    if (audioCtx.state !== 'closed') void audioCtx.close().catch(() => {});
    audioCtx = null;
  }
}

function closePlayback() {
  session++;
  disposePlaybackContext();
  releaseAudioSession(closePlayback);
  const state = useAppStore.getState();
  if (state.isPlaying) state.setIsPlaying(false);
}

function getPlaybackContext(buffer: PcmAudio) {
  // Request media volume/routing in the Play gesture, before the browser
  // opens or resumes a device. The OS still chooses the user's output.
  claimAudioSession('playback', closePlayback);
  if (!audioCtx || audioCtx.state === 'closed' || audioCtx.sampleRate !== buffer.sampleRate || !currentDevice(audioCtx)) {
    disposePlaybackContext();
    const context = audioCtx = createOutput(buffer.sampleRate);
    context.onstatechange = () => {
      if (context !== audioCtx || context.state !== 'running') return;
      // A native interruption may finish after the user has already paused.
      if (useAppStore.getState().isPlaying) restoreAudioSession();
      else suspendOutput(context);
    };
  }
  return audioCtx;
}

// Keep one stereo device stream across mono/stereo comparisons. The worklet
// duplicates a mono channel at unity, just as a stereo speaker output does.
function outputChannels(buffer: PcmAudio) {
  return Math.max(2, buffer.numberOfChannels);
}

function createPlaybackGraph(context: AudioContext, buffer: PcmAudio) {
  workletNode = new AudioWorkletNode(context, 'xpectrum-playback-processor', {
    numberOfInputs: 0,
    // Output 1 is analysis-only. Only output 0 connects to the speakers.
    numberOfOutputs: 2,
    outputChannelCount: [outputChannels(buffer), outputChannels(buffer)],
    channelCount: outputChannels(buffer),
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  });

  workletNode.port.onmessage = (event) => {
    const message = event.data;
    const state = useAppStore.getState();
    const buffer = getCurrentBuffer();
    if (message.session !== session || !buffer || loadedBuffer !== buffer) return;
    if (message.type === 'consumed') {
      if (state.isPlaying) enqueue(message.channels);
      return;
    }
    const { duration, sampleRate } = buffer;
    // Meter the corresponding original samples, including the final partial
    // block on pause. Time stretching never changes the source measurements.
    const active = clock;
    if (!active || active.session !== session) return;
    active.position = message.samples;
    const at = (frame: number) => active.speed !== 1
      ? sourceSample(frame, active.start, active.speed, active.source.length) : frame;
    const from = at(message.playedFrom), to = at(message.samples);
    if (from < to) {
      const original = state.audioHistory[state.currentHistoryIndex].audioBuffer;
      for (const listener of rangeListeners) listener(original, from, to, active.source, message.peaks);
    }

    // Include the final partial block in Meters, but never let an old
    // transport report pull the playhead away from its returned cue.
    if (returnedSession === message.session) return;
    if (message.type === 'position') {
      if (state.isPlaying && playbackWindow) enqueue();
      const sample = active.source instanceof PlaybackLoop ? active.source.sampleAt(to) : to;
      latestWorkletPositionSeconds = clampSeconds(sample / sampleRate, duration);
      pauseOffsetSeconds = latestWorkletPositionSeconds;
      state.setPlayheadProgress(secondsToProgress(pauseOffsetSeconds, duration));
    }

    if (message.type === 'ended') {
      playbackWindow = null;
      if (returnToCue(state, buffer)) {
        state.setIsPlaying(false);
        return;
      }
      latestWorkletPositionSeconds = active.source instanceof PlaybackLoop ? active.source.sampleAt(to) / sampleRate : duration;
      pauseOffsetSeconds = active.source instanceof PlaybackLoop ? latestWorkletPositionSeconds : 0;
      endedPlayback = true;
      state.setPlayheadProgress(secondsToProgress(latestWorkletPositionSeconds, duration));
      state.setIsPlaying(false);
    }
  };

  connectHardware(workletNode, context);
}

function stopPlaybackGraph() {
  playbackWindow = null;
  workletNode?.port.postMessage({ type: 'pause' });
  if (workletNode) {
    workletNode.port.onmessage = null;
    workletNode.port.close();
  }
  workletNode?.disconnect();

  workletNode = null;
  loadedBuffer = resident = null;
  clock = null;
}

function seekToSeconds(seconds: number, duration: number, sampleRate: number) {
  playbackWindow = null;
  pauseOffsetSeconds = clampSeconds(seconds, duration);
  latestWorkletPositionSeconds = pauseOffsetSeconds;
  endedPlayback = false;
  useAppStore.getState().setPlayheadProgress(secondsToProgress(pauseOffsetSeconds, duration));
  workletNode?.port.postMessage({
    type: 'seek',
    session: ++session,
    offsetSamples: secondsToSamples(pauseOffsetSeconds, sampleRate),
  });
}

function monitorBuffer(state: AppState) {
  const monitor = state.monitor;
  if (!state.alignmentPreview && monitor?.kind === 'rendered' && monitor.listen) {
    const audio = monitor.removed ? monitor.difference : monitor.buffer;
    return monitor.map || extendedMix(state) ? audio : alignedAudio(audio,activeAlignment(state));
  }
  return alignedAudio(state.audioHistory[state.currentHistoryIndex]?.audioBuffer, activeAlignment(state)) ?? null;
}

function getCurrentBuffer() {
  return monitorBuffer(useAppStore.getState());
}

function liveFilters() {
  const state = useAppStore.getState();
  if (state.monitor?.kind === 'live') return coefficients(state.trackTools.eq, getCurrentBuffer().sampleRate);
}

function secondsToSamples(seconds: number, sampleRate: number) {
  return Math.round(seconds * sampleRate);
}

function secondsToProgress(seconds: number, duration: number) {
  const warp=previewWarp(useAppStore.getState());
  if (warp) return clampProgress(100*mapTime(warp,seconds,true)/warp.at(-1).x);
  if (duration <= 0) return 0;
  return clampProgress((seconds / duration) * 100);
}

function clampSeconds(seconds: number, duration: number) {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(0, Math.min(duration, seconds));
}

function clampProgress(progress: number) {
  if (!Number.isFinite(progress)) return 0;
  return Math.max(0, Math.min(100, progress));
}
