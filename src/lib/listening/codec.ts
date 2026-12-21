import type { Lossy } from './stream';

const codecUrls = {
  aac: new URL('./aac.wasm', import.meta.url),
  mp3: new URL('./mp3.wasm', import.meta.url),
  vorbis: new URL('./vorbis.wasm', import.meta.url),
  opus: new URL('./opus.wasm', import.meta.url),
  converter: new URL('../dsp/delivery.wasm', import.meta.url),
};
type Key = Lossy | 'converter';
const modules = new Map<Key, Promise<WebAssembly.Module>>();
export function engine(key: Key) {
  const known = modules.get(key);
  if (known) return known;
  const name = key === 'converter' ? 'Sample rate converter' : key.toUpperCase() + ' codec';
  const task = fetch(codecUrls[key])
    .then(async (res) => {
      if (!res.ok) throw Error(name + ' unavailable. Reconnect and try again.');
      return WebAssembly.compile(await res.arrayBuffer());
    })
    .catch((err) => {
      modules.delete(key);
      if (err instanceof WebAssembly.CompileError) throw Error(name + ' needs a browser with WebAssembly SIMD.');
      throw Error(name + ' could not load. Check the connection and try again.');
    });
  modules.set(key, task);
  return task;
}

type Reactor = {
  memory: WebAssembly.Memory;
  _initialize: () => void;
  start: (rate: number, channels: number, kbps: number) => number;
  push: (n: number) => number;
  input: (c: number) => number;
  output: (c: number) => number;
  payload: () => number;
};

// The reactors process internal packets only. No host files, clocks,
// environment, console or network access. All WASI calls are optional.
export function codecEngine(module: WebAssembly.Module, rate: number, channels: number, bitrate: number) {
  const unsupported = () => 52; // ENOSYS
  const badFile = () => 8; // BADF ends the libc pre-opened directory scan.
  const wasm = new WebAssembly.Instance(module, {
    wasi_snapshot_preview1: {
      proc_exit: () => {
        throw Error('The codec stopped unexpectedly.');
      },
      environ_get: unsupported,
      environ_sizes_get: unsupported,
      clock_time_get: unsupported,
      fd_close: badFile,
      fd_fdstat_get: badFile,
      fd_fdstat_set_flags: badFile,
      fd_prestat_get: badFile,
      fd_prestat_dir_name: badFile,
      fd_read: badFile,
      fd_seek: badFile,
      fd_write: badFile,
      path_open: badFile,
      poll_oneoff: unsupported,
    },
  }).exports as unknown as Reactor;
  wasm._initialize();
  const frame = wasm.start(rate, channels, bitrate);
  if (frame <= 0) throw Error('Unsupported bitrate and sample rate. Try another quality tier.');
  const reads = Array.from({ length: channels }, (_, c) => wasm.input(c));
  const writes = reads.map((_, c) => wasm.output(c));
  return {
    frame,
    payload: wasm.payload,
    // The callback consumes the borrowed view before the next packet.
    push(pcm: Float32Array[], from: number, n: number) {
      if (n)
        for (let c = 0; c < channels; c++)
          new Float32Array(wasm.memory.buffer, reads[c], n).set(pcm[c].subarray(from, from + n));
      const count = wasm.push(n);
      if (count < 0) throw Error('Audio packet failed to round-trip. Try another codec or bitrate.');
      return writes.map((p) => new Float32Array(wasm.memory.buffer, p, count));
    },
  };
}

type Converter = {
  memory: WebAssembly.Memory;
  input: (n: number) => number;
  convert: (source: number, target: number, channels: number, start: number, offset: number, n: number) => number;
};
export function converter(module: WebAssembly.Module) {
  const bank = new WebAssembly.Instance(module).exports as unknown as Converter;
  return (data: Float32Array[], src: number, dst: number, first: number, offset: number, count: number) => {
    const len = data[0].length;
    const address = bank.input(data.length * len);
    const input = new Float32Array(bank.memory.buffer, address, len * data.length);
    data.forEach((x, c) => input.set(x, c * len));
    const output = bank.convert(src, dst, data.length, first, offset, count);
    return data.map((_, c) => new Float32Array(bank.memory.buffer, output + c * count * 4, count));
  };
}
