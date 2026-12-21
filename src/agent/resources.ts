import type { Args } from './catalog';
import { check } from './jobs';

export type Resource = { id: string; uri: string; name: string; mimeType: string; size: number };
const items = new Map<string, { meta: Resource; blob: Blob }>();
export const inlineLimit = 8 * 1024 * 1024;
const maxBytes = 512 * 1024 * 1024;

// This map is deliberately page-local. Never persist user output in the
// app-shell cache, localStorage, browser history, or a remotely readable URL.
export function save(blob: Blob, name: string): Resource {
  let used = blob.size;
  for (const { blob } of items.values()) used += blob.size;
  for (const [id, entry] of items) {
    if (items.size < 16 && used <= maxBytes) break;
    used -= entry.blob.size;
    items.delete(id);
  }
  const id = crypto.randomUUID();
  const meta = {
    id,
    uri: 'xpectrum://media/' + id,
    name,
    mimeType: blob.type || 'application/octet-stream',
    size: blob.size,
  };
  items.set(id, { meta, blob });
  return { ...meta };
}
export function resources() {
  return Array.from(items.values(), ({ meta }) => ({ ...meta }));
}
export function getBlob(id: string) {
  const item = items.get(id);
  check(item, 'Resource not found or released. Create it again in this page.', 'NOT_FOUND');
  return item.blob;
}
export function release(id: string) {
  getBlob(id);
  items.delete(id);
  return { released: id };
}
export async function base64(blob: Blob) {
  check(blob.size <= inlineLimit, 'Use read to retrieve this resource in chunks.', 'TOO_LARGE');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('Could not read local output.'));
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.readAsDataURL(blob);
  });
}
export async function media(blob: Blob, name: string, inline: boolean, signal: AbortSignal) {
  check(
    !inline || blob.size <= inlineLimit,
    'The inline result exceeds 8 MiB. Retry with inline false and read the returned resource in chunks.',
    'TOO_LARGE',
  );
  const data = inline ? await base64(blob) : undefined;
  signal.throwIfAborted();
  return { resource: save(blob, name), base64: data };
}
export async function read({ id, offset, length }: Args<'read'>) {
  const blob = getBlob(id);
  check(offset <= blob.size, 'Byte offset exceeds the resource size.');
  const slice = blob.slice(offset, offset + length);
  return {
    id,
    offset,
    bytes: slice.size,
    size: blob.size,
    done: offset + slice.size >= blob.size,
    base64: await base64(slice),
  };
}
