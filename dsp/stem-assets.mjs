import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';

// This 15 MB runtime is fetched only inside the separator worker. Compress
// at build time because large binary assets may bypass CDN compression.
export function stemAssets() {
  let dev = false;
  const runtime = 'onnxruntime-web/ort-wasm-simd-threaded.wasm';
  return {
    name: 'stem-runtime',
    configResolved(config) {
      dev = config.command === 'serve';
    },
    resolveId(id) {
      if (id === 'virtual:stem-runtime') return '\0stem-runtime';
    },
    load(id) {
      if (id !== '\0stem-runtime') return;
      if (dev) return `export { default } from '${runtime}?url';`;
      const data = readFileSync(createRequire(import.meta.url).resolve(runtime));
      const ref = this.emitFile({
        type: 'asset',
        name: 'stem-runtime.wasm.bin',
        source: gzipSync(data, { level: 9 }),
      });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
  };
}
