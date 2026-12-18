import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Signalsmith ships the Emscripten factory and an AudioWorklet adapter
// together. Use the same factory offline in our cancellable render worker,
// without creating an AudioContext, real-time scheduling or runtime eval.
export function stretchSource() {
  const file = createRequire(import.meta.url).resolve('signalsmith-stretch');
  const js = readFileSync(file, 'utf8');
  const start = js.indexOf('var SignalsmithStretch =');
  const end = js.indexOf('if (typeof exports', start);
  if (start < 0 || end < 0) throw new Error('Check Signalsmith Stretch factory after package upgrade');
  return js.slice(start, end) + '\nexport default SignalsmithStretch;';
}
export const stretchPlugin = () => ({
  name: 'offline-stretch',
  resolveId(id) {
    if (id === 'virtual:offline-stretch') return '\0offline-stretch';
  },
  load(id) {
    if (id === '\0offline-stretch') return stretchSource();
  },
});
