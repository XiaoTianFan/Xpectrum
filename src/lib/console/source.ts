// The realtime and print engines address the same immutable, native-rate
// PCM. A slab is eight Editor pages (one analysis tile). Only the boundary
// of a slab needs a split read. There is no worklet-to-UI refill deadline.
import { SLAB_SIZE } from '../dsp/pcm';
import { Consumer, type Ahead } from './ahead';
import type { Planes } from './render';

export const SLAB = SLAB_SIZE;
export type Source = { blocks: Planes[]; length: number; filter?: Filter; ahead?: Ahead };
export type Media = Planes | Source;

type Filter = {
  step: number;
  period: number;
  taps: number;
  phases: number;
  weights: Float32Array;
  simd?: Uint8Array;
};

// Kaiser window (beta 14.2). I0(beta) cancels when the row is normalized.
// Evaluate this on the control thread once per rate pair.
const beta = 14.2;
const polynomial = new Float64Array(29);
polynomial[0] = 1;
for (let i = 1; i < polynomial.length; i++) polynomial[i] = polynomial[i - 1] * (beta / (2 * i)) ** 2;
function windowAt(x: number) {
  const t = 1 - x * x;
  let v = 0;
  for (let i = polynomial.length - 1; i >= 0; i--) v = v * t + polynomial[i];
  return v;
}

// Use the exact rational phase cycle for standard rates. At unusual rates
// interpolate a bounded table instead of rounding the time of each sample.
const tables = new Map<string, Float32Array>();
let tableBytes = 0;
const maxTableBytes = 4 * 1024 ** 2;
export function makeFilter(input: number, output: number, simd?: Uint8Array): Filter {
  let a = input,
    b = output;
  while (b) [a, b] = [b, a % b];
  const step = input / a,
    period = output / a;
  const ratio = Math.max(1, step / period);
  const radius = Math.ceil(12 * ratio) * 8;
  const taps = 2 * radius;
  const exact = period <= 640;
  const phases = exact ? period : 1024;
  const cutoff = 0.952 / ratio;
  const rows = exact ? phases : phases + 1;
  const key = step + '/' + period;
  const existing = tables.get(key);
  const result = (weights: Float32Array) => ({
    step,
    period,
    taps,
    phases,
    weights,
    simd: exact && ratio <= 12 ? simd : undefined,
  });
  if (existing) return result(existing);
  const weights = new Float32Array(rows * taps);
  const h = new Float64Array(taps);
  for (let j = 0; j < rows; j++) {
    let total = 0;
    for (let k = 0; k < taps; k++) {
      const d = Math.PI * (k - radius + 1 - j / phases);
      const window = windowAt(d / (Math.PI * radius));
      total += h[k] = window * (d ? Math.sin(cutoff * d) / d : cutoff);
    }
    for (let k = 0; k < taps; k++) weights[j * taps + k] = h[k] / total;
  }
  if (weights.byteLength <= maxTableBytes) {
    while (tableBytes + weights.byteLength > maxTableBytes) {
      const oldest = tables.keys().next().value;
      tableBytes -= tables.get(oldest).byteLength;
      tables.delete(oldest);
    }
    tables.set(key, weights);
    tableBytes += weights.byteLength;
  }
  return result(weights);
}

type Accelerated = {
  memory: WebAssembly.Memory;
  input(): number;
  output(): number;
  filters(): number;
  convert(count: number, phase: number, step: number, period: number, taps: number): void;
};
let module: WebAssembly.Module | undefined;
function accelerate(filter: Filter, capacity: number) {
  if (!filter.simd || capacity > 2048) return;
  try {
    module ??= new WebAssembly.Module(filter.simd as Uint8Array<ArrayBuffer>);
    const kernel = new WebAssembly.Instance(module).exports as unknown as Accelerated;
    new Float32Array(kernel.memory.buffer, kernel.filters(), filter.weights.length).set(filter.weights);
    return kernel;
  } catch {
    // WebKit and locked-down hosts can permit WASM in a worker but not
    // an AudioWorklet. The scalar path uses the same phase and filter.
    return;
  }
}

