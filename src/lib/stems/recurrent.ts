import offsets from './weights/umx.json';
import { preserveImage } from './coherence';
import { parts } from './mix';
import { BINS, nativeHop } from './segments';

// The same little-endian int8 tensors as in the pinned ONNX files are
// loaded directly into the SIMD engine. Fold constant normalisation into
// the gain and bias of each output row once, before processing the audio.
export type Kernel = {
  memory: WebAssembly.Memory;
  model(slot: number, bytes: number): number;
  input(length: number): number;
  refine(frames: number): void;
  umx(slot: number, frames: number): number;
  lite(hop: number, rate: number, channels: number): number;
  analyse(channels: number, gain: number): number;
  synthesise(channels: number, gain: number): number;
  resample(ratio: number, channels: number, start: number, offset: number, count: number): number;
};
export async function recurrentEngine(wasm: Uint8Array) {
  const module = await WebAssembly.compile(wasm as BufferSource);
  const instance = await WebAssembly.instantiate(module);
  return instance.exports as unknown as Kernel;
}

export function loadUnmix(engine: Kernel, slot: number, bytes: Uint8Array) {
  const table: Record<string, number[]> = offsets[parts[slot].toLowerCase()];
  const tensor = (name: string) => {
    const [offset, length] = table['m.' + name] ?? table['onnx::' + name];
    return bytes.subarray(offset, offset + length);
  };
  // ONNX byte strings need not be aligned.
  const floats = (key: string) => new Float32Array(tensor(key).slice().buffer);
  const bytesPerModel = 9015944;
  let cursor = engine.model(slot, bytesPerModel);
  const end = cursor + bytesPerModel;
  const heap = engine.memory.buffer;
  function vector(n: number) {
    const out = new Float32Array(heap, cursor, n);
    cursor += 4 * n;
    return out;
  }
  for (const key of ['input_mean', 'input_scale']) vector(1487).set(floats(key));
  const outGain = floats('output_scale'),
    outBias = floats('output_mean');
  function dense(index: number, name: string) {
    const bn = (s: string) => floats('bn' + index + '.' + s);
    const weights = tensor(name + '.q');
    const scales = floats(name + '.scale');
    const gamma = bn('weight'),
      beta = bn('bias'),
      mean = bn('running_mean'),
      variance = bn('running_var');
    const n = scales.length,
      k = weights.length / n;
    const gains = vector(n),
      bias = vector(n);
    const width = Math.ceil(k / 8) * 8;
    const packed = new Uint8Array(heap, cursor, n * width);
    for (let i = 0; i < n; i++) {
      const norm = gamma[i] / Math.sqrt(variance[i] + 1e-5);
      const factor = index === 3 ? outGain[i % BINS] : 1;
      gains[i] = norm * factor * scales[i];
      bias[i] = (beta[i] - norm * mean[i]) * factor + (index === 3 ? outBias[i % BINS] : 0);
      for (let j = 0; j < k; j++) packed[i * width + j] = weights[j * n + i];
    }
    cursor += packed.byteLength;
  }
  dense(1, 'MatMul_511');
  for (const block of [554, 597, 640]) {
    const b = floats('LSTM_' + block);
    for (const dir of [0, 1]) {
      // ONNX orders gates input/output/forget/cell. Use input/forget/
      // cell/output for both recurrent models and combine the two biases.
      for (const input of [true, false]) {
        const name = 'LSTM_' + (block + (input ? 1 : 2));
        const scale = floats(name + '.scale');
        const data = tensor(name + '.q');
        const gains = vector(1024),
          bias = vector(1024),
          width = input ? 512 : 256;
        for (const [g, gate] of [0, 2, 3, 1].entries()) {
          const src = dir * 1024 + gate * 256;
          for (let i = 0; i < 256; i++) {
            gains[g * 256 + i] = scale[src + i];
            const j = dir * 2048 + gate * 256 + i;
            bias[g * 256 + i] = input ? b[j] + b[j + 1024] : 0;
          }
          const dest = new Uint8Array(heap, cursor, width * 256);
          dest.set(data.subarray(src * width, (src + 256) * width));
          cursor += dest.byteLength;
        }
      }
    }
  }
  dense(2, 'MatMul_643');
  dense(3, 'MatMul_644');
  if (cursor !== end) throw Error('Unexpected Open-Unmix weights.');
}

