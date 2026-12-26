import { pipeline } from 'node:stream/promises';
import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, json, readJson } from './link.mjs';

const input = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const pairing = {
  name: 'xpectrum_pair',
  title: 'Connect to an existing Xpectrum tab',
  description:
    'Call with no arguments for a one-time code. Give it to the user to paste into Agent in the existing tab. Check status after the user approves. Never navigate their tab. Disconnect revokes access.',
  inputSchema: input({ action: { type: 'string', enum: ['connect', 'status', 'disconnect'], default: 'connect' } }),
};
const saving = {
  name: 'xpectrum_save',
  title: 'Save a resource to the allowed output directory',
  description:
    'Write an Xpectrum output by resource ID to a new file in the directory granted on launch. Supply a plain filename with the matching extension. Never overwrites.',
  inputSchema: input({ id: { type: 'string', format: 'uuid' }, name: { type: 'string', maxLength: 180 } }, [
    'id',
    'name',
  ]),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};
function loopbackSchema(base, spec, shared, canSave) {
  const paths = { ...spec.paths };
  const content = (schema) => ({ 'application/json': { schema } });
  const operation = (name, summary, schema) => ({
    operationId: name,
    summary,
    ...(schema ? { requestBody: { required: true, content: content(schema) } } : {}),
    responses: {
      200: { description: 'Local result', content: content({ type: 'object' }) },
      default: { description: 'Action failed', content: content({ type: 'object' }) },
    },
  });
  paths['/connection'] = { get: operation('xpectrum_connection', 'Check connection, build and permissions') };
  if (shared) paths['/pair'] = { post: operation(pairing.name, pairing.description, pairing.inputSchema) };
  if (canSave) paths['/v1/save'] = { post: operation(saving.name, saving.description, saving.inputSchema) };
  const schema = {
    ...spec,
    paths,
    info: { ...spec.info, description: 'Xpectrum loopback companion. Use the session bearer token.' },
    servers: [{ url: base }],
    components: { securitySchemes: { session: { type: 'http', scheme: 'bearer' } } },
    security: [{ session: [] }],
  };
  delete schema['x-fetch-adapter'];
  return schema;
}

function structured(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
}
function response(id, result) {
  return { jsonrpc: '2.0', id, result };
}
function error(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}
function data(reply) {
  if (reply.error) throw Error(reply.error.message);
  const r = reply.result;
  if (r.isError) {
    const e = JSON.parse(r.content[0].text).error;
    const statuses = {
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      NOT_CONNECTED: 409,
      DISCONNECTED: 409,
      STALE_PREVIEW: 409,
      STALE_REVISION: 409,
      STALE_GESTURE: 409,
      STALE_PLAYBACK: 409,
      STALE_AUDITION: 409,
      BUSY: 409,
      NO_AUDIO: 409,
      CANCELLED: 409,
      TOO_LARGE: 413,
    };
    check(false, e.message, e.code, statuses[e.code]);
  }
  const block = r.content.find((p) => p.type === 'image' || p.type === 'audio');
  return block ? { ...r.structuredContent, base64: block.data } : r.structuredContent;
}

