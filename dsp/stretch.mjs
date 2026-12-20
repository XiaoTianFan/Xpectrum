import { readFile } from 'node:fs/promises';

// Exercise the same binaries as the editor in Node tests and benchmarks.
const modules = new Map();
export async function createStretch(scalar = false) {
  const name = scalar ? 'elastic-scalar' : 'elastic';
  if (!modules.has(name)) {
    const file = new URL(`../src/lib/dsp/${name}.wasm`, import.meta.url);
    modules.set(name, readFile(file).then(bytes => WebAssembly.compile(bytes)));
  }
  return new WebAssembly.Instance(await modules.get(name));
}
