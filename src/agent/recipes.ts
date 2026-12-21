import type { AudioHistoryState } from '../store';
import type { Args } from './catalog';
import { jsonSchema } from './catalog';
import { get, check } from './jobs';
import { recording, current } from './session';
import { effectNames, variant, type Recipe } from './parameters';
import { toolsFor, type Effect } from '../lib/processors/model';
import { crossoverLimits, defaultWidths } from '../lib/processors/stereoWidth';
import { colorBands } from '../lib/processors/coloration';
import { noiseBands } from '../lib/processors/noiseCurve';
import { learnNoise } from '../lib/processors/learnNoise';
import { sourceTimes } from '../lib/processors/ambienceMatch';
import { matchEQ } from '../lib/processors/matchEQ';
import { eqMaxHz } from '../lib/processors/eq';
import { type Point, stretchFrames } from '../lib/processors/warp';
import { systems, systemPreset } from '../lib/listening/systems';
import { microphones } from '../lib/listening/micProfiles';
import { micPreset, micSource } from '../lib/listening/microphones';
import { neutral } from '../lib/listening/hardware';
import { platforms, streamPreset } from '../lib/listening/services';
import { bitrates, codecSettings, lossy, rates, type DeliveryCodec } from '../lib/listening/stream';

const descriptions = {
  eq: 'Parametric EQ or match another track',
  loudness: 'Target integrated LUFS and dBTP',
  normalize: 'Target peak gain',
  clipper: 'Clip transients',
  gate: 'Gate, dim or trim quiet gaps',
  fade: 'Shape a fade over the selection or whole recording',
  mixing: 'Stereo L/R and M/S balance, polarity and delay',
  denoise: 'Spectral noise reduction with optional selection learning',
  dehum: 'Remove drifting hum and harmonics',
  declick: 'Repair clicks and crackle',
  declip: 'Recover clipped peaks',
  deess: 'Reduce sibilance',
  deplosive: 'Reduce pops and bumps',
  dewind: 'Reduce wind bursts',
  debreath: 'Detect and attenuate breaths',
  dereverb: 'Estimate and reduce late reverberation',
  ambience: 'Learn ambience from another track',
  repair: 'Spectral repair inside a selection',
  pitch: 'Pitch shift with optional automation',
  stretch: 'Time stretch with optional pins or curve',
  coloration: 'Saturation, overdrive, exciter and formant',
  image: 'Stereo width, pan and crossovers',
  phase: 'Auto or manual phase rotation',
  stems: 'Remix separated stems',
  systems: 'Sound Systems',
  microphone: 'Mic Emulator',
  streaming: 'Streaming Preview',
} satisfies Record<Effect['kind'], string>;
// Expose only the controls that apply to the active mode. Private UI
// bookkeeping (sentinels, empty band lists, inactive modes) is not a recipe.
function defaultRecipe(effect: Effect) {
  switch (effect.kind) {
    case 'ambience': {
      const { target: _, source: __, ...config } = effect;
      const s = get();
      const source = s.recordings.find((r) => r.id !== s.activeRecording)?.id;
      return { ...config, source };
    }
    case 'image': {
      const { bands: _, ...config } = effect;
      return config;
    }
    case 'stretch': {
      const { curve: _, ...config } = effect;
      return config;
    }
    case 'coloration': {
      const { bands: _, ...saturation } = effect.saturation;
      return { ...effect, saturation };
    }
    case 'streaming': {
      const { bitrate, depth, ...config } = effect;
      return { ...config, ...(lossy(effect.codec) ? { bitrate } : { depth }) };
    }
    default:
      return effect;
  }
}
export function effects({ kind }: Args<'effects'>) {
  const rate = current()?.sampleRate ?? 48000;
  if (!kind)
    return { sampleRate: rate, effects: effectNames.map((kind) => ({ kind, description: descriptions[kind] })) };
  const defaults = defaultRecipe(toolsFor(rate)[kind]);
  return {
    kind,
    description: descriptions[kind],
    sampleRate: rate,
    defaults,
    parameters: jsonSchema(variant(kind)),
    ...(kind === 'denoise' && { eqHz: noiseBands(rate) }),
    ...(kind === 'eq' && { maxHz: eqMaxHz(rate) }),
  };
}
export function profiles({ kind, search }: Args<'profiles'>) {
  const include = (name: string) => !search || name.toLowerCase().includes(search.toLowerCase());
  if (kind === 'systems')
    return {
      kind,
      neutralMonitor: neutral,
      profiles: systems.filter((p) => include(p.name)).map(({ name, family, detail }) => ({ name, family, detail })),
    };
  if (kind === 'microphone')
    return {
      kind,
      profiles: microphones
        .filter((p) => include(p.name))
        .map(({ name, family, pattern, cm, detail }) => ({ name, family, pattern, cm, detail })),
    };
  const codecs: DeliveryCodec[] = ['aac', 'vorbis', 'opus', 'mp3', 'flac', 'alac', 'pcm'];
  return {
    kind,
    profiles: platforms
      .filter((p) => include(p.name))
      .map(({ name, note, tiers }) => ({
        name,
        note,
        tiers: tiers.map(({ label, note, values }, tier) => ({ tier, label, note, ...values })),
      })),
    codecs: codecs.map((codec) => ({
      codec,
      rates: rates(codec),
      bitrates: lossy(codec) ? bitrates(codec) : undefined,
      depths: lossy(codec) ? undefined : codec === 'pcm' ? [16, 24, 32] : [16, 24],
    })),
  };
}

