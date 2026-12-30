import type { ArchiveProgress, ArchiveStream } from './project';
import { warpAudio } from './warpAudio';

// An ordinary, self-contained session. Keep the audio out of the app
// bundle and the offline agent manifest. Only Open demo or its direct
// Studio link fetches the audio.
export const demo = {
  url: '/demo/The-Weather-Inside-Glass.xpectrum',
  player: '/demo/',
  originalMix: '/demo/The-Weather-Inside-Glass.mp3?v=4',
  title: 'The Weather Inside Glass',
  duration: 980,
  tracks: 26,
  bytes: 27_343_247,
};

const failed = 'Couldn’t download the demo. Check your connection and try again.';

// Consume only the current PCM page group. A browser chunk can end in
// the middle of a sample or span the boundary between two documents.
export function demoSource(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  step: (p: number) => void,
) {
  let chunk: Uint8Array = new Uint8Array(0);
  let offset = 0,
    received = 0;
  const take = async (size: number) => {
    signal.throwIfAborted();
    if (size > demo.bytes - received + chunk.length - offset) throw Error(failed);
    const out = new Uint8Array(size);
    let done = 0;
    while (done < size) {
      if (offset === chunk.byteLength) {
        const next = await reader.read();
        signal.throwIfAborted();
        if (next.done || received + next.value.byteLength > demo.bytes) throw Error(failed);
        chunk = next.value;
        received += chunk.byteLength;
        offset = 0;
        step(received / demo.bytes);
      }
      const count = Math.min(chunk.length - offset, size - done);
      out.set(chunk.subarray(offset, offset + count), done);
      offset += count;
      done += count;
    }
    return out.buffer;
  };
  return { size: demo.bytes, take };
}

export type DemoProgress = {
  stage: 'connecting' | 'header' | ArchiveProgress['stage'];
  bytes: number;
  archive?: ArchiveProgress;
};

export async function loadDemo(signal: AbortSignal, step: (p: number, detail: DemoProgress) => void) {
  step(0, { stage: 'connecting', bytes: 0 });
  const [response, { readArchive }] = await Promise.all([
    fetch(demo.url, { signal, credentials: 'omit', redirect: 'error' }).catch(() => {
      signal.throwIfAborted();
      throw Error(failed);
    }),
    import('./project'),
  ]);
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw Error(failed);
  let download = 0,
    analysis = 0;
  let archive: ArchiveProgress | undefined;
  // The reader and analyzer overlap. Report both independently, reserving
  // the last percent for validating the end of the stream and opening the mix.
  const progress = () =>
    step(0.7 * download + 0.29 * analysis, {
      stage: archive?.stage ?? 'header',
      bytes: Math.round(download * demo.bytes),
      archive,
    });
  const analyzed = (p: number) => {
    analysis = Math.max(analysis, p);
    progress();
  };
  const describe = (data: ArchiveProgress) => {
    archive = data;
    progress();
  };
  progress();
  if (!response.body) {
    const file = await response.blob();
    if (file.size !== demo.bytes) throw Error(failed);
    download = 1;
    progress();
    return readArchive(file, signal, analyzed, describe);
  }
  const reader = response.body.getReader();
  const source: ArchiveStream = demoSource(reader, signal, (p) => {
    download = p;
    progress();
  });
  // Use just one spare worker during the transfer. Play can adopt a
  // running job and the usual Console cache retains completed clips.
  let opened = false;
  const warm = new AbortController();
  let queue = Promise.resolve();
  source.prepare = (audio, edits) => {
    queue = queue
      .then(async () => {
        for (const edit of new Set(edits)) {
          if (opened || warm.signal.aborted || signal.aborted) return;
          await warpAudio(audio, edit, warm.signal);
        }
      })
      .catch(() => {}); // Playback retries any failed speculative render.
  };
  try {
    const result = await readArchive(source, signal, analyzed, describe);
    if (!(await reader.read()).done) throw Error(failed);
    opened = true;
    return result;
  } catch {
    signal.throwIfAborted();
    throw Error(failed);
  } finally {
    if (!opened) warm.abort();
    await reader.cancel().catch(() => {});
  }
}
