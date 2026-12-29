import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { bundleHelper, publishHelper } from './companion/publish.mjs';
import { releaseKey, releaseOrigin, releasePath } from './companion/release.mjs';
import { cacheName } from '../src/agent/offline';
import type { Plugin } from 'vite';
import { openapi, policy, version, tools, instructions } from '../src/agent/spec';

export function agentBuild(): Plugin {
  const schema = openapi();
  // The portable client needs no package install. Embed the same schemas so
  // local agents can discover tools before launching Chrome or pairing a tab.
  const contract = { version, instructions, tools: tools(), openapi: schema };
  // A production deployment issues a monotonically dated, detached signature.
  // Local builds and previews stay self-contained and never check production.
  const production =
    process.env.VERCEL_ENV === 'production' &&
    (Boolean(process.env.XPECTRUM_HELPER_SIGNING_KEY) ||
      process.env.VERCEL_PROJECT_ID === 'prj_qMliX0pzfNUch8IwgIMiONnoRvGj');
  if (production && process.env.VERCEL_GIT_COMMIT_REF && process.env.VERCEL_GIT_COMMIT_REF !== 'master')
    throw new Error('Publish the helper from master.');
  const issued = production ? Date.now() : 0;
  const helper = bundleHelper(contract, issued, releaseKey);
  const receipt = publishHelper(helper, {
    issued,
    version,
    publicKey: releaseKey,
    secret: production ? process.env.XPECTRUM_HELPER_SIGNING_KEY : undefined,
  });
  const checksum = receipt.sha256;
  // New references belong under the existing /assets/ route. Extending
  // the worker's fixed list forces a takeover, which can leave an update
  // waiting on an older open tab. Keep a stable, public link for people.
  const consoleGuide = readFileSync(new URL('../docs/CONSOLE-AGENT.md', import.meta.url), 'utf8');
  const automationExample = readFileSync(new URL('../docs/automation.json', import.meta.url), 'utf8');
  const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
  const guideAsset = 'assets/console-guide-' + hash(consoleGuide) + '.txt';
  const exampleAsset = 'assets/console-automation-' + hash(automationExample) + '.json';
  const manifest = JSON.stringify({
    name: 'Xpectrum',
    version,
    description: policy,
    entry: '/agent/',
    studio: '/studio/',
    connect: '/studio/#connect-agent',
    api: 'window.xpectrum',
    ready: 'await window.xpectrum.ready',
    openapi: '/openapi.json',
    documentation: '/llms.txt',
    console: {
      guide: '/' + guideAsset,
      state: 'console_state',
      discovery: ['console_parameters', 'console_presets', 'console_notes'],
      workflow: ['console_edit', 'console_render', 'console_review'],
      live: ['console_state', 'console_monitor', 'console_view', 'console_transport', 'console_parameters'],
      automation: {
        example: '/' + exampleAsset,
        modes: ['read', 'touch', 'latch', 'write'],
        gesture: ['begin', 'move', 'release'],
        pending: 'includePending on console_parameters, console_notes or console_render',
        timed: 'Stage a ride operation with console_edit before applying. Use absolute values.',
        guard: 'Use transport.playbackId as ifPlaybackId. Set allowWrite to confirm overwrite.',
      },
      guard: 'Pass revision from console_state as ifConsoleRevision. Use previewId for staged reads.',
    },
    companion: {
      url: '/agent/xpectrum.mjs',
      sha256: checksum,
      updates: {
        enabled: production,
        manifest: releaseOrigin + releasePath,
        verification: 'Ed25519',
        trigger: 'On launch before any files or pairing. Running sessions are unchanged.',
        optOut: '--no-update',
      },
      node: '>=22',
      guide: '/agent/connect.txt',
      checksum: '/agent/xpectrum.mjs.sha256',
      batch: 'node xpectrum.mjs --batch --input <local-file> --output-dir <existing-folder>',
      batchInput: 'JSON array on stdin with tool, args and optional save on each step.',
      requires: { autonomous: 'Chrome or Chromium', collaboration: 'An open tab and approval on this computer' },
      headless: 'node xpectrum.mjs --input <local-file>',
      collaboration: 'node xpectrum.mjs --pair',
      pairingTool: 'xpectrum_pair',
      localHttps:
        'Optional with --pair --tls-cert <certificate.pem> --tls-key <private-key.pem>. Requires a browser-trusted certificate for 127.0.0.1.',
      http: 'Use --serve for a private bearer-authenticated API on loopback only.',
    },
    transports: [
      'WebMCP',
      'JavaScript',
      'MCP over window.xpectrum.rpc',
      'local fetch adapter',
      'companion stdio',
      'companion loopback HTTP',
    ],
  });
  const documents = {
    'openapi.json': JSON.stringify(schema),
    '.well-known/xpectrum.json': manifest,
    'agent/connect.txt': readFileSync(new URL('../docs/CONNECT.md', import.meta.url), 'utf8'),
    'agent/xpectrum.mjs': helper,
    'agent/xpectrum.mjs.sha256': checksum + '  xpectrum.mjs\n',
  };
  const published = {
    ...documents,
    [releasePath.slice(1)]: JSON.stringify(receipt),
    'agent/console.txt': consoleGuide,
    'agent/automation.json': automationExample,
    [guideAsset]: consoleGuide,
    [exampleAsset]: automationExample,
  };
  return {
    name: 'xpectrum-agent-workspace',
    enforce: 'post',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.slice(1);
        if (!Object.hasOwn(published, path)) return next();
        res.setHeader('Content-Type', path.endsWith('.json') ? 'application/json' : 'text/plain');
        res.end(published[path]);
      });
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        for (const [fileName, source] of Object.entries(published)) this.emitFile({ type: 'asset', fileName, source });
        const index = bundle['studio/index.html'];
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
