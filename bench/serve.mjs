// Build the same benchmark against this tree and optionally a second Xpectrum checkout.
// Keep it out of the application bundle and away from the production output.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { build, preview } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const source = resolve(root, '../src');
const reference = process.argv[2] ? resolve(process.argv[2], 'src') : source;
const options = {
  configFile: false,
  root,
  publicDir: false,
  resolve: { alias: { '@src': source, '@reference': reference } },
  build: { outDir: resolve(root, '../node_modules/.cache/xpectrum-bench'), emptyOutDir: true },
};

console.log('Benchmarking', source);
if (reference !== source) console.log('Comparing with', reference);
await build(options);
const server = await preview({ ...options, preview: { host: '127.0.0.1' } });
server.printUrls();
