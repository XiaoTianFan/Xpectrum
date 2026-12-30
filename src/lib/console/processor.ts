import { pulse, beatAt, timeAt, tempoIndex } from './tempo';
import { AutomationQueue } from './automationQueue';
import { pauseRequested, publishCursor } from './automationClock';
import { type Plan, type Revision, mergeChanges, AudioEditBuffers } from './graph';
import { Mixer, type Planes, type Bank, type MonitorRoute, type LiveInput } from './render';
import type { MeterPacket } from '../metering/feed';
import type { Probe } from './latency';
import type { PreparedParts } from './instrumentLoop';
import type { SamplePositions } from './sampleScope';
import type { MidiGesture } from './instrument';
import { RackScope, type RackReading, type RackTarget } from './rackMeter';

export type Take = {
  // Timeline samples, lead-in length, round-trip correction and punch
  // length use the same device clock as playback. 0 length runs to Stop.
  committed?: Uint32Array;
  origin: number;
  lead: number;
  correction: number;
  length: number;
  inputs: number[];
  backing: boolean;
  through?: MonitorRoute[];
};
export type Command =
  | { type: 'load'; bank: Bank; plan: Plan; prime?: number; controls?: SharedArrayBuffer }
  | { type: 'mix'; plan: Revision; additions?: Bank; drop?: number[] }
  | { type: 'midi'; track: string; event: MidiGesture; token?: number }
  | { type: 'sampleView'; track?: string }
  | { type: 'inspect'; target?: RackTarget }
  | { type: 'play'; frame: number; cursor?: Int32Array; serial?: number; prepared?: PreparedParts }
  | { type: 'resume'; serial?: number }
  | { type: 'seek'; frame: number; serial?: number; playing?: boolean }
  | { type: 'pause'; serial?: number }
  | { type: 'monitor'; level: number; inputs: number[] }
  | { type: 'volume'; level: number }
  | { type: 'calibrate'; probe: Probe; input: Float32Array; channel: number }
  | { type: 'tap'; channel: string; input?: number[]; port?: MessagePort; pool?: Planes[] }
  | { type: 'recycle'; block: Planes }
  | { type: 'take'; take: Take; pool: Planes[] }
  | { type: 'spare'; page: Planes }
  | { type: 'finish' };
export type Clock = {
  type: 'clock';
  serial: number;
  position: number;
  lap: number;
  contextFrame?: number;
  playing: boolean;
  elapsed: number;
  captured: number;
  peaks: Float32Array;
  input: Float32Array;
  channels: number;
  recordPeaks: Float32Array;
  liveNotes?: boolean;
  sample?: SamplePositions;
  scope?: RackReading;
};
export type Event =
  | Clock
  | { type: 'midi'; token: number; frame: number }
  | { type: 'loaded'; order: string[] }
  | { type: 'tap'; channel: string; block: Planes; end: boolean }
  | { type: 'meterGap' }
  | { type: 'page'; page?: Planes; length: number }
  | { type: 'end'; position: number; serial: number }
  | { type: 'finished'; warning: string }
  | { type: 'latency'; input: Float32Array }
  | { type: 'error'; message: string };

