import { allGroups, features as definitions, ids, dimensions, type Result, type Options } from '../lib/analysis/model';
import { run } from '../lib/analysis/run';
import { filename, prepare, type DownloadOptions } from '../lib/analysis/prepare';
import { sessionFor } from '../lib/analysis/session';
import { trackLevels } from '../lib/analysis/measureLevels';
import { levelScan } from '../lib/analysis/trackLevel';
import { meters as instruments, meterIds, maxHz, MIN_HZ } from '../lib/metering/catalog';
import { controls, defaults } from '../lib/metering/settings';
import { frequencyScale } from '../lib/metering/frequency';
import { TruePeak } from '../lib/metering/truePeak';
import { Analyzer, type Readings } from '../lib/metering/analyzer';
import { PAGE_SIZE, type PcmAudio } from '../lib/dsp/pcm';
import { yieldToBrowser } from '../lib/dsp/yield';
import { checkChannel, interval } from './media';
import { resolve } from './session';
import { check, type Job } from './jobs';
import type { Args } from './catalog';
import { save } from './resources';

const cached = new WeakMap<PcmAudio, Result>();
const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : null);

export function features() {
  return {
    features: ids.map((id) => ({
      id,
      label: definitions[id][0],
      unit: definitions[id][2],
      dimensions: dimensions(id),
    })),
    meters: meterIds.map((id) => ({ id, description: instruments[id].description, settings: controls[id] })),
  };
}

export async function analyze(args: Args<'analyze'>, job: Job) {
  const { audio, info } = resolve(args);
  const pcm = audio.audioBuffer;
  const { input, stepMs, gate, sensitivity, tempoRange, tempoWindow, features, start, limit } = args;
  checkChannel(pcm, input);
  check(start < audio.duration, 'Start exceeds recording duration.');
  const options: Options = { groups: allGroups, input, stepMs, gate, sensitivity, tempoRange, tempoWindow };
  const key = JSON.stringify(options);
  // Never overwrite the human editor's chosen analysis settings or overlays.
  let result = [sessionFor(pcm).getState().result, cached.get(pcm)].find((r) => r && JSON.stringify(r.options) === key);
  const reused = !!result;
  if (!result) {
    result = await run(pcm, options, job.signal, job.update);
    job.signal.throwIfAborted();
    cached.set(pcm, result);
    if (result.sourceLevel) trackLevels.set(pcm, result.sourceLevel);
  }
  const { frames, hop, rate, summary, series } = result;
  const first = Math.min(frames, Math.ceil((start * rate) / hop - 1e-8));
  const end = Math.min(first + limit, frames);
  const data: Record<string, number[] | number[][]> = {};
  for (const id of features) {
    const n = dimensions(id);
    if (!series[id]) continue;
    data[id] =
      n === 1
        ? Array.from(series[id].subarray(first, end))
        : Array.from({ length: end - first }, (_, i) =>
            Array.from(series[id].subarray((i + first) * n, (i + first + 1) * n)),
          );
  }
  let resource;
  if (args.download) {
    const config: DownloadOptions = {
      name: 'analysis',
      formats: [args.download],
      dataset: features.length ? 'timeline' : 'summary',
      timeline: features,
      summary: Object.keys(summary),
      unit: 'seconds',
      settings: true,
    };
    const blob = await prepare(result, config, job.signal);
    job.signal.throwIfAborted();
    resource = save(blob, filename(config));
  }
  return {
    ...info,
    summary,
    reused,
    analysisFrames: frames,
    stepSeconds: hop / rate,
    onsetCount: result.attacks.length,
    ...(features.length && {
      series: data,
      times: Array.from({ length: end - first }, (_, i) => ((first + i) * hop) / rate),
      nextStart: end < frames ? (end * hop) / rate : null,
    }),
    resource,
  };
}