function crossovers<T extends { hz: number }>(bands: T[], rate: number) {
  check(bands[0].hz === 0, 'First band must begin at 0 Hz.');
  return bands.map((band, i) => {
    if (i) {
      const { min, max } = crossoverLimits(bands, i, rate);
      check(
        band.hz >= min && band.hz <= max,
        'Crossovers must ascend by at least one third octave, between 20 Hz and 46% of sample rate.',
      );
    }
    return { ...band, initialHz: band.hz };
  });
}
function validatePoints(points: Point[], pins = false) {
  check(
    points[0].x === 0 && points.at(-1).x === 1 && points.every((p, i) => !i || p.x > points[i - 1].x),
    'Automation x must increase strictly from 0 to 1.',
  );
  if (pins)
    check(
      points[0].y === 0 && points.at(-1).y === 1 && points.every((p, i) => !i || p.y > points[i - 1].y),
      'Pin y must increase strictly from 0 to 1.',
    );
}

export async function configure(v: Recipe, source: AudioHistoryState): Promise<Effect> {
  const rate = source.sampleRate;
  const defaults = toolsFor(rate);
  const s = get();
  const scope = () => {
    const spans = sourceTimes(source.audioBuffer.length, s.selections, s.selectionInverted);
    check(spans.length, 'Select a section to learn from.');
    return spans;
  };
  if (v.kind === 'mixing' || v.kind === 'image') check(source.channels === 2, 'Choose a stereo recording.');
  switch (v.kind) {
    case 'systems': {
      check(
        !v.monitor || v.monitor === neutral || systems.some((p) => p.name === v.monitor),
        'Unknown monitor. See profiles.',
      );
      check(!v.model || systems.some((p) => p.name === v.model), 'Unknown system. See profiles.');
      return { ...(v.model ? systemPreset(v.model) : defaults.systems), ...v };
    }
    case 'microphone': {
      for (const name of [v.source, v.model])
        check(!name || microphones.some((p) => p.name === name), 'Unknown microphone. See profiles.');
      const preset = v.model ? micPreset(v.model) : defaults.microphone;
      return { ...(v.source ? micSource(v.source, preset) : preset), ...v };
    }
    case 'streaming': {
      const platform = v.platform ?? defaults.streaming.platform;
      check(platforms.find((p) => p.name === platform)?.tiers[v.tier ?? 0], 'Unknown platform or tier. See profiles.');
      const preset = streamPreset(platform, v.tier);
      const effect = { ...preset, ...(v.codec && codecSettings(preset, v.codec)), ...v };
      check(rates(effect.codec).includes(effect.rate), 'Unsupported codec rate. See profiles.');
      if (lossy(effect.codec)) {
        check(
          bitrates(effect.codec).includes(effect.bitrate) && v.depth === undefined,
          'Choose a valid bitrate and omit depth for lossy audio.',
        );
      } else {
        check(
          v.bitrate === undefined && (effect.codec === 'pcm' || effect.depth !== 32),
          'Choose a valid bit depth and omit bitrate for lossless audio.',
        );
      }
      return effect;
    }
    case 'eq': {
      const { matchTrack, bands, ...settings } = v;
      check(
        matchTrack === undefined || (!bands && matchTrack !== s.activeRecording),
        'Choose another track for EQ matching and omit bands.',
      );
      if (bands)
        check(
          bands.every((b) => b.hz <= eqMaxHz(rate)),
          'EQ band exceeds the sample-rate limit.',
        );
      return {
        ...defaults.eq,
        ...settings,
        bands: matchTrack === undefined ? (bands ?? defaults.eq.bands) : matchEQ(source, recording(matchTrack).source),
      };
    }
    case 'mixing':
      check(!v.delay || Math.abs(v.delay) <= rate * 0.1, 'Maximum absolute delay is 100 ms.');
      break;
    case 'denoise': {
      const { learnSelection, ...settings } = v;
      check(
        !v.eq || v.eq.length === noiseBands(rate).length,
        'Use one reduction value per EQ band. Inspect effects for this sample rate.',
      );
      return {
        ...defaults.denoise,
        ...settings,
        ...(learnSelection && { profile: await learnNoise(source.audioBuffer, scope()) }),
      };
    }
    case 'dereverb': {
      const { learnSelection, ...settings } = v;
      return { ...defaults.dereverb, ...settings, ...(learnSelection && { scope: scope() }) };
    }
    case 'repair':
      check(s.selections.length, 'Select a region to repair.');
      break;
    case 'ambience':
      check(v.source !== s.activeRecording, 'Ambience requires a different source track.');
      recording(v.source);
      return { ...defaults.ambience, ...v, target: s.activeRecording };
    case 'image':
      return {
        ...defaults.image,
        advanced: !!v.bands,
        ...v,
        bands: v.bands ? crossovers(v.bands, rate) : defaultWidths(rate, v.width),
      };
    case 'coloration': {
      const d = defaults.coloration;
      const sat = { ...d.saturation, multi: !!v.saturation?.bands, ...v.saturation };
      return {
        ...d,
        ...v,
        saturation: {
          ...sat,
          bands: v.saturation?.bands ? crossovers(v.saturation.bands, rate) : colorBands(rate, sat),
        },
        overdrive: { ...d.overdrive, ...v.overdrive },
        exciter: { ...d.exciter, ...v.exciter },
        formant: { ...d.formant, ...v.formant },
      };
    }
    case 'pitch':
      if (v.line) validatePoints(v.line);
      break;
    case 'stretch': {
      if (v.pins) validatePoints(v.pins, true);
      if (v.curve) validatePoints(v.curve);
      check(!(v.pins && v.curve), 'Provide either pins or a curve.');
      const effect = { ...defaults.stretch, ...v, mode: v.mode ?? (v.curve ? 'curve' : 'interval') };
      check(effect.mode === 'curve' ? !v.pins : !v.curve, 'Automation must match stretch mode.');
      check(
        stretchFrames(effect, source.audioBuffer.length) * source.channels <= 2 ** 28,
        'Stretched audio is too large.',
      );
      return effect;
    }
    case 'phase':
      return { ...defaults.phase, ...v, auto: v.auto ?? !v.angles };
  }
  // The remaining recipes are flat, optional subsets of their exact tool defaults.
  return { ...defaults[v.kind], ...v } as Effect;
}