// Background tabs throttle timers and drawing. This clock and the recording
// writer advance exclusively on the audio thread, including loop wraps.
export class ConsoleProcessor {
  private readonly scope = new RackScope();
  mixer?: Mixer;
  private playing = false;
  private serial = 0;
  private position = 0;
  private cursor?: Int32Array;
  private controls?: AutomationQueue;
  private lap = 0;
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
  private editBuffers = new AudioEditBuffers();
  private meterPort?: MessagePort;
  private writing?: Planes;
  private meterGap = false;
  private meterCapacity = 4;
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
  private missingFrames = 0;
  private meterLength = 2048;
  private sample?: SamplePositions;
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
    if (cmd.type === 'load') this.controls = cmd.controls ? new AutomationQueue(cmd.controls) : undefined;
    else if (this.controls) {
      this.controls.drain(this.mixer, this.editBuffers);
      this.controls.barrier();
    }
    // Only the newest transport command can advance or finish the UI
    // timeline. A late end-of-stream reply must not cancel a newer seek.
    if ('serial' in cmd) this.serial = cmd.serial;
    switch (cmd.type) {
      case 'sampleView':
        this.sample = cmd.track ? { track: cmd.track, frames: new Int32Array(32) } : undefined;
        break;
      case 'inspect':
        this.scope.watch(cmd.target);
        if (this.mixer) this.scope.attach(this.mixer.nodes);
        break;
      case 'midi': {
        const channel = this.mixer?.nodes.get(cmd.track);
        const synth = channel?.synth;
        if (this.playing && synth) {
          if (cmd.event.type === 'on') channel.cycle?.interrupt(synth);
          synth.play(cmd.event, this.position);
          if (cmd.token !== undefined) this.emit({ type: 'midi', token: cmd.token, frame: this.position });
        }
        break;
      }
      case 'load':
      case 'mix': {
        const old = this.mixer?.channels;
        if (cmd.type === 'load') {
          this.editBuffers = new AudioEditBuffers();
          this.mixer = new Mixer(cmd.plan, cmd.bank);
          if (cmd.prime !== undefined) {
            // First use of the resampler, filters and automation can take
            // several deadlines in a cold worklet. Exercise just the DSP
            // before starting the output clock. Never capture or meter
            // these samples. Clear every delay, peak and envelope.
            const start = cmd.prime;
            for (let i = 0; i < 8; i++) this.mixer.process(start + i * 128, 128);
            this.mixer.update(cmd.plan, true);
          }
        } else if (this.mixer) {
          if (cmd.additions) for (const [id, planes] of cmd.additions) this.mixer.bank.set(id, planes);
          this.mixer.update(mergeChanges(this.mixer.plan, cmd.plan, this.editBuffers));
          if (cmd.drop) for (const id of cmd.drop) this.mixer.bank.delete(id);
        }
        if (!this.mixer) return;
        if (this.mixer.plan.tempo) tempoIndex(this.mixer.plan.tempo);
        this.mixer.loops(this.mixer.plan.loop && !this.capture);
        this.scope.attach(this.mixer.nodes);
        const next = this.mixer.channels;
        if (!old || next.length !== old.length || next.some((c, i) => old[i] !== c)) {
          this.peaks = new Float32Array(2 * next.length);
          this.emit({ type: 'loaded', order: next.map((c) => c.id) });
        }
        break;
      }
      case 'play':
        if (this.mixer && !this.capture) {
          // Replay starts at the latest requested settings, including
          // edits sent while the previous device clock was suspended.
          this.mixer.update(this.mixer.plan, true);
          this.mixer.loops(this.mixer.plan.loop, cmd.prepared);
          this.cursor = cmd.cursor;
          this.lap = 0;
          this.position = cmd.frame;
          this.elapsed = 0;
          this.playing = true;
        }
        break;
      case 'resume':
        if (this.mixer && !this.capture) {
          this.lap = 0;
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
          if (cmd.playing !== undefined) this.playing = cmd.playing;
          this.lap = 0;
          this.position = cmd.frame;
          this.flushTap();
          if (this.mixer) this.mixer.update(this.mixer.plan, true);
          this.tick();
        }
        break;
      case 'pause':
        if (!this.capture) {
          // Physical keys can be released while the device is suspended.
          // Drop only live voices. Sequenced notes keep their phase on resume.
          if (this.mixer)
            for (const node of this.mixer.nodes.values())
              node.synth?.play({ type: 'panic', id: '', pitch: 0, velocity: 0 });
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
      case 'tap': {
        this.meterPort?.close();
        this.meterPort = cmd.port;
        this.tap = cmd.channel;
        this.tapInput = cmd.input;
        this.tapIndex = 0;
        this.meterGap = false;
        this.writing = undefined;
        this.recycled = cmd.pool ?? [];
        this.meterLength = this.recycled[0]?.[0].length ?? 2048;
        if (this.tap && !this.recycled.length) {
          for (let i = 0; i < 4; i++)
            this.recycled.push([new Float32Array(this.meterLength), new Float32Array(this.meterLength)]);
        }
        this.meterCapacity = this.recycled.length;
        if (cmd.port)
          cmd.port.onmessage = ({ data }: MessageEvent<Planes>) => {
            if (this.meterPort === cmd.port) this.recycle(data);
          };
        break;
      }
      case 'recycle':
        this.recycle(cmd.block);
        break;
      case 'take':
        this.mixer?.loops(false);
        this.capture = cmd.take;
        this.live = cmd.take.through?.length
          ? { routes: cmd.take.through, input: [], offset: 0, gain: 0, change: 0 }
          : undefined;
        this.recordPeaks = new Float32Array(cmd.take.inputs.length);
        this.pool = cmd.pool;
        this.elapsed = this.written = this.captured = this.missed = this.missingFrames = 0;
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
    if (this.capture.committed) {
      Atomics.store(this.capture.committed, 0, this.captured);
      this.emit({ type: 'page', length: this.written });
    } else
      this.emit(
        { type: 'page', page, length: this.written },
        page.map((p) => p.buffer as ArrayBuffer),
      );
    this.written = 0;
  }

  private finish(warning = '') {
    if (!this.capture) return;
    if (this.capture.committed) Atomics.store(this.capture.committed, 0, this.captured);
    if (!warning && this.missingFrames)
      warning =
        'Input interrupted. ' +
        this.missingFrames +
        ' missing frames were filled with silence to keep the take in sync.';
    this.flush();
    this.flushTap(true);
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
      if (!input.length) this.missingFrames += available;
      i += available;
      this.written += available;
      this.captured += available;
      if (this.written === page[0].length) this.flush();
    }
    if (take.committed) Atomics.store(take.committed, 0, this.captured);
    if (this.missed >= this.rate) this.finish('The input stopped supplying samples. Check Audio I/O.');
  }

