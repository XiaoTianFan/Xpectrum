import layout from './weights/scnet.json';
import { calibration, silence } from './network';
import { audioBridge, type AudioKernel } from './recurrent';
import { HOP, MODEL_RATE } from './segments';
import { preserveImage } from './coherence';

// Do not import values from the worker entry in this lazy chunk. WebKit
// can evaluate that entry twice and replace the worker's message handler.
interface DetailEngine extends AudioKernel {
  model(bytes: number): number;
  sc_analyse(channels: number, mean: number, gain: number): number;
  sc_synthesise(channels: number, gain: number): number;
  sc_step(step: number): number;
}

// Some small convolution tensors are stored in half precision. Older
// browsers lack Float16Array. All parameters in the pinned model are finite.
function half(bits: number) {
  const sign = bits & 32768 ? -1 : 1;
  const exponent = (bits >> 10) & 31;
  const mantissa = (bits & 1023) + (exponent ? 1024 : 0);
  return sign * mantissa * 2 ** (Math.max(exponent, 1) - 25);
}

// Gather directly into the WASM heap. The generated layout contains only
// tensor byte ranges and axis strides. File contents can never specify
// operations, pointers or allocations.
function pack(onnx: Uint8Array, output: Uint8Array) {
  const src = new DataView(onnx.buffer, onnx.byteOffset, onnx.byteLength);
  const dest = new DataView(output.buffer, output.byteOffset, output.byteLength);
  let p = 0;
  for (const row of layout.ops) {
    const [kind, start, ...args] = row as [string, number, ...number[]];
    switch (kind) {
      case 'skip':
        p += start; // The new allocation is already zeroed.
        break;
      case 'type':
        dest.setFloat32(p, start, true);
        p += 4;
        break;
      case 'copy': {
        const [length] = args;
        output.set(onnx.subarray(start, start + length), p);
        p += length;
        break;
      }
      case 'sum': {
        const [other, length] = args;
        for (let j = 0; j < length; j++) {
          dest.setFloat32(p, src.getFloat32(start + j * 4, true) + src.getFloat32(other + j * 4, true), true);
          p += 4;
        }
        break;
      }
      case 'permute': {
        const [width, a, b, c, d, sa, sb, sc, sd] = args;
        for (let i = 0; i < a; i++)
          for (let j = 0; j < b; j++)
            for (let k = 0; k < c; k++) {
              let offset = start + sa * i + sb * j + sc * k;
              for (let t = 0; t < d; t++, offset += sd) {
                if (width === 1) output[p++] = onnx[offset];
                else {
                  const value = width === 2 ? half(src.getUint16(offset, true)) : src.getFloat32(offset, true);
                  dest.setFloat32(p, value, true);
                  p += 4;
                }
              }
            }
        break;
      }
      default:
        throw Error('Unknown model layout.');
    }
  }
  if (p !== layout.bytes) throw Error('Unexpected SCNet weights.');
}

export async function detail(engine: Uint8Array, weights: Uint8Array, step: (fraction: number) => void) {
  const { instance } = await WebAssembly.instantiate(engine as BufferSource);
  const kernel = instance.exports as unknown as DetailEngine;
  const dest = kernel.model(layout.bytes);
  pack(weights, new Uint8Array(kernel.memory.buffer, dest, layout.bytes));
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
