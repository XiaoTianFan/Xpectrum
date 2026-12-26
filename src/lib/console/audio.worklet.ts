import { ConsoleProcessor } from './processor';
declare const currentFrame: number;
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: typeof AudioWorkletProcessor): void;

// Do not assume a 128-sample quantum. The same processor runs with the
// buffer size supplied by the host, and in deterministic clock tests.
class XpectrumConsole extends AudioWorkletProcessor {
  private quantum = 0;
  private readonly engine = new ConsoleProcessor(sampleRate, (e, transfer = []) => {
    if (e.type === 'clock' && typeof currentFrame === 'number') e.contextFrame = currentFrame + this.quantum;
    this.port.postMessage(e, transfer);
  });
  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      try {
        this.engine.command(data);
      } catch (e) {
        this.port.postMessage({ type: 'error', message: (e as Error).message });
      }
    };
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    this.quantum = outputs[0][0].length;
    this.engine.process(inputs[0] ?? [], outputs[0]);
    this.quantum = 0;
    return true;
  }
}
registerProcessor('xpectrum-console', XpectrumConsole);
