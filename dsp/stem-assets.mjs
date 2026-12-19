import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

// Emit a small manifest of the exact bytes served by this build. Opening
// the editor or inspecting sizes does not fetch the model or its engine.
export function stemAssets() {
  const devFiles = new Map();
  let dev = false;
  return {
    name: 'stem-assets',
    configResolved(config) {
      dev = config.command === 'serve';
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const data = devFiles.get(req.url);
        if (!data) return next();
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', data.length);
        res.end(data);
      });
    },
    resolveId(id) {
      if (id === 'virtual:stem-assets') return '\0stem-assets';
    },
    load(id) {
      if (id !== '\0stem-assets') return;
      const asset = (name, filename, data) => {
        const digest = createHash('sha256').update(data).digest('hex');
        const file = '/@stem/' + digest + '/' + filename;
        if (dev) devFiles.set(file, data);
        const url = dev
          ? 'new URL(' + JSON.stringify(file) + ',location.href).href'
          : 'import.meta.ROLLUP_FILE_URL_' + this.emitFile({ type: 'asset', name: filename, source: data });
        return (
          '{name:' + JSON.stringify(name) + ', size:' + data.length + ', digest:"' + digest + '", url:' + url + '}'
        );
      };
      const weight = (label, name) => {
        const filename = name + '.onnx.bin';
        return asset(label, filename, readFileSync(new URL('../src/lib/stems/weights/' + filename, import.meta.url)));
      };
      const cpu = readFileSync(new URL('../src/lib/dsp/separator.wasm', import.meta.url));
      const scalar = readFileSync(new URL('../src/lib/dsp/separator-scalar.wasm', import.meta.url));
      const scnet = readFileSync(new URL('../src/lib/dsp/scnet.wasm', import.meta.url));
      return `
        // A minimal WebAssembly module returning i8x16.splat(0).
        export const simd = typeof WebAssembly === 'object' &&
          WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,8,1,6,0,65,0,253,15,11]));
        const engine = simd
          ? ${asset('Engine', 'separator.wasm.bin', gzipSync(cpu, { level: 9 }))}
          : ${asset('Engine', 'separator-scalar.wasm.bin', gzipSync(scalar, { level: 9 }))};
        const runtime = ${asset('Engine', 'scnet.wasm.bin', gzipSync(scnet, { level: 9 }))};
        export default {
          lite: [engine, ${asset('Lite', 'lite.bin', readFileSync(new URL('../src/lib/stems/weights/lite.bin', import.meta.url)))}],
          umx: [engine, ${['Drums', 'Bass', 'Other', 'Vocals'].map((s) => weight(s, s.toLowerCase() + '0')).join(',')}],
          scnet: [runtime, ${weight('SCNet part 1', 'scnet0')}, ${weight('SCNet part 2', 'scnet1')}],
        };`;
    },
  };
}
