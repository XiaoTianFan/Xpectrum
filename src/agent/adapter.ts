import { call } from './commands';
import { isName } from './catalog';
import { check, failure } from './jobs';
import { getBlob } from './resources';
import { localOrigin, openapi } from './spec';

const status: Record<string, number> = {
  NOT_FOUND: 404,
  UNKNOWN_TOOL: 404,
  STALE_PREVIEW: 409,
  STALE_REVISION: 409,
  STALE_GESTURE: 409,
  STALE_PLAYBACK: 409,
  STALE_AUDITION: 409,
  HAS_EDITS: 409,
  BUSY: 409,
  NO_AUDIO: 409,
  UNSUPPORTED: 422,
  TOO_LARGE: 413,
  CANCELLED: 499,
  PROCESSING_FAILED: 422,
};

// Implements the Fetch signature for OpenAPI clients. This function has
// no network fallback, including for invalid origins or unknown commands.
export async function localFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    const req = new Request(typeof input === 'string' ? new URL(input, localOrigin) : input, init);
    const url = new URL(req.url);
    check(url.origin === localOrigin && !url.search && !url.hash, 'Use only page-local Xpectrum operation paths.');
    if (req.method === 'GET' && url.pathname === '/openapi.json') return Response.json(openapi());
    const binary = url.pathname.match(/^\/v1\/resources\/([^/]+)$/);
    if (req.method === 'GET' && binary)
      return new Response(getBlob(binary[1]), { headers: { 'Cache-Control': 'no-store' } });
    const name = url.pathname.match(/^\/v1\/([a-z_]+)$/)?.[1];
    check(req.method === 'POST' && isName(name), 'Unknown local operation.', 'UNKNOWN_TOOL');
    const text = await req.text();
    let args: unknown = {};
    if (text)
      try {
        args = JSON.parse(text);
      } catch {
        check(false, 'Invalid JSON body.');
      }
    return Response.json(await call(name, args, { signal: req.signal }));
  } catch (error) {
    const errorBody = failure(error);
    return Response.json({ error: errorBody }, { status: status[errorBody.code] ?? 400 });
  }
}