export function createClient({ editor, contract, link, dir }) {
  const tools = [...contract.tools, ...(link ? [pairing] : []), ...(dir ? [saving] : [])];
  const names = new Set(tools.map((t) => t.name));
  const pending = new Map();
  const connection = (action) => {
    const info = link ? link.pair(action) : { connected: true, ...editor.ready };
    if (!info.connected) return info;
    return { ...info, helperVersion: contract.version, sameVersion: info.apiVersion === contract.version };
  };
  function acceptsProgress(token) {
    for (const item of pending.values()) {
      if (item.token === token && !item.controller.signal.aborted) return true;
    }
    return false;
  }
  async function rpc(m) {
    const id = m?.id;
    if (m?.jsonrpc !== '2.0' || typeof m.method !== 'string') return error(null, -32600, 'Invalid request');
    if (id === undefined) {
      const operation = pending.get(m.params?.requestId);
      if (m.method === 'notifications/cancelled' && operation && !operation.controller.signal.aborted) {
        operation.controller.abort();
        if (operation.forwarded) await editor.rpc(m);
      }
      return;
    }
    if (!(typeof id === 'string' && id.length <= 512) && !Number.isSafeInteger(id))
      return error(null, -32600, 'Invalid ID');
    if (m.params !== undefined && (!m.params || typeof m.params !== 'object' || Array.isArray(m.params)))
      return error(id, -32602, 'Expected parameters as an object.');
    if (pending.has(id)) return error(id, -32600, 'Request ID already in use.');
    if (pending.size >= 32) return error(id, -32603, 'Too many outstanding requests.');
    const params = m.params ?? {};
    const controller = new AbortController();
    const operation = { controller, token: params._meta?.progressToken, forwarded: false };
    pending.set(id, operation);
    const forward = () => {
      operation.forwarded = true;
      return editor.rpc(m);
    };
    async function dispatch() {
      switch (m.method) {
        case 'initialize':
          return response(id, {
            protocolVersion: params.protocolVersion === '2025-06-18' ? '2025-06-18' : '2025-11-25',
            capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
            serverInfo: {
              name: 'xpectrum',
              version: contract.version,
              title: link ? 'Xpectrum · shared tab' : 'Xpectrum · headless',
            },
            instructions:
              (link
                ? 'Start with xpectrum_pair. Wait for the user to paste the code in their open tab. Respect the granted permissions. '
                : 'This is a separate headless editor. ') + contract.instructions,
          });
        case 'ping':
          return response(id, {});
        case 'tools/list':
          return response(id, { tools });
        case 'resources/templates/list':
          return response(id, { resourceTemplates: [] });
        case 'resources/list':
          if (link && !link.pair('status').connected) return response(id, { resources: [] });
          return forward();
        case 'resources/read':
          return forward();
        case 'tools/call': {
          const { name, arguments: args = {} } = params;
          if (!args || typeof args !== 'object' || Array.isArray(args))
            return error(id, -32602, 'Expected a tool arguments object.');
          if (!names.has(name)) return error(id, -32602, 'Unknown Xpectrum tool');
          if (name === pairing.name) return response(id, structured(connection(args.action)));
          if (name === saving.name) return response(id, structured(await save(args.id, args.name, controller.signal)));
          return forward();
        }
        default:
          return error(id, -32601, 'Method not found');
      }
    }
    try {
      const result = await dispatch();
      // An MCP caller retires the ID as soon as it requests cancellation.
      // Drain the editor reply locally without sending it to a retired ID.
      if (!controller.signal.aborted) return result;
    } catch (e) {
      if (controller.signal.aborted) return;
      if (m.method !== 'tools/call') return error(id, -32603, e.message);
      return response(id, {
        isError: true,
        content: [
          { type: 'text', text: JSON.stringify({ error: { code: e.code ?? 'UNAVAILABLE', message: e.message } }) },
        ],
      });
    } finally {
      pending.delete(id);
    }
  }
  async function call(tool, args = {}) {
    check(typeof tool === 'string' && names.has('xpectrum_' + tool), 'Unknown command.', 'UNKNOWN_TOOL', 404);
    return data(
      await rpc({
        jsonrpc: '2.0',
        id: randomUUID(),
        method: 'tools/call',
        params: { name: 'xpectrum_' + tool, arguments: args },
      }),
    );
  }
  async function resource(id) {
    check(typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id), 'Invalid resource ID.');
    const r = await rpc({ jsonrpc: '2.0', id: randomUUID(), method: 'resources/list' });
    const item = r.result?.resources.find((r) => r.uri === 'xpectrum://media/' + id);
    check(item, 'Output no longer available.', 'NOT_FOUND', 404);
    return item;
  }
  async function* chunks(id, size) {
    let offset = 0;
    while (offset < size) {
      const part = await call('read', { id, offset, length: 1024 * 1024 });
      const bytes = Buffer.from(part.base64, 'base64');
      check(bytes.length && part.bytes === bytes.length && offset + bytes.length <= size, 'Output length changed.');
      yield bytes;
      offset += bytes.length;
    }
  }
  async function save(id, name, signal) {
    check(dir, 'Grant an output directory with --output-dir.');
    const item = await resource(id);
    const ext =
      typeof name === 'string' && name.match(/\.(wav|aiff?|mp3|mp4|mov|webm|png|csv|json|mid|xpectrum)$/i)?.[0];
    check(
      ext &&
        name.length <= 180 &&
        !/^[. ]|[\\/<>:"|?*\x00-\x1f]/.test(name) &&
        !/^(?:con|nul|prn|aux|com\d|lpt\d)\./i.test(name) &&
        item.name.toLowerCase().endsWith(ext.toLowerCase()),
      'Choose a plain filename with the extension of the generated resource.',
    );
    signal?.throwIfAborted();
    const path = join(dir, name);
    const file = await open(path, 'wx', 0o600);
    try {
      for await (const block of chunks(id, item.size)) {
        signal?.throwIfAborted();
        await file.writeFile(block);
      }
      signal?.throwIfAborted();
      await file.close();
    } catch (e) {
      await file.close().catch(() => {});
      await unlink(path).catch(() => {});
      throw e;
    }
    return { id, name, bytes: item.size };
  }
  // A non-browser process can use ordinary JSON requests and stream exports.
  // This adapter is private to --serve. The public site has no command routes.
  async function http(req, res, base) {
    const path = req.url;
    if (req.method === 'GET' && path === '/openapi.json') {
      return json(res, loopbackSchema(base, contract.openapi, link, dir));
    }
    if (link && path === '/pair' && req.method === 'POST')
      return json(res, link.pair((await readJson(req, 2048)).action));
    if (req.method === 'GET' && path === '/connection') return json(res, connection('status'));
    const file = path.match(/^\/v1\/resources\/([a-f0-9-]+)$/);
    if (req.method === 'GET' && file) {
      const { mimeType, size } = await resource(file[1]);
      res.writeHead(200, {
        'Content-Type': mimeType,
        'Content-Length': String(size),
        'Content-Disposition': 'attachment',
      });
      return pipeline(chunks(file[1], size), res);
    }
    const name = path.match(/^\/v1\/([a-z_]+)$/)?.[1];
    check(req.method === 'POST' && name && name !== 'pair', 'Unknown local operation.', 'NOT_FOUND', 404);
    json(res, await call(name, await readJson(req)));
  }
  return { rpc, http, call, save, acceptsProgress };
}
