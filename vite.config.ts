import { stemAssets } from './dsp/stem-assets.mjs';
import { stretchPlugin } from './dsp/stretch.mjs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defaultClientConditions, defineConfig, loadEnv} from 'vite';

const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [react(), tailwindcss(), stretchPlugin(), stemAssets()],
    worker: { format: 'es', plugins: () => [stretchPlugin(), stemAssets()] },
    // Avoid a dev-server dependency discovery reload on the first separation.
    optimizeDeps: { entries: ['index.html'], include: ['onnxruntime-web/wasm', 'fflate', '@breezystack/lamejs'] },
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
    },
    resolve: {
      // Keep ORT's thread entry point independent of our worker message handler.
      conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    preview: { headers: isolation },
    server: {
      headers: isolation,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
