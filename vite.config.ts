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

// Serve the optional HLS player separately from the studio's offline bundle.
const filmPlayer = '/launch/hls.light.min.mjs';
const playerSource = () => readFileSync(new URL('./node_modules/hls.js/dist/hls.light.min.mjs', import.meta.url), 'utf8')
  .replace(/\/\/# sourceMappingURL=.*$/, '');

function tourRoutes({ middlewares }: { middlewares: Connect.Server }, dev: boolean) {
  middlewares.use((req, res, next) => {
    const path = req.url?.split('?')[0] || '';
    const query = req.url?.slice(path.length) || '';
    if (['/launch', '/launch/', '/launch/index.html'].includes(path)) {
      res.writeHead(308, { Location: '/' + query });
      return res.end();
    }
    if (path === '/') req.url = '/index.html' + query;
    if (path === '/studio' || path === '/studio/') req.url = '/studio/index.html' + query;
    if (path === '/agent' || path === '/agent/' || path === '/agent/index.html')
      req.url = (dev ? '/studio/index.html' : '/agent/index.html') + query;
    if (dev && path === filmPlayer) {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(playerSource());
    }
    if (path.endsWith('.m3u8')) res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    if (path.endsWith('.m4s')) res.setHeader('Content-Type', 'video/mp4');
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
    // public/index.html is the lightweight homepage. Only the studio is bundled.
    appType: 'mpa',
    build: { rollupOptions: { input: 'studio/index.html' } },
    plugins: [react(), tailwindcss(), stemAssets(), agentBuild(), {
      name: 'tour',
      configureServer(server) { tourRoutes(server, true); },
      configurePreviewServer(server) { tourRoutes(server, false); },
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: filmPlayer.slice(1), source: playerSource() });
        this.emitFile({ type: 'asset', fileName: 'launch/hls.LICENSE.txt',
          source: readFileSync(new URL('./node_modules/hls.js/LICENSE', import.meta.url)) });
      },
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
    optimizeDeps: { entries: ['studio/index.html'], include: ['fflate', '@breezystack/lamejs'] },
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
