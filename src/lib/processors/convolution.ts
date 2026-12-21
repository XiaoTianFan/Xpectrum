import { fft, inverseFft } from '../fft';

// Real even (EQ), odd (Hilbert), and causal impulses can filter two
// independent streams in a single complex transform. A plan is consumed
// synchronously before another plan reuses the worker's scratch memory.
export type Convolution = ((
  impulse: Float64Array,
  odd?: boolean | 'causal',
) => {
  re: Float64Array;
  im: Float64Array;
  run(): void;
}) & {
  // A second simultaneous plan needs private transform scratch.
  independent?(): Convolution;
  split?(
    d: number,
    weights: Float64Array,
  ): {
    down(x: Float32Array): Float32Array;
    add(x: Float32Array, low: Float32Array): void;
  };
};

export const portableConvolution: Convolution = (impulse, odd = false) => {
  const n = impulse.length,
    imag = new Float64Array(n);
  fft(impulse, imag);
  const w = odd ? imag : impulse;
  const re = new Float64Array(n),
    im = new Float64Array(n);
  return {
    re,
    im,
    run() {
      fft(re, im);
      if (odd === 'causal') {
        for (let j = 0; j < n; j++) {
          const x = re[j],
            y = im[j];
          re[j] = x * impulse[j] - y * imag[j];
          im[j] = y * impulse[j] + x * imag[j];
        }
      } else if (odd) {
        for (let j = 0; j < n; j++) {
          const x = re[j];
          re[j] = -im[j] * w[j];
          im[j] = x * w[j];
        }
      } else
        for (let j = 0; j < n; j++) {
          re[j] *= w[j];
          im[j] *= w[j];
        }
      inverseFft(re, im);
    },
  };
};

type Exports = {
  memory: WebAssembly.Memory;
  allocate(n: number, complex: number): number;
  prepare(odd: number): void;
  run(odd: number): void;
  source(): number;
  weights(): number;
  target(): number;
  up(d: number, count: number): void;
  down(d: number, count: number): void;
};
export function simdConvolution(instance: WebAssembly.Instance, module?: WebAssembly.Module): Convolution {
  const api = instance.exports as unknown as Exports;
  const plan: Convolution = (impulse, odd = false) => {
    const n = impulse.length;
    if (n > 262144) return portableConvolution(impulse, odd);
    const mode = odd === 'causal' ? 2 : Number(odd);
    const offset = api.allocate(n, Number(mode === 2));
    const re = new Float64Array(api.memory.buffer, offset, n);
    const im = new Float64Array(api.memory.buffer, offset + n * 8, n);
    re.set(impulse);
    api.prepare(mode);
    return { re, im, run: () => api.run(mode) };
  };
  let other: Convolution;
  if (module) plan.independent = () => (other ??= simdConvolution(new WebAssembly.Instance(module)));
  plan.split = (d, w) => {
    const max = 32768 / d;
    new Float64Array(api.memory.buffer, api.weights(), w.length).set(w);
    // Planning the two transforms between down and add can grow the
    // memory. Acquire new views for each stage.
    const input = () => new Float64Array(api.memory.buffer, api.source(), 32768 + w.length);
    const output = () => new Float64Array(api.memory.buffer, api.target(), 32768);
    return {
      down(x) {
        const src = input(),
          dst = output();
        const y = new Float32Array(Math.ceil(x.length / d) + 32);
        for (let j = 0; j < y.length; j += max) {
          const count = Math.min(max, y.length - j),
            start = j * d - w.length;
          const pad = Math.max(0, -start),
            a = Math.max(0, start),
            b = Math.min(x.length, start + count * d + w.length);
          src.fill(0, 0, pad);
          src.set(x.subarray(a, b), pad);
          src.fill(0, b - start, count * d + w.length);
          api.down(d, count);
          y.set(dst.subarray(0, count), j);
        }
        return y;
      },
      add(x, y) {
        const src = input(),
          dst = output();
        for (let j = 0; j * d < x.length; j += max) {
          const count = Math.min(max, Math.ceil(x.length / d) - j);
          src.set(y.subarray(j, j + count + 32));
          api.up(d, count);
          for (let i = 0, n = Math.min(count * d, x.length - j * d); i < n; i++) x[j * d + i] += dst[i];
        }
      },
    };
  };
  return plan;
}
export async function loadConvolution() {
  try {
    const response = await fetch(new URL('../dsp/convolution.wasm', import.meta.url));
    const { instance, module } = await WebAssembly.instantiate(await response.arrayBuffer());
    return simdConvolution(instance, module);
  } catch {
    return portableConvolution;
  }
}
