import type { Registry, Notify } from './protocol';
import type { JobOptions } from './jobs';
import type { Name } from './catalog';

type Runtime = typeof import('./runtime');
let loading: Promise<Runtime>;
const load = () => (loading ??= import('./runtime'));

type Setup = { assets?: number; bytes?: number; completed?: number; build?: string };
async function offlineReady(build: string, progress: (state: Setup) => void) {
  if (!window.isSecureContext || !navigator.serviceWorker)
    throw Error('The offline workspace needs HTTPS or localhost and service workers.');
  const workers = navigator.serviceWorker;
  // Module workers are separate clients under /assets. A service worker
  // scoped only to /agent/ cannot start them offline.
  if (!workers.controller?.scriptURL.endsWith('xpectrum-offline-' + build + '.js'))
    await workers.register('/xpectrum-offline-' + build + '.js', { scope: '/', updateViaCache: 'all' });
  if (!workers.controller?.scriptURL.endsWith(build + '.js')) {
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        if (!workers.controller?.scriptURL.endsWith(build + '.js')) return;
        close();
        resolve();
      };
      const close = () => {
        workers.removeEventListener('controllerchange', done);
        clearTimeout(timeout);
      };
      const timeout = setTimeout(() => {
        close();
        reject(Error('Offline worker did not take control. Reload this page.'));
      }, 120000);
      workers.addEventListener('controllerchange', done);
      done();
    });
  }
  const channel = new MessageChannel();
  return new Promise<{ offline: boolean; assets: number; bytes: number }>((resolve, reject) => {
    // A slow connection can make the first fetch take several minutes.
    // Time out on inactivity only, and expose progress without polling the server.
    const deadline = () =>
      setTimeout(() => {
        channel.port1.close();
        reject(Error('Offline cache timed out.'));
      }, 120000);
    let timer = deadline();
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data.build === build && typeof data.completed === 'number') {
        progress(data);
        timer = deadline();
        return;
      }
      channel.port1.close();
      if (data.build !== build || !data.offline) reject(Error(data.message ?? 'The offline cache is incomplete.'));
      else resolve(data);
    };
    workers.controller.postMessage({ type: 'xpectrum-offline' }, [channel.port2]);
  });
}

function install() {
  const build = document.querySelector<HTMLMetaElement>('meta[name=xpectrum-build]')?.content;
  const offline = document.querySelector('meta[name=xpectrum-offline]') !== null;
  const modern = (window as Window & { toolManager?: Registry }).toolManager;
  const registry =
    modern ??
    (navigator as Navigator & { modelContext?: Registry }).modelContext ??
    (document as Document & { modelContext?: Registry }).modelContext;
  let preparation: Promise<{ offline: boolean; assets?: number; bytes?: number }>;
  // Ordinary visitors never pay for a model download or SW registration.
  // On the regular editor the first explicit API call opts into preparation.
  let status: Setup & { phase: string; message?: string } = { build, phase: 'idle' };
  const prepare = () =>
    (preparation ??= (async () => {
      status = { build, phase: 'preparing' };
      try {
        const result = build
          ? await offlineReady(build, (s) => {
              status = { ...s, phase: 'preparing' };
            })
          : { offline: false };
        status = { ...result, completed: 'assets' in result ? result.assets : undefined, phase: 'ready' };
        return result;
      } catch (error) {
        preparation = undefined;
        status = { build, phase: 'error', message: error instanceof Error ? error.message : 'Setup failed.' };
        throw error;
      }
    })());
  const connect = async () => {
    const [runtime] = await Promise.all([load(), prepare()]);
    return runtime;
  };
  const webMCP = registry?.registerTool
    ? load()
        .then((r) => r.register(registry, !!modern, prepare))
        .catch(() => ({ available: true, registered: 0, failed: ['registration'] }))
    : Promise.resolve({ available: false, registered: 0, failed: [] });
  try {
    modern?.waitForToolsUntil?.(webMCP);
  } catch {
    /* Optional browser hint. */
  }
  const ready = async () => {
    const [, status, registration] = await Promise.all([load(), prepare(), webMCP]);
    return { ...status, webMCP: registration };
  };
  const api = Object.freeze({
    get status() {
      return { ...status };
    },
    get ready() {
      return ready();
    },
    call: async (name: Name, input?: unknown, options?: JobOptions) => (await connect()).call(name, input, options),
    open: async (files: File | File[] | FileList, options?: JobOptions) => (await connect()).open(files, options),
    tools: async () => (await load()).tools(),
    openapi: async () => (await load()).openapi(),
    rpc: async (input: unknown, notify?: Notify) => (await connect()).rpc(input, notify),
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => (await connect()).localFetch(input, init),
    getBlob: async (id: string) => (await connect()).getBlob(id),
    resources: async () => (await connect()).resources(),
  });
  Object.defineProperty(window, 'xpectrum', { value: api });
  if (offline) void ready().catch((error) => console.warn('Xpectrum offline initialization failed.', error));
  return api;
}
declare global {
  interface Window {
    xpectrum: ReturnType<typeof install>;
  }
}
if (window.top === window && !window.xpectrum) install();
