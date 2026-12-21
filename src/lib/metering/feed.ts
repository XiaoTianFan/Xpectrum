import { AnalysisGroup } from './analysisGroup';
import type { Readings } from './analyzer';
import type { Request } from './analyzer.worker';

export type MeterPacket = { samples: Float32Array[]; rate: number; end: boolean };
export type SettingsMessage = Pick<Request, 'id' | 'generation' | 'settings' | 'enabled' | 'resets'> & {
  kind: 'configure';
  port?: MessagePort;
  background?: boolean;
};
export type FeedCommand = SettingsMessage | { kind: 'received' } | { kind: 'close' };
export type Snapshot = { kind: 'snapshot'; id: number; generation: number; readings: Readings };

// One worklet-to-worker path. Buffer recycling and every measurement
// continue if the UI thread is busy drawing or the tab is throttled.
// Only the most recent unread display snapshot is kept.
export class MeterFeed {
  private analyzer?: AnalysisGroup;
  private port?: MessagePort;
  private config?: SettingsMessage;
  private pending?: Snapshot;
  private waiting = false;
  private end = false;
  constructor(private emit: (message: Snapshot) => void) {}

  command(cmd: FeedCommand) {
    if (cmd.kind === 'received') {
      this.waiting = false;
      this.publish();
      return;
    }
    if (cmd.kind === 'close' || cmd.port) {
      this.port?.close();
      this.port = undefined;
    }
    if (cmd.kind === 'close') {
      // AudioContext release is independent of the meter session. A
      // stopped graph may expire or be rebuilt for an overdub. Keep the
      // running integrators until a source change or explicit reset.
      this.end = true;
      this.publish();
      return;
    }
    if (!this.config || cmd.generation !== this.config.generation) {
      this.pending = undefined;
      this.analyzer = new AnalysisGroup(cmd.settings);
    } else if (this.config.resets?.length) {
      cmd.resets = [...new Set([...this.config.resets, ...(cmd.resets ?? [])])];
    }
    this.config = cmd;
    // A paused session may not produce another packet after switching
    // from Console to Meters. Deliver the last accumulated reading now.
    this.publish();
    if (cmd.port) {
      const port = (this.port = cmd.port);
      port.onmessage = ({ data }: MessageEvent<MeterPacket>) => {
        if (port !== this.port) return;
        const { samples, rate, end } = data;
        const state = this.config;
        if (state.enabled.length) {
          const readings = this.analyzer.analyze({ ...state, samples, rate, end });
          state.settings = undefined;
          state.resets = undefined;
          this.pending = { kind: 'snapshot', id: state.id, generation: state.generation, readings };
          this.end = end;
        }
        port.postMessage(
          samples,
          samples.map((p) => p.buffer as ArrayBuffer),
        );
        this.publish();
      };
    }
  }
  private publish() {
    if (this.waiting || !this.pending || (this.config.background && !this.end)) return;
    this.waiting = true;
    this.emit(this.pending);
    this.pending = undefined;
  }
}
