import type { Feature, Result } from './model';

export type Format = 'csv' | 'tsv' | 'json';
export type Dataset = 'timeline' | 'summary' | 'onsets';
export type DownloadOptions = {
  name: string;
  formats: Format[];
  dataset: Dataset;
  timeline: Feature[];
  summary: string[];
  unit: 'seconds' | 'milliseconds';
  settings: boolean;
};

export function filename(options: DownloadOptions, extension = options.formats.length > 1 ? 'zip' : options.formats[0]) {
  const base = options.name.replace(/[\\/:*?"<>|]/g, '-').trim().replace(/^\.+|\.+$/g, '').slice(0, 100);
  return (base || 'analysis') + '-' + options.dataset + '.' + extension;
}

export async function prepare(result: Result, options: DownloadOptions, signal: AbortSignal): Promise<Blob> {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./download.worker.ts', import.meta.url), { type: 'module' });
    const blob = await new Promise<Blob>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.blob);
      worker.onerror = worker.onmessageerror = () => resolve(null);
      const series = options.dataset === 'timeline' ? Object.fromEntries(options.timeline.map(id => [id,result.series[id]])) : {};
      worker.postMessage({ result: { ...result, series }, options });
    });
    if (blob) return blob;
  } catch (e) {
    if (worker || signal.aborted) throw e;
  } finally {
    worker?.terminate();
  }
  const { buildDownload } = await import('./download');
  signal.throwIfAborted();
  return buildDownload(result, options);
}
