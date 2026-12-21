import type { FeedCommand, Snapshot } from './feed';
import type { Readings } from './analyzer';
import { AnalysisGroup } from './analysisGroup';
import { comparisonBlock, recycledPlanes, type Comparison, type ComparisonBlock } from './comparison';
import type { Request, Response } from './analyzer.worker';
import type { MeterId } from './catalog';
import { defaults, needsFreshSamples, type Settings } from './settings';
import { PlaybackLoop, type PlaybackSource } from '../dsp/playbackLoop';

type Release = (samples: Float32Array[]) => void;
type Listener = (readings: Readings | null) => void;
const MAX_PENDING = 6;

export class MeterEngine {
  private worker?: Worker;
  private fallback?: AnalysisGroup;
  private feedFailed?: () => void;
  private background = false;
  private comparison?: Comparison;
  private switching = false;
  private previewSeconds = 0;
  private onPage = false;
  private generation = 0;
  private sequence = 0;
  private pending = new Map<number, Release>();
  private recycled: Float32Array[][] = [];
  private listeners = new Map<Listener, MeterId | undefined>();
  private last: Readings | null = null;
  private frozen?: { frame: Readings | null; cleared: Set<MeterId> };
  private lastSequence = 0;
  private invalidThrough = new Map<MeterId, number>();
  private deferred = new Map<MeterId, number>();
  private resets = new Set<MeterId>();
  private settingsChanged = true;
  private nextSample?: number;
  private source?: PlaybackSource;
  private backlog?: { pcm: PlaybackSource; start: number; end: number };
  private enabled: MeterId[] = [];

  constructor(private settings: Settings = defaults) {}

  // Freeze only presentation. Keep consuming the worker queue, including
  // live capture and session statistics. The fallback reuses typed arrays.
  setFrozen(enabled: boolean) {
    if (!!this.frozen === enabled) return;
    this.frozen = enabled ? {
      frame: structuredClone(this.last), cleared: new Set(this.invalidThrough.keys()),
    } : undefined;
    for (const [listener, id] of this.listeners) if (id) listener(this.visible(id));
  }

  private visible(id?: MeterId) {
    if (this.frozen && id) return this.frozen.cleared.has(id) ? null : this.frozen.frame;
    return this.invalidThrough.has(id) ? null : this.last;
  }

  observe(callback: Listener, id?: MeterId) {
    this.listeners.set(callback, id);
    callback(this.visible(id));
    return () => { this.listeners.delete(callback); };
  }

  setSettings(id: MeterId, settings: Settings) {
    const fresh = needsFreshSamples(id, this.settings, settings);
    this.settings = settings;
    this.settingsChanged = true;
    if (this.previewSeconds) this.refreshPreview(id);
    else if (fresh) this.resetMeter(id);
    else this.updateFeed();
  }

  configure(enabled: MeterId[], background = false) {
    this.background = background;
    const added = this.previewSeconds && enabled.some(id => !this.enabled.includes(id));
    this.enabled = enabled;
    if (!enabled.length) {
      this.backlog = undefined;
      this.finishDeferred(Infinity);
    }
    if (enabled.length && !this.worker && !this.onPage) this.start();
    if (added) this.refreshPreview();
    this.updateFeed();
  }

  // The returned port goes to the audio thread. Older hosts can use
  // accept() with the same bounded pool if MessagePort transfer fails.
  openFeed(failed: () => void) {
    if (!this.worker || typeof MessageChannel === 'undefined') return;
    const { port1, port2 } = new MessageChannel();
    try {
      this.feedFailed = failed;
      this.updateFeed(port1);
      return { port: port2, close: () => {
        if (this.feedFailed !== failed) return;
        this.feedFailed = undefined;
        this.worker?.postMessage({ kind: 'close' } satisfies FeedCommand);
      }};
    } catch {
      this.feedFailed = undefined;
      port1.close();
      port2.close();
    }
  }

  private updateFeed(port?: MessagePort) {
    if (!this.feedFailed || !this.worker) return;
    const cmd: FeedCommand = {
      kind: 'configure', port, id: ++this.sequence, generation: this.generation,
      enabled: this.enabled, settings: this.settings, background: this.background,
      resets: this.resets.size ? [...this.resets] : undefined,
    };
    this.worker.postMessage(cmd, port ? [port] : []);
    this.resets.clear();
  }

  private publish(readings: Readings | null, sequence = this.sequence) {
    if (sequence < this.lastSequence) return;
    this.lastSequence = sequence;
    this.last = readings;
    for (const [id, cutoff] of this.invalidThrough) {
      if (sequence > cutoff) this.invalidThrough.delete(id);
    }
    for (const [listener, id] of this.listeners) {
      if ((!id || !this.frozen) && !this.invalidThrough.has(id)) listener(readings);
    }
  }

