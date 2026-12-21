import { openWindow } from '../listening/window';
import { deliver } from '../listening/delivery';
import { matchMix, type AmbienceMatch } from './ambienceMatch';
import type { RoomProfile } from './roomCurve';
import type { Dereverb } from './envelope';
import type { Texture } from './roomTexture';
import { colorLayer, colorBlend } from './colorMix';
import { installChanges } from './changes';
import { cachedStretch, compileStretch } from '../dsp/stretch';
import { compileKernel } from '../dsp/kernel';
import { sourceChannels } from '../importAudio';
import { amplitudes, renderMix } from '../stems/mix';
import { knownSpectrum, separated, useSeparation } from '../stems/session';
import { useAppStore, type AudioHistoryState } from '../../store';
import { processAudioToSpectrogram, refreshRegions } from '../audioEngine';
import { PcmAudio } from '../dsp/pcm';
import { joinWarps } from './warp';
import type { Region } from './repair';
import type { JobProgress } from '../dsp/pool';
import { shareRender } from './renderTask';
import { localEdit, installEdit } from './localEdit';
import { cachedLevels, sampleLevels, rememberLevels } from '../dsp/sampleLevels';
import { copyForWorker } from './transfer';
import { takeProcessor, releaseProcessor } from './workerLease';
import type { Effect, Rendered } from './model';

// Auto-learning depends only on the immutable source revision.
const balances = new WeakMap<PcmAudio, number>();
export function learnedBalance(audio: PcmAudio) {
  return balances.get(audio);
}
const peaks = new WeakMap<PcmAudio, { sample?: number; truePeak?: number }>();
// Identify an immutable PCM revision without retaining the audio or
// relying on the filename (which survives edits, undo and A/B changes).
const revisions = new WeakMap<PcmAudio, number>();
let serial = 0;
function revision(audio: PcmAudio) {
  if (!revisions.has(audio)) revisions.set(audio, ++serial);
  return revisions.get(audio);
}
// Keep one whole-track and one selected-time print per immutable
// revision. A stale result cannot be reused for a different time range.
const rooms = new WeakMap<
  PcmAudio,
  { track?: RoomProfile; selected?: { scope: Dereverb['scope']; profile: RoomProfile } }
>();
export function learnedRoom(audio: PcmAudio, scope: Dereverb['scope']) {
  const known = rooms.get(audio);
  if (!scope) return known?.track;
  return known?.selected?.scope === scope ? known.selected.profile : undefined;
}

const prints = new WeakMap<PcmAudio, Float64Array[]>();
const observers = new Set<() => void>();
export function onProfile(notify: () => void) {
  observers.add(notify);
  return () => {
    observers.delete(notify);
  };
}
export function learnedProfile(audio: PcmAudio) {
  return prints.get(audio);
}

type Request = { effect: Effect; region?: Region; separation?: number };
const render = shareRender<PcmAudio, Request, Rendered>(
  (a, b) =>
    a.effect === b.effect &&
    a.region?.selections === b.region?.selections &&
    a.region?.inverted === b.region?.inverted &&
    a.separation === b.separation,
  runEffect,
);
export function processEffect(audio: PcmAudio, effect: Effect, signal: AbortSignal, progress: (n: number) => void) {
  const { selections, selectionInverted: inverted } = useAppStore.getState();
  // Snapshot the selected region before any asynchronous compilation or
  // decoding. Edits in other tools are independent of the selection.
  const region = effect.kind === 'repair' || effect.kind === 'fade' ? { selections, inverted } : undefined;
  const separation = effect.kind === 'stems' ? useSeparation.getState().revision : undefined;
  return render(audio, { effect, region, separation }, { signal, update: progress });
}

// Key by the temporary texture, so a document cannot hold a generated
// noise bank after the tool closes. Apply can join a settling preview.
export const renderAmbience = shareRender<Texture, { audio: PcmAudio; effect: AmbienceMatch }, Rendered>(
  (a, b) => a.audio === b.audio && a.effect === b.effect,
  async (texture, { audio, effect }, job) => ({
    kind: 'rendered',
    effect,
    listen: false,
    ...(await matchMix(audio, texture, effect).render(job)),
  }),
);

type PartialAnalysis = { source: AudioHistoryState; changed: Rendered['changed'] };
const analyze = shareRender(
  () => true,
  async (buffer: PcmAudio, local: PartialAnalysis | undefined, job: JobProgress) => {
    if (!local) return processAudioToSpectrogram(buffer, job);
    const { source, changed } = local;
    const result = await refreshRegions(source, buffer, changed, job);
    return { ...result, channels: source.channels, frames: source.frames, duration: source.duration };
  },
  // The current monitor owns the finished spectrum. Don't link a new
  // history revision back to the entire previous one through the cache.
  false,
);
export function analyzeEffect(rendered: Rendered, job: JobProgress, source: AudioHistoryState) {
  const { buffer, changed } = rendered;
  return analyze(buffer, changed && source ? { source, changed } : undefined, job);
}