export function predictUnmix(engine: Kernel, slots: number[], x: Float32Array, frames: number, done?: () => void) {
  const ptr = engine.input(x.length);
  new Float32Array(engine.memory.buffer, ptr, x.length).set(x);
  return slots.map((slot) => {
    const out = engine.umx(slot, frames);
    done?.();
    // Memory may grow during an inference. Never retain a stale view.
    return new Float32Array(engine.memory.buffer, out, x.length).slice();
  });
}

// The worker copies borrowed views into transferable pieces before the
// next call. Return owned channels to callers retaining them across calls.
export async function prepareLite(engine: Uint8Array, weights: Uint8Array, rate: number, borrow = false) {
  const kernel = await recurrentEngine(engine);
  const ptr = kernel.model(0, weights.byteLength);
  new Uint8Array(kernel.memory.buffer, ptr, weights.byteLength).set(weights);
  return (input: Float32Array[]) => {
    const length = input[0].length;
    const addr = kernel.input(input.length * length);
    const pcm = new Float32Array(kernel.memory.buffer, addr, input.length * length);
    for (let i = 0; i < input.length; i++) pcm.set(input[i], length * i);
    const result = kernel.lite(nativeHop(rate), rate, input.length);
    const stems = Array.from({ length: input.length * 3 }, (_, i) => {
      const plane = new Float32Array(kernel.memory.buffer, result + i * length * 4, length);
      return borrow ? plane : plane.slice();
    });
    return preserveImage(input, stems, rate);
  };
}

export type Acceleration = ReturnType<typeof acceleration>;
export type AudioKernel = Pick<Kernel, 'input' | 'resample' | 'memory'>;
export function audioBridge(engine: AudioKernel) {
  function write(planes: Float32Array[]) {
    const length = planes[0].length;
    const ptr = engine.input(length * planes.length);
    const buffer = new Float32Array(engine.memory.buffer, ptr, length * planes.length);
    planes.forEach((x, i) => buffer.set(x, i * length));
  }
  const read = (ptr: number, channels: number, n: number) =>
    Array.from({ length: channels }, (_, c) => new Float32Array(engine.memory.buffer, ptr + c * n * 4, n).slice());
  return {
    write,
    read,
    convert(planes: Float32Array[], ratio: number, start: number, offset: number, count: number) {
      write(planes);
      return read(engine.resample(ratio, planes.length, start, offset, count), planes.length, count);
    },
  };
}

export function acceleration(engine: Kernel) {
  const { write, read, convert } = audioBridge(engine);
  return {
    convert,
    spectrum(planes: Float32Array[], gain: number, count: number) {
      write(planes);
      const ptr = engine.analyse(planes.length, gain);
      return new Float32Array(engine.memory.buffer, ptr, 4 * count).slice();
    },
    refine(x: Float32Array, magnitudes: Float32Array[], frames: number) {
      const count = frames * BINS;
      // Six complex planes for three stereo estimates fit exactly into the
      // original mixture and four pairs of magnitudes. Bound the WASM
      // staging area to less than an existing activation block.
      const pairs = [...magnitudes, x.subarray(0, 2 * count), x.subarray(2 * count)];
      const rows = pairs.flatMap((z) => [z.subarray(0, count), z.subarray(count)]);
      const stride = frames * 128;
      for (let j = 0; j < count; j += stride) {
        const n = Math.min(stride, count - j);
        const ptr = engine.input(n * 12);
        const block = new Float32Array(engine.memory.buffer, ptr, n * 12);
        for (let i = 0; i < 12; i++) block.set(rows[i].subarray(j, j + n), i * n);
        engine.refine(frames);
        // An allocation inside refine can grow the heap.
        const output = new Float32Array(engine.memory.buffer, ptr, n * 12);
        for (let i = 0; i < 12; i++) rows[i].set(output.subarray(i * n, (i + 1) * n), j);
      }
      return pairs;
    },
    synthesise(spectrum: Float32Array[], channels: number, gain: number, length: number) {
      write(spectrum);
      return read(engine.synthesise(channels, gain), channels, length);
    },
  };
}
