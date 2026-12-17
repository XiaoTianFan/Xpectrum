import { Analyzer, type Readings } from './analyzer';
import type { Request, Response } from './analyzer.worker';
import type { MeterId } from './catalog';
import type { PcmAudio } from '../dsp/pcm';

type Release = (samples: Float32Array[]) => void;
type Listener = (readings: Readings | null) => void;
const MAX_PENDING = 6;

export class MeterEngine {
  private worker?: Worker;
  private fallback?: Analyzer;
  private onPage = false;
  private generation = 0;
  private sequence = 0;
  private pending = new Map<number, Release>();
  private recycled: Float32Array[][] = [];
  private listeners = new Set<Listener>();
  private last: Readings | null = null;
  private nextSample?: number;
  private backlog?: { pcm: PcmAudio; start: number; end: number };
  private enabled: MeterId[] = [];

  observe(callback: Listener) {
    this.listeners.add(callback);
    callback(this.last);
    return () => { this.listeners.delete(callback); };
  }

  configure(enabled: MeterId[]) {
    this.enabled = enabled;
    if (!enabled.length) this.backlog = undefined;
    if (enabled.length && !this.worker && !this.onPage) this.start();
  }

  private publish(readings: Readings | null) {
    this.last = readings;
    for (const listener of this.listeners) listener(readings);
  }

  private start() {
    try {
      this.worker = new Worker(new URL('./analyzer.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<Response>) => {
        this.pending.get(data.id)?.(data.samples);
        this.pending.delete(data.id);
        if (data.generation === this.generation) this.publish(data.readings);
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
    // Transferred blocks are gone if a worker dies. Tell a live producer
    // to replace its empty slots so capture can continue.
    for (const release of this.pending.values()) release([]);
    this.pending.clear();
  }

  reset() {
    this.generation++;
    this.nextSample = undefined;
    this.backlog = undefined;
    this.fallback = undefined;
    this.publish(null);
  }

  dispose() {
    this.worker?.terminate();
    this.worker = undefined;
    this.pending.clear();
    this.recycled.length = 0;
    this.listeners.clear();
    this.reset();
  }

  play(pcm: PcmAudio, start: number, end: number) {
    if (!this.enabled.length || start >= end) return;
    if (this.nextSample !== undefined && start !== this.nextSample) this.reset();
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
      const block = 128 * Math.ceil(Math.round(pcm.sampleRate / 25) / 128);
      const to = Math.min(start + block, end);
      if (to === end) this.backlog = undefined;
      else this.backlog.start = to;
      const free = this.recycled.pop();
      const samples = pcm.planes.map((_, c) => pcm.read(c, start, to - start, free?.[c]));
      this.accept(samples, pcm.sampleRate, result => {
        if (result.length && this.recycled.length < 4) this.recycled.push(result);
      }, to === pcm.length);
    }
  }

  accept(samples: Float32Array[], rate: number, release: Release, end = false) {
    if (!this.enabled.length || this.pending.size >= MAX_PENDING) {
      release(samples);
      return;
    }
    if (this.worker) {
      const id = ++this.sequence;
      this.pending.set(id, release);
      try {
        this.worker.postMessage({ id, generation: this.generation, enabled: this.enabled, samples, rate, end } satisfies Request,
          samples.map(s => s.buffer) as ArrayBuffer[]);
        return;
      } catch {
        this.pending.delete(id);
        this.useFallback();
      }
    }
    if (this.fallback?.rate !== rate) this.fallback = new Analyzer(rate);
    this.publish(this.fallback.process(samples, this.enabled, end));
    release(samples);
  }
}