async function runEffect(
  audio: PcmAudio,
  { effect, region }: Request,
  { signal, update: progress }: JobProgress,
): Promise<Rendered> {
  if (effect.kind === 'ambience') throw Error('Learn the source background first.');
  if (effect.kind === 'stems') {
    const data = separated(audio, effect.model);
    if (!data) throw Error('Separate this version of the recording first.');
    const mix = await renderMix(audio, data, amplitudes(effect), signal, progress);
    return { kind: 'rendered', effect, listen: false, spectrum: knownSpectrum(mix.buffer), ...mix };
  }
  if (effect.kind === 'coloration') {
    const blend = colorBlend(audio, effect, useAppStore.getState().monitor);
    if (blend) {
      const result = await blend.render(signal, progress);
      return { kind: 'rendered', effect, listen: false, color: blend.layer, ...result };
    }
  }
  const decode = effect.kind === 'phase' && effect.source !== false && sourceChannels(audio);
  const delivery = effect.kind === 'streaming'
    ? await deliver(audio,effect,{signal,update:p=>progress(.87*p)}) : undefined;
  const source = delivery?.decoded ?? (decode ? await decode({ signal, update: (p) => progress(0.2 * p) }) : audio);
  signal.throwIfAborted();
  if (
    source.length !== audio.length ||
    source.sampleRate !== audio.sampleRate ||
    (decode && source.numberOfChannels !== audio.sourcePeaks?.channels)
  )
    throw Error('Source channels changed. Reopen the file or rotate the stereo mix.');
  const mode = effect.kind === 'normalize' && effect.truePeak ? 'truePeak' : 'sample';
  const needsFFT =
    ['repair', 'denoise', 'dereverb', 'declip', 'debreath'].includes(effect.kind) ||
    (effect.kind === 'coloration' && effect.formant.on && !!effect.formant.shift);
  const needsStretch =
    effect.kind === 'pitch' || (effect.kind === 'stretch' && effect.preserve && effect.algorithm === 'music');
  const kernel = needsFFT
    ? await compileKernel()
    : needsStretch
      ? await compileStretch()
      : effect.kind === 'stretch' && effect.preserve
        ? await cachedStretch()
        : undefined;
  signal.throwIfAborted();
  const plan =
    effect.kind === 'fade' || effect.kind === 'repair'
      ? localEdit(effect.kind, region, source.length, source.sampleRate)
      : undefined;
  const planes = await copyForWorker(source, signal, plan);
  signal.throwIfAborted();
  const hardware = effect.kind === 'systems' || effect.kind === 'microphone';
  const worker = takeProcessor(hardware);
  const audition = hardware && !useAppStore.getState().isProcessing
    ? openWindow(audio, effect, useAppStore.getState().playheadProgress)
    : undefined;
  let reusable = false;
  let abort: () => void;
  try {
    const rendered = await new Promise<Rendered>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.onerror = worker.onmessageerror = () =>
        reject(new Error('Audio processor unavailable. Try a shorter recording or reload the app.'));
      worker.onmessage = ({ data }) => {
        try {
          if (data.prefix) audition?.add(data.from, data.prefix);
          if (data.progress !== undefined) return progress(delivery ? .87 + .13*data.progress : decode ? 0.2 + 0.8 * data.progress : data.progress);
          if (data.error) return reject(new Error(data.error));
          if (data.balance !== undefined) {
            balances.set(audio, data.balance);
            observers.forEach((fn) => fn());
            return;
          }
          if (data.room && effect.kind === 'dereverb') {
            const scope = effect.scope;
            rooms.set(audio, {
              ...rooms.get(audio),
              ...(scope ? { selected: { scope, profile: data.room } } : { track: data.room }),
            });
            observers.forEach((fn) => fn());
            return;
          }
          if (data.print) {
            prints.set(audio, data.print);
            observers.forEach((fn) => fn());
            return;
          }
          if (data.measured !== undefined) peaks.set(audio, { ...peaks.get(audio), [mode]: data.measured });
          const buffer = data.spans
            ? installChanges(source, data.spans, data.planes)
            : plan
              ? installEdit(source, plan, data.planes)
              : PcmAudio.fromChannels(data.planes, audio.sampleRate, data.map ? undefined : audio.sourcePeaks);
          const color =
            effect.kind === 'coloration' && data.wet
              ? colorLayer(
                  audio,
                  effect,
                  data.wet === data.planes
                    ? buffer
                    : PcmAudio.fromChannels(data.wet, audio.sampleRate, audio.sourcePeaks),
                )
              : undefined;
          reusable = true;
          resolve({
            kind: 'rendered',
            buffer,
            changed: data.spans,
            color,
            effect,
            angles: data.angles,
            report: data.report,
            playback: data.playback,
            hardware: data.hardware,
            delivery,
            map: data.map,
            note: data.note,
            peak: data.peak,
            overs: data.overs,
            trace: data.trace,
            hum: data.hum,
            roomEvidence: data.roomEvidence,
            breaths: data.breaths,
            noise: data.noise,
            listen: false,
          });
        } catch (error) {
          reject(error);
        }
      };
      const span = { start: 0, end: audio.length };
      const print = effect.kind === 'denoise' && !effect.profile && prints.get(audio);
      const settings = print ? { ...effect, profile: { seconds: 0, power: print } } : effect;
      worker.postMessage(
        {
          planes,
          kernel,
          rate: audio.sampleRate,
          sourceId: revision(audio),
          original: delivery?.before,
          audition: audition?.range,
          balance: effect.kind === 'mixing' ? balances.get(audio) : undefined,
          room: effect.kind === 'dereverb' ? learnedRoom(audio, effect.scope) : undefined,
          effect: settings,
          measured: peaks.get(audio)?.[mode] ?? (mode === 'sample' ? cachedLevels(audio)?.peak : undefined),
          plan,
          region,
          span,
        },
        planes.map((p) => p.buffer),
      );
    });
    if (plan) {
      const levels = await sampleLevels(rendered.buffer, signal);
      rendered.peak = levels.peak;
      rendered.overs = levels.count;
      rendered.changed = plan.output.map(({ start, end }) => ({ start, end }));
    } else rememberLevels(rendered.buffer, rendered.peak, rendered.overs);
    return rendered;
  } finally {
    signal.removeEventListener('abort', abort);
    audition?.close();
    releaseProcessor(worker, reusable && !signal.aborted, hardware);
  }
}

