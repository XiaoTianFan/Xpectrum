import { z } from 'zod';
import { call } from './commands';
import { failure, check, type JobOptions } from './jobs';
import { getBlob, resources, base64, inlineLimit, type Resource } from './resources';
import { isName, type Name } from './catalog';
import { prefix, tools, instructions, version } from './spec';

function command(name: unknown) {
  const tool = typeof name === 'string' && name.startsWith(prefix) ? name.slice(prefix.length) : null;
  return isName(tool) ? tool : undefined;
}

// Media appears once, in a native MCP block. Structured metadata retains
// the resource handle for clients that cannot consume audio or images.
export async function toolResult(
  name: Name,
  input: unknown,
  signal?: AbortSignal,
  onProgress?: JobOptions['onProgress'],
  connection?: AbortSignal,
) {
  try {
    const result = await call(name, input, { signal, onProgress, connection });
    let structuredContent: object = result;
    const content: object[] = [];
    if (
      (name === 'audio' || name === 'graph' || name === 'console_render') &&
      'base64' in result &&
      typeof result.base64 === 'string'
    ) {
      const { base64: data, ...meta } = result as { base64: string; resource: Resource };
      structuredContent = meta;
      content.push({
        type: meta.resource.mimeType.startsWith('audio/') ? 'audio' : 'image',
        data,
        mimeType: meta.resource.mimeType,
      });
    } else if ('resource' in result) {
      const { uri, name, mimeType, size } = result.resource as Resource;
      content.push({ type: 'resource_link', uri, name, mimeType, size });
    }
    content.unshift({ type: 'text', text: JSON.stringify(structuredContent) });
    return { structuredContent, content };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: failure(error) }) }] };
  }
}

const rpcId = z.union([z.string().max(512), z.int()]);
const request = z.looseObject({
  jsonrpc: z.literal('2.0'),
  method: z.string(),
  id: rpcId.optional(),
  params: z.looseObject({}).optional(),
});
const requests = new Map<string | number, AbortController>();
const known = ['2025-11-25', '2025-06-18'];
const jsonrpc = '2.0';
function error(id: string | number | null, code: number, message: string) {
  return { jsonrpc, id, error: { code, message } };
}
// In-page transport. The optional paired tab uses its own capability checks
// and request map in tabAccess before reaching the same typed tool handlers.
export type Notify = (message: {
  jsonrpc: '2.0';
  method: 'notifications/progress';
  params: {
    progressToken: number | string;
    progress: number;
    total: number;
    message: string;
  };
}) => void;
export async function rpc(input: unknown, notify?: Notify) {
  const parsed = request.safeParse(input);
  if (!parsed.success) return error(null, -32600, 'Invalid request');
  const { id, method, params = {} } = parsed.data;
  if (id === undefined) {
    if (method === 'notifications/cancelled') {
      const cancel = rpcId.safeParse(params.requestId);
      if (cancel.success) requests.get(cancel.data)?.abort();
    }
    return undefined;
  }
  if (requests.has(id)) return error(id, -32600, 'Request ID is already in use');
  const controller = new AbortController();
  requests.set(id, controller);
  try {
    let result: unknown;
    switch (method) {
      case 'initialize': {
        const desired = String(params.protocolVersion);
        result = {
          protocolVersion: known.includes(desired) ? desired : known[0],
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
          serverInfo: { name: 'xpectrum', title: 'Xpectrum local audio editor', version },
          instructions,
        };
        break;
      }
      case 'ping':
        result = {};
        break;
      case 'tools/list':
        result = { tools: tools() };
        break;
      case 'tools/call': {
        const name = command(params.name);
        if (!name) return error(id, -32602, 'Unknown Xpectrum tool');
        const meta = z.looseObject({ progressToken: rpcId }).safeParse(params._meta);
        const progress: JobOptions['onProgress'] =
          notify && meta.success
            ? ({ progress, phase }) =>
                notify({
                  jsonrpc,
                  method: 'notifications/progress',
                  params: { progressToken: meta.data.progressToken, progress, total: 1, message: phase },
                })
            : undefined;
        result = await toolResult(name, params.arguments, controller.signal, progress);
        break;
      }
      case 'resources/list':
        result = { resources: resources().map(({ id: _, ...meta }) => meta) };
        break;
      case 'resources/templates/list':
        result = { resourceTemplates: [] };
        break;
      case 'resources/read': {
        const item = resources().find((r) => r.uri === params.uri);
        if (!item) return error(id, -32002, 'No such resource in this tab');
        if (item.size > inlineLimit)
          return error(id, -32602, 'Use xpectrum_read with id ' + item.id + ' for chunked reads above 8 MiB.');
        result = { contents: [{ uri: item.uri, mimeType: item.mimeType, blob: await base64(getBlob(item.id)) }] };
        break;
      }
      default:
        return error(id, -32601, 'Method not found');
    }
    return { jsonrpc, id, result };
  } catch (e) {
    return error(id, -32603, failure(e).message);
  } finally {
    requests.delete(id);
  }
}

export async function register(registry: Registry, modern: boolean, prepare: () => Promise<unknown>) {
  const records = tools();
  const settled = await Promise.allSettled(
    records.map(async (spec) => {
      const { name, title, description, inputSchema, outputSchema, annotations } = spec;
      const tool = command(name);
      check(tool, 'Unknown tool.');
      const { readOnlyHint } = annotations;
      if (modern) {
        await registry.registerTool({
          name,
          naturalLanguageProperties: {
            title,
            description,
            inputSchema,
            outputSchema,
            annotations: {
              readOnlyHint,
              untrustedContentHint: true,
              consequentialHint: !readOnlyHint,
            },
          },
          execute: async (input: unknown, options?: { signal?: AbortSignal }) => {
            await prepare();
            return call(tool, input, { signal: options?.signal });
          },
        });
      } else {
        await registry.registerTool({
          name,
          title,
          description,
          inputSchema,
          annotations: { readOnlyHint, untrustedContentHint: true, consequentialHint: !readOnlyHint },
          execute: async (input: unknown, client?: { signal?: AbortSignal }) => {
            await prepare();
            return toolResult(tool, input, client?.signal);
          },
        });
      }
    }),
  );
  return {
    available: true,
    registered: settled.filter((r) => r.status === 'fulfilled').length,
    failed: records.filter((_, i) => settled[i].status === 'rejected').map((s) => s.name),
  };
}
export type Registry = {
  registerTool: (tool: object) => void | Promise<void>;
  waitForToolsUntil?: (promise: Promise<unknown>) => void;
};
