import { applyPlayback, type PlaybackReport } from '../listening/streamLevels';
import type { Levels } from './target';
import { debreath, type BreathCut } from './debreath';
import { Measurements } from './measurements';
import { PeakCache } from './peakCache';
import { trackChanges } from './changes';
import { fadeSpans, localSpans, type LocalEdit } from './localEdit';
import { loadKernel } from '../dsp/kernel';
import { colorize } from './coloration';
import { learnRoom } from './roomProfile';
import type { RoomProfile, RoomEvidence } from './roomCurve';
import { dereverb } from './envelope';
import { dewind } from './dewind';
import { mixChannels, trackCorrection } from './mixing';
import { deplosive } from './deplosive';
import { normalize, rotate } from './levelPhase';
import type { NoiseReading } from './noiseCurve';
import { loadDetector } from './trueCeiling';
import { loadOversampler } from './oversample';
import { clip } from './clipper';
import { deess, fade, image, peakTrace, trimGate, type Trace } from './dynamics';
import { equalize } from './eq';
import { loadConvolution } from './convolution';
import { applyGate } from './gate';
import { reachTarget, type TargetReport } from './target';
import type { Effect } from './model';
import { repairChannels, type Region } from './repair';
import { denoiseChannels } from './denoise';
import { declick, dehum, noiseProfile, type HumTrace } from './restore';
import type { Point } from './warp';
import type { SampleSpan } from '../dsp/audition';
import { retime } from './retime';

type Job = {
  sourceId?: number;
  planes: Float32Array[];
  rate: number;
  effect: Exclude<Effect, { kind: 'stems' | 'ambience' }>;
  region: Region;
  span: SampleSpan;
  plan?: LocalEdit;
  measured?: number;
  balance?: number;
  original?: Levels;
  room?: RoomProfile;
  kernel?: WebAssembly.Module | null;
};