  private tick() {
    const sample = this.sample;
    if (sample) {
      const node = this.mixer?.nodes.get(sample.track);
      const voice = node?.synth;
      if (!voice || !this.playing || !('positions' in voice)) sample.frames[0] = -1;
      else if (node.cycle) node.cycle.positions(sample.frames, voice);
      else voice.positions(sample.frames);
    }
    let liveNotes = false;
    if (this.mixer) {
      const nodes = this.mixer.channels;
      for (let i = 0; i < nodes.length; i++) {
        if (!liveNotes && nodes[i].synth?.hasLiveNotes()) liveNotes = true;
        this.peaks[2 * i] = nodes[i].peakL;
        this.peaks[2 * i + 1] = nodes[i].peakR;
        nodes[i].peakL = nodes[i].peakR = 0;
      }
    }
    this.emit({
      type: 'clock',
      serial: this.serial,
      playing: this.playing,
      position: this.position,
      lap: this.lap,
      elapsed: this.elapsed,
      captured: this.captured,
      peaks: this.peaks,
      input: this.inputPeak,
      channels: this.channels,
      recordPeaks: this.recordPeaks,
      liveNotes,
      sample,
      scope: this.scope.read(),
    });
    this.inputPeak.fill(0);
    this.recordPeaks.fill(0);
    this.meterClock = 0;
  }

  private recycle(block: Planes) {
    if (this.recycled.length < this.meterCapacity && block[0]?.length === this.meterLength) this.recycled.push(block);
  }