export async function measure(args: Args<'measure'>, job: Job) {
  const { audio, info } = resolve(args);
  const pcm = audio.audioBuffer;
  return { ...info, ...(await measurePcm(pcm, args, job)) };
}
export async function measurePcm(pcm: PcmAudio, args: { start: number; end?: number }, job: Job, offset = 0) {
  const { first, last, count, start, end } = interval(pcm, args);
  const scan = levelScan(pcm.sampleRate);
  const channels = pcm.planes.map(() => ({
    meter: new TruePeak(),
    peak: 0,
    energy: 0,
    over: 0,
    tp: -Infinity,
    sum: 0,
  }));
  let cross = 0;
  let next = performance.now() + 10;
  for (let i = first; i < last; i += PAGE_SIZE) {
    job.signal.throwIfAborted();
    const n = Math.min(PAGE_SIZE, last - i);
    const planes = channels.map((_, c) => pcm.read(c, i, n));
    scan.push(planes);
    for (const [c, state] of channels.entries()) {
      const x = planes[c];
      state.tp = state.meter.push(x, n / pcm.sampleRate, i + n === last).hold;
      for (let j = 0; j < n; j++) {
        const value = x[j];
        state.energy += value * value;
        state.sum += value;
        if (Math.abs(value) > state.peak) state.peak = Math.abs(value);
        if (Math.abs(value) > 1) state.over++;
        if (c === 1) cross += value * planes[0][j];
      }
    }
    if (performance.now() > next) {
      job.update((i + n - first) / count);
      await yieldToBrowser();
      next = performance.now() + 10;
    }
  }
  const reading = scan.finish();
  if (first === 0 && last === pcm.length) trackLevels.set(pcm, reading);
  const denom = channels.length > 1 ? Math.sqrt(channels[0].energy * channels[1].energy) : 0;
  return {
    start: start + offset,
    end: end + offset,
    integratedLufs: reading.lufs,
    samplePeakDbfs: reading.peakDb,
    truePeakDbtp: Math.max(...channels.map((c) => c.tp)),
    correlation: denom ? cross / denom : null,
    readings: channels.map((c, channel) => ({
      channel,
      samplePeakDbfs: db(c.peak),
      truePeakDbtp: c.tp,
      rmsDbfs: db(Math.sqrt(c.energy / count)),
      dc: c.sum / count,
      overSamples: c.over,
    })),
  };
}

export async function meters(args: Args<'meters'>, job: Job) {
  const { audio, info } = resolve(args);
  return { ...info, ...(await meterPcm(audio.audioBuffer, args, job)) };
}
export async function meterPcm(
  pcm: PcmAudio,
  args: Pick<Args<'meters'>, 'start' | 'end' | 'settings' | 'meters'>,
  job: Job,
) {
  const { first, last, count, start, end } = interval(pcm, args);
  const settings = structuredClone(defaults);
  for (const id of meterIds) Object.assign(settings[id], args.settings?.[id]);
  check(!settings.spectrum.high || settings.spectrum.low < settings.spectrum.high, 'Invalid spectrum bounds.');
  const meter = new Analyzer(pcm.sampleRate, settings);
  const readings: Partial<Readings> = {};
  let next = performance.now() + 10;
  const block = Math.max(256, Math.round(pcm.sampleRate / 30));
  for (let i = first; i < last; i += block) {
    job.signal.throwIfAborted();
    const n = Math.min(block, last - i);
    const frame = meter.process(
      pcm.planes.map((_, c) => pcm.read(c, i, n)),
      args.meters,
      i + n === last,
    );
    Object.assign(readings, Object.fromEntries(Object.entries(frame).filter(([, v]) => v !== undefined)));
    if (performance.now() > next) {
      job.update((i + n - first) / count);
      await yieldToBrowser();
      next = performance.now() + 10;
    }
  }
  const axis = frequencyScale(pcm.sampleRate, settings.spectrum);
  const bandHz = (n: number) =>
    Array.from({ length: n + 1 }, (_, i) => MIN_HZ * (maxHz(pcm.sampleRate) / MIN_HZ) ** (i / n));
  return {
    start,
    end,
    readings,
    spectrumHz:
      readings.spectrum &&
      Array.from(readings.spectrum, (_, i) => axis.frequency((i + 0.5) / readings.spectrum.length)),
    spreadEdgesHz: readings.spread && bandHz(readings.spread.length),
    correlationEdgesHz: readings.bandCorrelation && bandHz(readings.bandCorrelation.length),
  };
}
