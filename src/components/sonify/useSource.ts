import { useEffect, useMemo, useRef, useState } from 'react';
import type { Material, Medium } from '../../lib/sonify/model';
import { limits } from '../../lib/sonify/model';
import { checkText } from '../../lib/sonify/text';
import { readImage, readText } from '../../lib/sonify/sources';
import type { Range } from '../../lib/sonify/video';

export type Source = { kind: Medium; file?: File; text?: string; range?: Range };
type Ready = { material?: Material; strip?: HTMLCanvasElement; pending?: string; error?: string };
function errorMessage(e: unknown) {
  return (e as Error)?.message || 'Could not read this file.';
}
export const demo = 'Ridges.png';

export function useSource(source: Source, initialize: (patch: Partial<Source>, duration?: number) => void) {
  const { file, kind, range, text } = source;
  const [data, show] = useState<Ready>({});
  const [duration, remember] = useState(0);
  // A tab change should never re-decode a movie or reopen the file.
  // Keep only the most recent excerpt and image, local to this dialog.
  const pictures = useRef<{ file: File; value: Ready }>();
  const film = useRef<{ file: File; duration: number; range?: Range; value?: Ready }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    remember(0);
    show({});
    async function open() {
      if (kind === 'text' && file && text === undefined) {
        show({ pending: 'Reading text…' });
        const value = await readText(file, signal);
        if (!signal.aborted) {
          show({});
          initialize({ text: value });
        }
      }
      if (kind === 'image') {
        if (pictures.current && pictures.current.file === file) {
          show(pictures.current.value);
          return;
        }
        show({ pending: 'Reading image…' });
        const image =
          file ??
          (await fetch(new URL('./Ridges.png', import.meta.url), { signal }).then(async (r) => {
            if (!r.ok) throw Error('Choose an image to begin.');
            return new File([await r.blob()], demo, { type: 'image/png' });
          }));
        const material = await readImage(image, signal);
        if (!signal.aborted) {
          pictures.current = { file, value: { material } };
          show(pictures.current.value);
        }
      }
      if (kind === 'video' && file) {
        show({ pending: 'Reading video…' });
        const { videoLength } = await import('../../lib/sonify/video');
        const seconds = film.current?.file === file ? film.current.duration : await videoLength(file, signal);
        if (signal.aborted) return;
        if (film.current?.file !== file) film.current = { file, duration: seconds };
        remember(seconds);
        if (!range) {
          const to = Math.min(seconds, limits.maxSeconds);
          initialize({ range: { from: 0, to } }, Math.max(limits.minSeconds, to));
        }
      }
    }
    void open().catch((e) => {
      if (!signal.aborted) show({ error: errorMessage(e) });
    });
    return () => controller.abort();
  }, [file, kind]);

  useEffect(() => {
    if (kind !== 'video' || !file || !range || !duration) return;
    const saved = film.current;
    if (saved?.file === file && saved.range?.from === range.from && saved.range.to === range.to && saved.value) {
      show(saved.value);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    show({ pending: 'Reading frames…' });
    const timer = window.setTimeout(async () => {
      try {
        const { readVideo } = await import('../../lib/sonify/video');
        const result = await readVideo(file, range, signal, (n) => {
          if (!signal.aborted) show({ pending: 'Reading frames · ' + Math.round(n * 100) + '%' });
        });
        if (!signal.aborted) {
          film.current = { file, duration, range, value: result };
          show(result);
        }
      } catch (e) {
        if (!signal.aborted) show({ error: errorMessage(e) });
      }
    }, 170);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [file, kind, duration, range]);

  const typed = useMemo<Ready>(() => {
    if (!text?.trim()) return {};
    try {
      return { material: { kind: 'text', text: checkText(text) } };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [text]);
  return { duration, ...(kind === 'text' && text !== undefined ? typed : data) };
}
