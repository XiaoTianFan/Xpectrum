import { type Plan, type Revision, mergeChanges } from './graph';
import { Mixer, type Planes, type Bank, type MonitorRoute, type LiveInput } from './render';
import type { Probe } from './latency';

export type Take = {
  // Timeline samples, lead-in length, round-trip correction and punch
  // length use the same device clock as playback. 0 length runs to Stop.
  origin: number;
  lead: number;
  correction: number;
  length: number;
  inputs: number[];
  backing: boolean;
  through?: MonitorRoute[];
};
export type Command =
  | { type: 'load'; bank: Bank; plan: Plan }
  | { type: 'mix'; plan: Revision; additions?: Bank }
  | { type: 'play'; frame: number }
  | { type: 'resume' }
  | { type: 'seek'; frame: number }
  | { type: 'pause' }
  | { type: 'monitor'; level: number; inputs: number[] }
  | { type: 'volume'; level: number }
  | { type: 'calibrate'; probe: Probe; input: Float32Array; channel: number }
  | { type: 'tap'; channel: string; input?: number[] }
  | { type: 'recycle'; block: Planes }
  | { type: 'take'; take: Take; pool: Planes[] }
  | { type: 'spare'; page: Planes }
  | { type: 'finish' };
export type Clock = {
  type: 'clock';
  position: number;
  playing: boolean;
  elapsed: number;
  captured: number;
  peaks: Float32Array;
  input: Float32Array;
  channels: number;
  recordPeaks: Float32Array;
};
export type Event =
  | Clock
  | { type: 'loaded'; order: string[] }
  | { type: 'tap'; channel: string; block: Planes }
  | { type: 'page'; page: Planes; length: number }
  | { type: 'end'; position: number }
  | { type: 'finished'; warning: string }
  | { type: 'latency'; input: Float32Array }
  | { type: 'error'; message: string };

// Background tabs throttle timers and drawing. This clock and the recording
// writer advance exclusively on the audio thread, including loop wraps.
export class ConsoleProcessor {
  mixer?: Mixer;
  private playing = false;
  private position = 0;
  private elapsed = 0;
  private monitor = 0;
  private monitorGain = 0;
  private live?: LiveInput;
  private listen = [0];
  private volume = 1;
  private target = 1;
  private tap = '';
  private tapInput?: number[];
  private tapIndex = 0;
  private recycled: Planes[] = [];
  private inputPeak = new Float32Array(2);
  private recordPeaks = new Float32Array(0);
  private channels = 0;
  private meterClock = 0;
  private peaks = new Float32Array(0);
  private capture?: Take;
  private calibration?: Extract<Command, { type: 'calibrate' }>;
  private calibrationFrame = 0;
  private pool: Planes[] = [];
  private written = 0;
  private captured = 0;
  private missed = 0;
  private readonly meterLength = 2048;
  private readonly clockStep: number;
  private readonly smooth: number;

  constructor(
    readonly rate: number,
    readonly emit: (e: Event, transfer?: Transferable[]) => void,
  ) {
    this.clockStep = Math.round(rate / 35);
    this.smooth = 1 - Math.exp(-1 / (rate * 0.003));
  }

  command(cmd: Command) {
    switch (cmd.type) {
      case 'load':
      case 'mix': {
        const old = this.mixer?.channels;
        if (cmd.type === 'load') this.mixer = new Mixer(cmd.plan, cmd.bank);
        else if (this.mixer) {
          if (cmd.additions) for (const [id, planes] of cmd.additions) this.mixer.bank.set(id, planes);
          this.mixer.update(mergeChanges(this.mixer.plan, cmd.plan));
        }
        if (!this.mixer) return;
        const next = this.mixer.channels;
        if (!old || next.length !== old.length || next.some((c, i) => old[i] !== c)) {
          this.peaks = new Float32Array(2 * next.length);
          this.emit({ type: 'loaded', order: next.map((c) => c.id) });
        }
        break;
      }
      case 'play':
        if (this.mixer && !this.capture) {
          if (this.elapsed) this.mixer.update(this.mixer.plan, true);
          this.position = cmd.frame;
          this.elapsed = 0;
          this.playing = true;
        }
        break;
      case 'resume':
        if (this.mixer && !this.capture) {
          // A regular pause retains the exact frame and every effects
          // buffer, even between two UI clock reports.
          const plan = this.mixer.plan;
          if (
            this.position >= plan.frames ||
            (plan.loop && (this.position < plan.start || this.position >= plan.end))
          ) {
            this.position = plan.loop ? plan.start : 0;
            this.mixer.update(plan, true);
          }
          this.playing = true;
        }
        break;
      case 'seek':
        if (!this.capture) {
          this.position = cmd.frame;
          this.flushTap();
          if (this.mixer) this.mixer.update(this.mixer.plan, true);
          this.tick();
        }
        break;
      case 'pause':
        if (!this.capture) {
          this.playing = false;
          this.flushTap();
          this.tick();
        }
        break;
      case 'monitor':
        this.monitor = cmd.level;
        this.listen = cmd.inputs;
        break;
      case 'volume':
        this.target = cmd.level;
        if (!this.playing) this.volume = cmd.level;
        break;
      case 'calibrate':
        if (this.playing || this.capture || this.monitor)
          throw new Error('Stop recording and disable monitoring before calibration.');
        this.calibration = cmd;
        this.calibrationFrame = 0;
        break;
      case 'tap':
        this.tap = cmd.channel;
        this.tapInput = cmd.input;
        this.tapIndex = 0;
        if (this.tap && !this.recycled.length) {
          for (let i = 0; i < 4; i++)
            this.recycled.push([new Float32Array(this.meterLength), new Float32Array(this.meterLength)]);
        }
        break;
      case 'recycle':
        // Keep a partially written block at the top of the stack.
        if (this.recycled.length < 5 && cmd.block[0]?.length === this.meterLength) this.recycled.unshift(cmd.block);
        break;
      case 'take':
        this.capture = cmd.take;
        this.live = cmd.take.through?.length
          ? { routes: cmd.take.through, input: [], offset: 0, gain: 0, change: 0 }
          : undefined;
        this.recordPeaks = new Float32Array(cmd.take.inputs.length);
        this.pool = cmd.pool;
        this.elapsed = this.written = this.captured = this.missed = 0;
        this.position = cmd.take.origin - cmd.take.lead;
        this.playing = true;
        break;
      case 'spare':
        if (this.capture) this.pool.unshift(cmd.page);
        break;
      case 'finish':
        this.finish();
        break;
    }
  }