  private start() {
    try {
      this.worker = new Worker(new URL('./analyzer.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<Response | Snapshot>) => {
        if ('kind' in data) {
          this.worker?.postMessage({ kind: 'received' } satisfies FeedCommand);
          // A final display snapshot can arrive after the device closes.
          // Source generation and sequence still reject stale readings.
          if (data.generation === this.generation) this.publish(data.readings, data.id);
          return;
        }
        this.pending.get(data.id)?.(data.samples);
        this.pending.delete(data.id);
        if (data.generation === this.generation) this.publish(data.readings, data.id);
        this.drain();
      };
      this.worker.onerror = this.worker.onmessageerror = () => {
        this.useFallback();
        this.drain();
      };
    } catch {
      this.useFallback();
    }
  }

  private useFallback() {
    this.worker?.terminate();
    this.worker = undefined;
    this.onPage = true;
    const failed = this.feedFailed;
    this.feedFailed = undefined;
    failed?.();
    // Transferred blocks are gone if a worker dies. Tell a live producer
    // to replace its empty slots so capture can continue.
    for (const release of this.pending.values()) release([]);
    this.pending.clear();
  }

  setComparison(comparison?: Comparison) {
    const previous = this.comparison;
    this.comparison = comparison;
    if (previous && comparison && !this.backlog && !this.previewSeconds) {
      const before = [previous.primary, ...previous.references];
      const after = [comparison.primary, ...comparison.references];
      if (before.length === after.length && after.every(track =>
        before.some(old => track.label === old.label && track.audio === old.audio && track.offset === old.offset))) {
        // The analysis worker keys its filters by recording. Auditioning an
        // already visible layer does not start a new loudness session.
        this.switching = previous.primary.audio !== comparison.primary.audio;
        return;
      }
    }
    this.recycled.length = 0;
    this.reset();
  }

  reset() {
    this.generation++;
    this.previewSeconds = 0;
    this.switching = false;
    this.settingsChanged = true;
    this.resets.clear();
    this.invalidThrough.clear();
    this.deferred.clear();
    this.nextSample = undefined;
    this.source = undefined;
    this.backlog = undefined;
    this.fallback = undefined;
    this.publish(null);
    this.updateFeed();
  }

  // Clear the selected display now, including while paused. Other listeners
  // still receive every in-flight reply. Apply the DSP reset at the next
  // audio boundary, after any queued, already-played file samples.
  resetMeter(id: MeterId) {
    this.frozen?.cleared.add(id);
    this.invalidThrough.set(id, this.backlog ? Infinity : this.sequence);
    if (this.backlog) this.deferred.set(id, this.backlog.end);
    else this.resets.add(id);
    this.updateFeed();
    for (const [listener, meter] of this.listeners) if (meter === id) listener(null);
  }

  private finishDeferred(to: number) {
    for (const [id, boundary] of this.deferred) {
      if (to < boundary) continue;
      this.deferred.delete(id);
      this.invalidThrough.set(id, this.sequence);
      this.resets.add(id);
    }
  }

  dispose() {
    this.feedFailed = undefined;
    this.frozen = undefined;
    this.comparison = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    this.pending.clear();
    this.recycled.length = 0;
    this.listeners.clear();
    this.reset();
  }

  // Recompute the same paused window when an instrument is added or its
  // settings change. This is a disposable preview, never a playback session.
  private refreshPreview(changed?: MeterId) {
    const { source, nextSample, previewSeconds } = this;
    if (!source || nextSample === undefined || !previewSeconds || !this.enabled.length) return;
    const cleared = [...this.invalidThrough.keys()].filter(id => id !== changed);
    this.reset();
    // Explicitly cleared neighbors stay blank until a new seek or playback.
    for (const id of cleared) this.invalidThrough.set(id, Infinity);
    this.play(source, nextSample - Math.round(previewSeconds * source.sampleRate), nextSample);
    this.previewSeconds = previewSeconds;
  }

  // A new overlay set has no readings yet. Let a paused listener inspect
  // the short-term window up to the cursor without playing the recording.
  // A normal pause keeps the actual readings, including integrated loudness.
  previewComparison(pcm: PlaybackSource, sample: number) {
    if (!this.comparison || !this.enabled.length) return 0;
    const changedMonitor = this.source !== pcm && ((pcm instanceof PlaybackLoop && pcm.mode) ||
      (this.source instanceof PlaybackLoop && this.source.mode));
    if (this.source && !changedMonitor && this.nextSample !== undefined) {
      const at = this.source instanceof PlaybackLoop ? this.source.sampleAt(this.nextSample) : this.nextSample;
      const tolerance = 1 / Math.min(pcm.sampleRate, this.source.sampleRate);
      if (Math.abs(sample / pcm.sampleRate - at / this.source.sampleRate) <= tolerance) return this.previewSeconds;
    }
    this.reset();
    // Follow the selected intervals backwards for at most one pass.
    const loop = pcm instanceof PlaybackLoop && pcm.repeat;
    const end = pcm instanceof PlaybackLoop
      ? loop ? pcm.period + pcm.offsetAt(sample) : sample === pcm.sampleAt(pcm.length) ? pcm.length : pcm.offsetAt(sample)
      : sample;
    const frames = Math.min(loop ? pcm.period : end, pcm.sampleRate * 3);
    if (frames <= 0) return 0;
    this.play(pcm, end - frames, end);
    this.previewSeconds = frames / pcm.sampleRate;
    return this.previewSeconds;
  }

  play(pcm: PlaybackSource, start: number, end: number) {
    if (!this.enabled.length || start >= end) return;
    // Never count the paused preview toward measurements during playback.
    if (this.previewSeconds) this.reset();
    // A resumed worklet starts in the current cycle. Preserve cumulative
    // readings if it restarts on precisely the sample that follows Pause.
    if (pcm === this.source && pcm instanceof PlaybackLoop && pcm.repeat && this.nextSample > start &&
        (this.nextSample - start) % pcm.period === 0) {
      end += this.nextSample - start;
      start = this.nextSample;
    }
    if (this.nextSample !== undefined && (start !== this.nextSample || pcm !== this.source)) {
      const at = (source: PlaybackSource, offset: number) =>
        (source instanceof PlaybackLoop ? source.sampleAt(offset) : offset) / source.sampleRate;
      const sameTime = this.switching && this.source &&
        Math.abs(at(this.source, this.nextSample) - at(pcm, start)) <= 1 / Math.min(this.source.sampleRate, pcm.sampleRate);
      if (!sameTime) this.reset();
    }
    this.switching = false;
    this.source = pcm;
    this.nextSample = end;
    if (this.backlog) this.backlog.end = end;
    else this.backlog = { pcm, start, end };
    this.drain();
  }

  // Position events can arrive in bursts when a mobile tab resumes. Retain a
  // single pair of indices into immutable PCM so loudness never skips a burst
  // and the number of buffers in flight remains bounded.
  private drain() {
    while (this.backlog && this.pending.size < MAX_PENDING) {
      const { pcm, start, end } = this.backlog;
      // At 2× a single worklet tick carries ~80 ms of source audio. Send all
      // layers in one request rather than queuing two FFTs and two complete
      // chart snapshots for the same paint. A normal 1× tick is still 40 ms.
      const block = 128 * Math.ceil(Math.round(pcm.sampleRate / 25) / 128) * (this.comparison ? 2 : 1);
      let to = Math.min(start + block, end);
      for (const boundary of this.deferred.values()) to = Math.min(to, boundary);
      if (to === end) this.backlog = undefined;
      else this.backlog.start = to;
      const free = this.recycled.pop();
      const samples = pcm.planes.map((_, c) => pcm.read(c, start, to - start, free?.[c]));
      const comparison = this.comparison && comparisonBlock(this.comparison, pcm, start, to, free);
      this.accept(samples, pcm.sampleRate, result => {
        if (result.length && this.recycled.length < 4) this.recycled.push(result);
      }, to === pcm.length, comparison);
      this.finishDeferred(to);
    }
  }

  accept(samples: Float32Array[], rate: number, release: Release, end = false, comparison?: ComparisonBlock) {
    this.dispatch(samples, rate, release, end, comparison, false);
  }

  // Only used when direct MessagePort transfer is unavailable. The
  // audio thread owns a bounded pool, so it already limits outstanding
  // packets. A second six-packet cap here would discard buffered audio.
  acceptPooled(samples: Float32Array[], rate: number, release: Release, end: boolean) {
    this.dispatch(samples, rate, release, end, undefined, true);
  }

  private dispatch(samples: Float32Array[], rate: number, release: Release, end: boolean,
    comparison: ComparisonBlock | undefined, pooled: boolean) {
    if (!this.enabled.length || (!pooled && this.pending.size >= MAX_PENDING)) {
      release(samples);
      return;
    }
    const id = ++this.sequence;
    const settings = this.settingsChanged ? this.settings : undefined;
    const resets = this.resets.size ? [...this.resets] : undefined;
    this.settingsChanged = false;
    this.resets.clear();
    const request: Request = { id, generation: this.generation, enabled: this.enabled, samples, rate, end, settings, resets, comparison };
    const planes = recycledPlanes(samples, comparison);
    if (this.worker) {
      this.pending.set(id, release);
      try {
        this.worker.postMessage(request, planes.map(s => s.buffer) as ArrayBuffer[]);
        return;
      } catch {
        this.pending.delete(id);
        this.useFallback();
      }
    }
    this.fallback ??= new AnalysisGroup(this.settings);
    this.publish(this.fallback.analyze(request));
    release(planes);
  }
}