// Preallocate once per distinct rate pair. Every voice is summed into the
// destination before another voice borrows the shared scratch buffers.
class Converter {
  private readonly kernel?: Accelerated;
  private readonly input: Float32Array;
  private readonly output: Float32Array;
  readonly left: Float32Array;
  readonly right: Float32Array;
  constructor(
    private readonly filter: Filter,
    capacity: number,
  ) {
    const { step, period, taps } = filter;
    const count = Math.ceil((capacity * step) / period) + taps;
    const k = (this.kernel = accelerate(filter, capacity));
    this.input = k ? new Float32Array(k.memory.buffer, k.input(), count) : new Float32Array(count);
    this.output = k ? new Float32Array(k.memory.buffer, k.output(), capacity) : new Float32Array(capacity);
    this.left = new Float32Array(capacity);
    this.right = this.output;
  }

  get mode() {
    return this.kernel ? 2 : 1;
  }
  private convert(count: number, phase: number) {
    const { step, period, taps, phases, weights } = this.filter;
    if (this.kernel) {
      this.kernel.convert(count, phase, step, period, taps);
      return;
    }
    let index = 0;
    for (let i = 0; i < count; i++) {
      const row = phases === period ? phase : (phase * phases) / period;
      const h = Math.floor(row) * taps,
        mix = row - Math.floor(row);
      let sum = 0;
      if (mix) {
        for (let j = 0; j < taps; j++)
          sum += this.input[index + j] * (weights[h + j] + mix * (weights[h + taps + j] - weights[h + j]));
      } else {
        for (let j = 0; j < taps; j++) sum += this.input[index + j] * weights[h + j];
      }
      this.output[i] = sum;
      phase += step;
      index += Math.floor(phase / period);
      phase %= period;
    }
  }

  read(source: Source, start: number, count: number, stereo: boolean) {
    const { step, period, taps } = this.filter;
    const phase = (start * step) % period;
    const first = Math.floor((start * step) / period) - taps / 2 + 1;
    const size = Math.floor((phase + (count - 1) * step) / period) + taps;
    const end = Math.min(source.length, first + size);
    const input = this.input;
    if (first < 0) input.fill(0, 0, -first);
    if (end - first < size) input.fill(0, end - first, size);
    for (let c = 0; c < (stereo ? 2 : 1); c++) {
      for (let at = Math.max(0, first); at < end; ) {
        const block = Math.floor(at / SLAB);
        const plane = source.blocks[block][c];
        const stop = Math.min(end, (block + 1) * SLAB);
        for (; at < stop; at++) input[at - first] = plane[at - block * SLAB];
      }
      this.convert(count, phase);
      if (!c && stereo) {
        for (let i = 0; i < count; i++) this.left[i] = this.output[i];
      }
    }
  }
}

// The mixer's steady-state read returns a frame count, never a new view.
export class Reader {
  left: Float32Array;
  right: Float32Array;
  offset = 0;
  private readonly source?: Source;
  private readonly converter?: Converter;
  private readonly stereo: boolean;
  private readonly consumer?: Consumer;
  get mode() {
    return this.converter.mode;
  }
  constructor(media: Media, converters: Map<Filter, Converter>, capacity: number) {
    if (Array.isArray(media)) {
      this.left = media[0];
      this.right = media[1] ?? this.left;
    } else {
      this.source = media;
      const f = media.filter;
      if (f) {
        this.converter = converters.get(f) ?? new Converter(f, capacity);
        converters.set(f, this.converter);
        this.stereo = media.blocks.find(Boolean).length > 1;
        this.left = this.stereo ? this.converter.left : this.converter.right;
        this.right = this.converter.right;
        if (media.ahead) this.consumer = new Consumer(media.ahead, this.mode);
      }
    }
  }

  read(start: number, count: number, limit = start + count) {
    if (this.converter) {
      if (this.consumer?.read(start, count, limit, this.left, this.right)) return count;
      this.converter.read(this.source, start, count, this.stereo);
    } else if (this.source) {
      const block = this.source.blocks[Math.floor(start / SLAB)];
      this.left = block[0];
      this.right = block[1] ?? this.left;
      this.offset = start % SLAB;
      return Math.min(count, SLAB - this.offset);
    } else this.offset = start;
    return count;
  }
}

export class Readers {
  private readers = new WeakMap<Media, Reader>();
  private converters = new Map<Filter, Converter>();
  constructor(private readonly capacity: number) {}
  get(media: Media) {
    if (!media) throw new Error('A clip has no prepared audio.');
    let reader = this.readers.get(media);
    if (!reader) {
      reader = new Reader(media, this.converters, this.capacity);
      this.readers.set(media, reader);
    }
    return reader;
  }
}