  private flush() {
    if (!this.written) return;
    const page = this.pool.pop();
    this.emit(
      { type: 'page', page, length: this.written },
      page.map((p) => p.buffer as ArrayBuffer),
    );
    this.written = 0;
  }

  private finish(warning = '') {
    if (!this.capture) return;
    this.flush();
    this.flushTap();
    this.capture = undefined;
    this.monitor = this.monitorGain = 0;
    this.live = undefined;
    this.playing = false;
    this.pool = [];
    this.tick();
    this.emit({ type: 'finished', warning });
  }

  private captureBlock(input: Planes, n: number, take: Take) {
    const first = take.lead + take.correction;
    const last = take.length ? first + take.length : Infinity;
    const start = Math.max(0, first - this.elapsed);
    const stop = Math.min(n, last - this.elapsed);
    if (!input.length) this.missed += n;
    else this.missed = 0;
    for (let i = start; i < stop; ) {
      const page = this.pool[this.pool.length - 1];
      if (!page) {
        this.finish(
          'Recording stopped because the browser could not store audio fast enough. The captured audio was kept.',
        );
        return;
      }
      const available = Math.min(page[0].length - this.written, stop - i);
      for (let j = 0; j < take.inputs.length; j++) {
        const samples = input[take.inputs[j]];
        if (!samples && input.length) {
          this.finish('The requested input channel disappeared. Check Audio I/O.');
          return;
        }
        if (samples) {
          let peak = this.recordPeaks[j];
          for (let k = 0; k < available; k++) {
            const sample = samples[i + k];
            page[j][this.written + k] = sample;
            peak = Math.max(peak, Math.abs(sample));
          }
          this.recordPeaks[j] = peak;
        }
      }
      i += available;
      this.written += available;
      this.captured += available;
      if (this.written === page[0].length) this.flush();
    }
    if (this.missed >= this.rate) this.finish('The input stopped supplying samples. Check Audio I/O.');
  }

  private tick() {
    if (this.mixer) {
      const nodes = this.mixer.channels;
      for (let i = 0; i < nodes.length; i++) {
        this.peaks[2 * i] = nodes[i].peakL;
        this.peaks[2 * i + 1] = nodes[i].peakR;
        nodes[i].peakL = nodes[i].peakR = 0;
      }
    }
    this.emit({
      type: 'clock',
      playing: this.playing,
      position: this.position,
      elapsed: this.elapsed,
      captured: this.captured,
      peaks: this.peaks,
      input: this.inputPeak,
      channels: this.channels,
      recordPeaks: this.recordPeaks,
    });
    this.inputPeak.fill(0);
    this.recordPeaks.fill(0);
    this.meterClock = 0;
  }

  private sendTap(left: ArrayLike<number>, right: ArrayLike<number>, n: number) {
    for (let i = 0; i < n; ) {
      if (!this.recycled.length) return;
      const pair = this.recycled[this.recycled.length - 1];
      const size = Math.min(n - i, this.meterLength - this.tapIndex);
      for (let j = 0; j < size; j++) {
        pair[0][this.tapIndex + j] = left[i + j];
        pair[1][this.tapIndex + j] = right[i + j];
      }
      this.tapIndex += size;
      i += size;
      if (this.tapIndex === this.meterLength) {
        this.recycled.pop();
        this.tapIndex = 0;
        this.emit({ type: 'tap', channel: this.tap, block: pair }, [
          pair[0].buffer as ArrayBuffer,
          pair[1].buffer as ArrayBuffer,
        ]);
      }
    }
  }

