import { agentBuild } from './scripts/agent-build';
import { readFileSync } from 'node:fs';
import { stemAssets } from './dsp/stem-assets.mjs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv, type Connect} from 'vite';

const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// Match Vercel's directory index and attachment routes in local development.
// Keep the self-contained tour out of the editor's offline asset manifest.
function tourRoutes({ middlewares }: { middlewares: Connect.Server }) {
  middlewares.use((req, res, next) => {
    const path = req.url?.split('?')[0];
    if (path === '/launch' || path === '/launch/') req.url = '/launch/index.html';
    if (path === '/download/Xpectrum.mp4') {
      req.url = '/launch/Xpectrum.mp4';
      res.setHeader('Content-Disposition', 'attachment; filename="Xpectrum.mp4"');
    }
    next();
  });
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [react(), tailwindcss(), stemAssets(), agentBuild(), {
      name: 'tour',
      configureServer: tourRoutes,
      configurePreviewServer: tourRoutes,
    }, {
      name: 'codec-source',
      generateBundle() {
        for (const name of ['roundtrip.c', 'build.sh', 'README.md']) {
          this.emitFile({
            type: 'asset',
            fileName: 'codec-source/' + name + '.txt',
            source: readFileSync(new URL('./dsp/listening/' + name, import.meta.url)),
          });
        }
      },
    }],
    worker: {
      format: 'es',
      plugins: () => [{
        name: 'check-worker-imports',
        // Check emitted chunks as Rollup can move shared helpers into
        // an entry and leave its lazy children importing that entry.
        generateBundle(_, bundle) {
          for (const child of Object.values(bundle)) {
            if (child.type !== 'chunk') continue;
            for (const name of child.imports) {
              const dependency = bundle[name];
              if (dependency?.type === 'chunk' && dependency.isEntry) {
                this.error(`${child.fileName} imports worker entry ${name}. WebKit may reinstall its message handler.`);
              }
            }
          }
        },
      }],
    },
    // Avoid a dev-server dependency discovery reload on the first separation.
    optimizeDeps: { entries: ['index.html'], include: ['fflate', '@breezystack/lamejs'] },
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
    },
    resolve: {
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