  private deliver(block: Planes, end: boolean) {
    const transfer = [block[0].buffer as ArrayBuffer, block[1].buffer as ArrayBuffer];
    if (this.meterPort)
      this.meterPort.postMessage({ samples: block, rate: this.rate, end } satisfies MeterPacket, transfer);
    else this.emit({ type: 'tap', channel: this.tap, block, end }, transfer);
  }

  private sendTap(left: ArrayLike<number>, right: ArrayLike<number>, n: number, end = false) {
    for (let i = 0; i < n; ) {
      const pair = (this.writing ??= this.recycled.pop());
      if (!pair) {
        if (!this.meterGap) this.emit({ type: 'meterGap' });
        this.meterGap = true;
        return;
      }
      this.meterGap = false;
      const size = Math.min(n - i, this.meterLength - this.tapIndex);
      for (let j = 0; j < size; j++) {
        pair[0][this.tapIndex + j] = left[i + j];
        pair[1][this.tapIndex + j] = right[i + j];
      }
      this.tapIndex += size;
      i += size;
      if (this.tapIndex === this.meterLength) {
        this.writing = undefined;
        this.tapIndex = 0;
        this.deliver(pair, end && i === n);
      }
    }
  }

  private flushTap(end = false) {
    if (!this.tapIndex || !this.writing) return;
    const block = this.writing.map((plane) => plane.slice(0, this.tapIndex));
    this.tapIndex = 0;
    this.deliver(block, end);
  }

  private metronome(out: Planes, offset: number, n: number, time: number, plan: Plan, punch = 0) {
    const clock = pulse(plan),
      phase = punch ? beatAt(clock, punch / this.rate) : 0;
    const width = 0.034 * this.rate;
    const stop = time + n;
    // Align the count-in to the punch point, even in the middle of a ramp.
    let beat = Math.floor(beatAt(clock, time / this.rate) - phase);
    for (; ; beat++) {
      const frame = Math.round(timeAt(clock, beat + phase) * this.rate);
      if (frame >= stop) break;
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
    this.controls?.drain(this.mixer, this.editBuffers);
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
    // Only playback graphs have this cursor. Leave the host's zeroed
    // output untouched while the device is kept warm for a rapid replay.
    // A pause command sends its own final meter and position report.
    if (this.cursor && !this.capture && (!this.playing || pauseRequested(this.cursor, this.serial))) return;
    const cue = this.monitorGain;
    const slope = (this.monitor - cue) / n;
    this.monitorGain = this.monitor;
    const live = cue || this.monitor ? this.live : undefined;
    // Input activation is a handshake, independent of the display clock.
    const layoutChanged = input.length && this.channels !== input.length;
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
    const transportRunning = this.playing;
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
        if (!take && plan.loop && this.position >= plan.end) {
          this.position = plan.start;
          this.lap++;
        }
        if (!take && this.position >= plan.frames) {
          // A live trim or disabling the last picture can shorten the
          // arrangement under the playhead. Park both clocks at the new end.
          this.position = plan.frames;
          this.playing = false;
          this.flushTap(true);
          this.tick();
          this.emit({ type: 'end', position: this.position, serial: this.serial });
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
          if (tap)
            this.sendTap(tap.left, tap.right, count, !take && !plan.loop && this.position + count >= plan.frames);
        }
        // Count-in and monitor are never on the captured or printed bus.
        if (take && this.elapsed < take.lead) {
          const lead = Math.min(count, take.lead - this.elapsed);
          this.metronome(out, index, lead, this.position, plan, take.origin);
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
        this.flushTap(true);
        this.tick();
        this.emit({ type: 'end', position: this.position, serial: this.serial });
      }
    }
    for (let i = 0; i < n; i++) {
      this.volume += (this.target - this.volume) * this.smooth;
      out[0][i] *= this.volume;
      out[1][i] *= this.volume;
    }
    if (this.cursor && transportRunning) publishCursor(this.cursor, this.serial, this.position, this.lap);
    this.meterClock += n;
    if (layoutChanged || this.meterClock >= this.clockStep) this.tick();
  }
}