  private flushTap() {
    if (!this.tapIndex || !this.recycled.length) return;
    const pair = this.recycled[this.recycled.length - 1];
    const block = pair.map((plane) => plane.slice(0, this.tapIndex));
    this.tapIndex = 0;
    this.emit(
      { type: 'tap', channel: this.tap, block },
      block.map((plane) => plane.buffer),
    );
  }

  private metronome(out: Planes, offset: number, n: number, time: number, plan: Plan) {
    const interval = (this.rate * 60) / plan.bpm;
    const width = 0.034 * this.rate;
    const stop = time + n;
    let beat = Math.floor(time / interval);
    for (; Math.round(beat * interval) < stop; beat++) {
      const frame = Math.round(beat * interval);
      const freq = ((beat % plan.beats === 0 ? 1700 : 1100) * 2 * Math.PI) / this.rate;
      for (let j = Math.max(frame, time); j < Math.min(frame + width, stop); j++) {
        const x = j - frame;
        const value = 0.22 * Math.sin(x * freq) * Math.exp((-7 * x) / width);
        out[0][offset + j - time] += value;
        out[1][offset + j - time] += value;
      }
    }
  }

  process(input: Planes, out: Planes) {
    const n = out[0].length;
    const test = this.calibration;
    if (test) {
      const { signal, frames, lead, period } = test.probe;
      const source = input[test.channel];
      for (let j = 0; j < n && this.calibrationFrame < frames; j++, this.calibrationFrame++) {
        const k = (this.calibrationFrame - lead) % period;
        if (k >= 0 && k < signal.length) out[0][j] = signal[k];
        test.input[this.calibrationFrame] = source ? source[j] : 0;
      }
      if (this.calibrationFrame === frames) {
        this.calibration = undefined;
        this.emit({ type: 'latency', input: test.input }, [test.input.buffer as ArrayBuffer]);
      }
      return;
    }
    const cue = this.monitorGain;
    const slope = (this.monitor - cue) / n;
    this.monitorGain = this.monitor;
    const live = cue || this.monitor ? this.live : undefined;
    if (input.length) {
      this.channels = input.length;
      const a = input[this.listen[0]],
        b = input[this.listen[1] ?? this.listen[0]];
      if (a && b)
        for (let i = 0; i < n; i++) {
          this.inputPeak[0] = Math.max(this.inputPeak[0], Math.abs(a[i]));
          this.inputPeak[1] = Math.max(this.inputPeak[1], Math.abs(b[i]));
          if (!live && (cue || this.monitor)) {
            const gain = cue + (i + 1) * slope;
            out[0][i] = a[i] * gain;
            out[1][i] = b[i] * gain;
          }
        }
    }
    const take = this.capture;
    if (take && this.tapInput) {
      const left = input[this.tapInput[0]],
        right = input[this.tapInput[1]] ?? left;
      if (left && right) this.sendTap(left, right, n);
    }
    if (take) this.captureBlock(input, n, take);
    if (this.playing && this.mixer) {
      const engine = this.mixer,
        plan = engine.plan;
      let index = 0;
      while (index < n) {
        if (!take && plan.loop && this.position >= plan.end) this.position = plan.start;
        if (!take && this.position >= plan.frames) {
          this.playing = false;
          this.flushTap();
          this.tick();
          this.emit({ type: 'end', position: this.position });
          break;
        }
        const limit = take ? Infinity : plan.loop ? plan.end : plan.frames;
        const count = Math.min(engine.capacity, n - index, limit - this.position);
        if (count <= 0) break;
        if (!take || take.backing) {
          if (live) {
            live.input = input;
            live.offset = index;
            live.gain = cue + index * slope;
            live.change = slope;
          }
          engine.process(this.position, count, live);
          const master = engine.master;
          for (let i = 0; i < count; i++) {
            out[0][index + i] += master.left[i];
            out[1][index + i] += master.right[i];
          }
          const tap = !this.tapInput && this.tap && engine.nodes.get(this.tap);
          if (tap) this.sendTap(tap.left, tap.right, count);
        }
        // Count-in and monitor are never on the captured or printed bus.
        if (take && this.elapsed < take.lead) {
          const lead = Math.min(count, take.lead - this.elapsed);
          this.metronome(out, index, lead, this.elapsed - take.lead, plan);
          if (plan.click && take.backing && lead < count)
            this.metronome(out, index + lead, count - lead, this.position + lead, plan);
        } else if (plan.click && (!take || take.backing)) this.metronome(out, index, count, this.position, plan);
        index += count;
        this.position += count;
        this.elapsed += count;
      }
      if (take?.length && this.elapsed >= take.lead + take.correction + take.length) this.finish();
      else if (!take && this.playing && !plan.loop && this.position >= plan.frames) {
        this.playing = false;
        this.flushTap();
        this.tick();
        this.emit({ type: 'end', position: this.position });
      }
    }
    for (let i = 0; i < n; i++) {
      this.volume += (this.target - this.volume) * this.smooth;
      out[0][i] *= this.volume;
      out[1][i] *= this.volume;
    }
    this.meterClock += n;
    if (this.meterClock >= this.clockStep) this.tick();
  }
}
