// Keep the lazy module independent of the worker and its shared DSP code.
// Re-importing the worker entry from here can register a second message
// handler in WebKit, effectively discarding the initialized engine.
import layout from './weights/scnet.json';

export const bytes = layout.bytes;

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
export function pack(onnx: Uint8Array, output: Uint8Array) {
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
