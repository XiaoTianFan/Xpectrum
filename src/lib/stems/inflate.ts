// SCNet is one gzip stream split across two files. Avoid a JS pull stream
// at the split. Some WebKit versions expose streams that never finish.
export async function inflate(files: ArrayBuffer[], compat = false) {
  if (!compat && typeof DecompressionStream === 'function') {
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    try {
      const input = new Blob(files).stream();
      const out = input.pipeThrough(new DecompressionStream('gzip'), { signal: controller.signal });
      const buffer = await Promise.race([
        new Response(out).arrayBuffer(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 6000);
        }),
      ]);
      if (buffer) return new Uint8Array(buffer);
      controller.abort();
    } catch {
      /* Fall through to the portable decoder. */
    } finally {
      clearTimeout(timer);
    }
  }
  const { gunzipSync } = await import('fflate');
  return gunzipSync(new Uint8Array(files.length === 1 ? files[0] : await new Blob(files).arrayBuffer()));
}