export async function applyEffect(
  effect: Effect,
  signal: AbortSignal,
  progress: (n: number) => void,
  texture?: Texture,
) {
  const state = useAppStore.getState();
  const source = state.audioHistory[state.currentHistoryIndex];
  if (!source || state.isProcessing) return;
  if (
    effect.kind === 'ambience' &&
    (!texture ||
      effect.source === effect.target ||
      state.activeRecording !== effect.target ||
      !state.recordings.some((r) => r.id === effect.source) ||
      state.trackTools.ambience !== effect)
  )
    throw Error('Choose a different destination and let the source finish learning.');
  state.setIsProcessing(true);
  state.setProcessingWarning(null);
  const check = () => {
    signal.throwIfAborted();
    const now = useAppStore.getState();
    if (
      now.documentId !== state.documentId ||
      now.audioHistory[now.currentHistoryIndex] !== source ||
      now.trackTools[effect.kind] !== effect ||
      now.processorPanel !== state.processorPanel ||
      ((effect.kind === 'repair' || effect.kind === 'fade') &&
        (now.selections !== state.selections || now.selectionInverted !== state.selectionInverted))
    ) {
      throw Error('The active recording changed. Try again.');
    }
  };
  try {
    const update = (n: number) => progress(n * 0.75);
    const result =
      state.monitor?.kind === 'rendered' && !state.monitor.buffer.streaming && state.monitor.effect === effect
        ? state.monitor
        : effect.kind === 'ambience'
          ? await renderAmbience(texture, { audio: source.audioBuffer, effect }, { signal, update })
          : await processEffect(source.audioBuffer, effect, signal, update);
    check();
    progress(0.75);
    const audio = await effectRevision(source, result, signal, progress);
    check();
    state.pushAudioHistory(audio, { preserveSelections: true, warp: result.map });
  } finally {
    state.setIsProcessing(false);
  }
}

// Both interactive Apply and agent preview materialize this exact revision.
// Preparing the spectrogram here makes committing an inspected render atomic.
export async function effectRevision(
  source: AudioHistoryState, result: Rendered, signal: AbortSignal, progress: (n: number) => void,
): Promise<AudioHistoryState> {
  const effect = result.effect;
  const { buffer, spectrum } = result;
  const analysis = spectrum
    ? {
        audioBuffer: buffer,
        duration: buffer.duration,
        spectrogram: spectrum,
        frames: spectrum.frames,
        channels: buffer.numberOfChannels,
      }
    : await analyzeEffect(
        result,
        {
          signal,
          update: (n) => progress(0.75 + 0.25 * n),
        },
        source,
      );
  signal.throwIfAborted();
  return {
    ...source,
    ...analysis,
    timeMap: result.map ? joinWarps(source.timeMap, result.map) : source.timeMap,
    operation: {
      type: effect.kind,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      effect,
      report: result.report,
      clippedSamples: result.overs,
    },
  };
}