// A leased worker handles one render at a time. The helpers only retain
// filter tables and scratch space. Phase, overlap and envelope state are
// per edit, including when the preceding job had the same settings.
function once<T>(load: () => Promise<T>) {
  let ready: Promise<T>;
  return () => (ready ??= load());
}
const repaired = new PeakCache();
const measurements = new Measurements();
const convolution = once(loadConvolution);
const oversampler = once(loadOversampler);
const detectorBank = once(loadDetector);
let workspace: ReturnType<typeof loadKernel>;
function fftWorkspace(kernel: WebAssembly.Module | null) {
  return (workspace ??= loadKernel(kernel));
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  const { rate, effect, region, span } = data;
  let last = -1;
  const progress = (n: number) => {
    const percent = Math.floor(n * 100);
    if (percent <= last) return;
    last = percent;
    self.postMessage({ progress: percent / 100 });
  };
  let { planes } = data;
  try {
    let playback: PlaybackReport;
    let roomEvidence: RoomEvidence;
    let breaths: BreathCut[];
    let angles: number[], measured: number, wet: Float32Array[];
    let report: TargetReport, note: string, map: Point[], trace: Trace, hum: HumTrace, noise: NoiseReading[];
    const partial = (c: number) => (n: number) => progress((c + n) / planes.length);
    const sparse =
      effect.kind === 'declick' ||
      effect.kind === 'declip' ||
      effect.kind === 'deess' ||
      effect.kind === 'debreath' ||
      effect.kind === 'dewind' ||
      effect.kind === 'deplosive' ||
      (effect.kind === 'gate' && !effect.trim);
    const changes = sparse ? trackChanges(planes[0].length) : undefined;
    if (effect.kind !== 'declip') repaired.clear();
    const cache = measurements.forSource(data.sourceId, effect.kind);
    switch (effect.kind) {
      case 'eq':
        equalize(planes, rate, effect, effect.phase === 'linear' ? await convolution() : undefined);
        break;
      case 'gate': {
        const envelope = applyGate(planes, rate, effect, changes?.mark);
        if (effect.trim) ({ planes, map, note } = trimGate(planes, rate, envelope, effect));
        break;
      }
      case 'streaming':
        playback = applyPlayback(planes, rate, effect, data.original, await detectorBank(), progress);
        break;
      case 'mixing': {
        let delta = data.balance;
        if (effect.match === 'track' && delta === undefined) {
          delta = trackCorrection(planes);
          self.postMessage({ balance: delta });
        }
        ({ planes, note } = mixChannels(planes, rate, effect, cache, delta));
        break;
      }
      case 'coloration':
        planes = colorize(
          planes,
          rate,
          effect,
          progress,
          await oversampler(),
          data.kernel === undefined ? undefined : await fftWorkspace(data.kernel),
          (processed) => {
            wet = processed;
          },
        );
        break;
      case 'dereverb': {
        const fft = await fftWorkspace(data.kernel);
        let room = data.room;
        if (!room) {
          room = learnRoom(planes, rate, fft, effect.scope);
          self.postMessage({ room });
        }
        ({ planes, trace, note, roomEvidence } = dereverb(
          planes,
          rate,
          effect,
          (n) => progress(0.08 + n * 0.92),
          fft,
          room,
          cache,
        ));
        break;
      }
      case 'dewind':
        ({ trace, note } = dewind(planes, rate, effect, progress, changes?.mark, cache));
        break;
      case 'deplosive':
        ({ trace, note } = deplosive(planes, rate, effect, progress, changes?.mark, cache));
        break;
      case 'debreath':
        ({ breaths, note } = debreath(
          planes,
          rate,
          effect,
          progress,
          await fftWorkspace(data.kernel),
          changes.mark,
          cache,
        ));
        break;
      case 'deess':
        trace = deess(planes, rate, effect, changes?.mark, cache);
        break;
      case 'clipper': {
        const [detector, sampler] = await Promise.all([
          effect.truePeak ? detectorBank() : undefined,
          effect.truePeak || effect.oversample ? oversampler() : undefined,
        ]);
        ({ trace, note } = clip(planes, rate, effect, detector, progress, sampler));
        break;
      }
      case 'declip':
        ({ trace, note } = repaired.process(
          data.sourceId,
          planes,
          rate,
          effect,
          progress,
          changes?.mark,
          await fftWorkspace(data.kernel),
        ));
        break;
      case 'image':
        planes = image(planes, rate, effect, progress);
        break;
      case 'normalize':
        ({ measured, note } = normalize(
          planes,
          effect,
          effect.truePeak && data.measured === undefined ? await detectorBank() : undefined,
          progress,
          data.measured,
        ));
        break;
      case 'phase':
        ({ planes, angles } = rotate(
          planes,
          rate,
          effect,
          progress,
          effect.auto || effect.angles.some(Boolean) ? await convolution() : undefined,
        ));
        note =
          (effect.linked ? 'Linked rotation ' : 'Rotation ') +
          (effect.linked ? angles.slice(0, 1) : angles).map((a) => a.toFixed(1) + '°').join(' / ');
        break;
      case 'fade': {
        const ranges = data.plan ? localSpans(data.plan) : fadeSpans(region, planes[0].length);
        if (!ranges.length) throw Error('No time left to fade. Select a smaller range or turn off Invert.');
        fade(planes, ranges, effect);
        break;
      }
      case 'loudness':
        report = reachTarget(planes, rate, effect, progress, await detectorBank(), cache);
        break;
      case 'repair': {
        const fft = await fftWorkspace(data.kernel);
        planes = repairChannels(planes, rate, effect, region, progress, fft, data.plan);
        break;
      }
      case 'denoise': {
        const fft = await fftWorkspace(data.kernel);
        noise = [];
        const settings = { ...effect };
        if (!settings.profile) {
          const power = planes.map((x) => noiseProfile(x, undefined, fft));
          self.postMessage({ print: power });
          settings.profile = { power, seconds: 0 };
        }
        planes = denoiseChannels(planes, settings, progress, rate, noise, fft);
        break;
      }
      case 'declick': {
        trace = peakTrace(planes, rate);
        trace.scale = 1;
        const results = planes.map((x, c) =>
          declick(x, rate, effect, (start, end, output) => {
            changes.mark(start, end);
            const values = c === 0 ? trace.values : trace.right;
            for (let i = start; i < end; i++) {
              const bin = Math.floor(i / trace.step);
              values[bin] = Math.max(values[bin], Math.abs(x[i] - output[i]));
            }
          }),
        );
        planes = results.map((r) => r.samples);
        note = results.map((r) => r.count).join(' / ') + ' repairs by channel';
        break;
      }
      case 'dehum':
        ({ planes, note, hum } = dehum(planes, rate, effect, progress));
        break;
      case 'pitch':
      case 'stretch': {
        const init = data.kernel ? () => WebAssembly.instantiate(data.kernel) : undefined;
        ({ planes, map } = await retime(planes, rate, effect, span, progress, init));
        break;
      }
    }
    let peak = 0,
      overs = 0;
    for (const plane of planes) {
      for (let i = 0; i < plane.length; i++) {
        const value = Math.abs(plane[i]);
        peak = Math.max(peak, value);
        if (value > 1) overs++;
      }
    }
    if (!Number.isFinite(peak)) throw Error('Invalid audio output. Reduce the gain or check the source.');
    const result = changes?.pack(planes) ?? { planes };
    const transfer = result.planes.map((x) => x.buffer);
    if (wet && wet !== planes) transfer.push(...wet.map((x) => x.buffer));
    self.postMessage(
      { ...result, peak, overs, angles, measured, trace, hum, noise, report, playback, note, map, roomEvidence, breaths, wet },
      { transfer },
    );
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Unable to process this recording.' });
  }
};
