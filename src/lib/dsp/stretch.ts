// Keep compiled code across gestures. A stage gets its own overlap and
// phase history, including when preview and Apply run on different threads.
let compiled: Promise<WebAssembly.Module> | undefined;

async function compile(file: URL) {
  const response = await fetch(file);
  if (!response.ok) throw Error('Unable to load the time-stretch engine. Check the connection and try again.');
  return WebAssembly.compile(await response.arrayBuffer());
}

export function compileStretch() {
  return (compiled ??= compile(new URL('./elastic.wasm', import.meta.url))
    .catch(() => compile(new URL('./elastic-scalar.wasm', import.meta.url)))
    .catch((error) => {
      compiled = undefined;
      throw error;
    }));
}

export async function createStretch() {
  return WebAssembly.instantiate(await compileStretch());
}
