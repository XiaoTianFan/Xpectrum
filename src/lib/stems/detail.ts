import { calibration, silence } from './network';
import { audioBridge, type AudioKernel } from './recurrent';
import { HOP, MODEL_RATE } from './segments';
import { preserveImage } from './coherence';

interface DetailEngine extends AudioKernel {
  model(bytes: number): number;
  sc_analyse(channels: number, mean: number, gain: number): number;
  sc_synthesise(channels: number, gain: number): number;
  sc_step(step: number): number;
}

export async function detail(engine: Uint8Array, weights: Uint8Array, step: (fraction: number) => void) {
  const [{ instance }, { pack, bytes }] = await Promise.all([
    WebAssembly.instantiate(engine as BufferSource),
    import('./scnetWeights'),
  ]);
  const kernel = instance.exports as unknown as DetailEngine;
  const dest = kernel.model(bytes);
  pack(weights, new Uint8Array(kernel.memory.buffer, dest, bytes));
  const dsp = audioBridge(kernel);
  async function run(planes: Float32Array[]) {
    const length = 191 * HOP;
    if (planes.length < 1 || planes.length > 2 || planes.some((x) => x.length !== length))
      throw Error('Unexpected SCNet dimensions.');
    const { mean, gain, silent } = calibration(planes, false);
    if (silent) return silence(planes);
    dsp.write(planes);
    kernel.sc_analyse(planes.length, mean, gain);
    // 3 encoders, 3 cycles × 6 operations, 3 decoders. Leave one step
    // for reconstruction and the final rate conversion.
    for (let i = 0; i < 24; i++) {
      kernel.sc_step(i);
      step((i + 1) / 25);
    }
    const result = kernel.sc_synthesise(planes.length, gain);
    return preserveImage(planes, dsp.read(result, 3 * planes.length, length), MODEL_RATE);
  }
  return { dsp, run };
}
