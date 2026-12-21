import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cacheName } from '../src/agent/offline';
import type { Plugin } from 'vite';
import { openapi, policy, version } from '../src/agent/spec';

export function agentBuild(): Plugin {
  const manifest = JSON.stringify({
    name: 'Xpectrum',
    version,
    description: policy,
    entry: '/agent/',
    api: 'window.xpectrum',
    ready: 'await window.xpectrum.ready',
    openapi: '/openapi.json',
    documentation: '/llms.txt',
    transports: ['WebMCP', 'JavaScript', 'MCP over window.xpectrum.rpc', 'local fetch adapter'],
  });
  const documents = {
    'openapi.json': JSON.stringify(openapi()),
    '.well-known/xpectrum.json': manifest,
  };
  return {
    name: 'xpectrum-agent-workspace',
    enforce: 'post',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.slice(1);
        if (!Object.hasOwn(documents, path)) return next();
        res.setHeader('Content-Type', 'application/json');
        res.end(documents[path]);
      });
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        for (const [fileName, source] of Object.entries(documents)) this.emitFile({ type: 'asset', fileName, source });
        const index = bundle['index.html'];
        if (index?.type !== 'asset') this.error('Missing editor entry point');
        const script = readFileSync(new URL('./offline-worker.js', import.meta.url), 'utf8');
        const assets = Object.keys(bundle)
          .filter((key) => key.startsWith('assets/'))
          .sort();
        const compiledBytes = assets.reduce((n, key) => {
          const item = bundle[key];
          return n + Buffer.byteLength(item.type === 'chunk' ? item.code : item.source);
        }, 0);
        const extra = ['xpectrum.svg', 'xpectrum-audio-worklet.js', 'llms.txt'];
        const files = extra.map((name) => readFileSync(new URL('../public/' + name, import.meta.url)));
        const fixed = [...extra, ...Object.keys(documents)].map((name) => '/' + name);
        const worker = 'self.xpectrumStatic=' + JSON.stringify({ cacheName, fixed }) + ';\n' + script;
        const workerId = createHash('sha256').update(worker).digest('hex').slice(0, 16);
        const build = createHash('sha256')
          .update(assets.join('\n'))
          .update(worker)
          .update(String(index.source))
          .update(Buffer.concat(files))
          .update(JSON.stringify(documents))
          .digest('hex')
          .slice(0, 16);
        const bytes =
          compiledBytes +
          files.reduce((total, buf) => total + buf.length, 0) +
          Object.values(documents).reduce((total, text) => total + Buffer.byteLength(text), 0);
        index.source = String(index.source).replace(
          '<head>',
          '<head>\n    <meta name="xpectrum-build" content="' +
            build +
            '" />\n    <meta name="xpectrum-worker" content="' +
            workerId +
            '" />',
        );
        const html = String(index.source)
          .replace(/^.*<link [^>]*fonts\.g[^>]+>\s*$/gm, '')
          .replace('<head>', '<head>\n    <meta name="xpectrum-offline" content="' + build + '" />');
        this.emitFile({ type: 'asset', fileName: 'agent/index.html', source: html });
        this.emitFile({ type: 'asset', fileName: 'xpectrum-offline-' + workerId + '.js', source: worker });
        this.emitFile({
          type: 'asset',
          fileName: 'assets/xpectrum-workspace-' + build + '.json',
          source: JSON.stringify({ build, bytes, html, assets: [...assets.map((path) => '/' + path), ...fixed] }),
        });
      },
    },
  };
}
