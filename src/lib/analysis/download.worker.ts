import { buildDownload } from './download';
import type { DownloadOptions } from './prepare';
import type { Result } from './model';

self.onmessage = ({ data }: MessageEvent<{ result: Result; options: DownloadOptions }>) => {
  try {
    self.postMessage({ blob: buildDownload(data.result, data.options) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not prepare download.' });
  }
};
