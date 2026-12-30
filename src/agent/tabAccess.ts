import { toolResult } from './protocol';
import { version } from './spec';
import { isName, type Name } from './catalog';
import { useAppStore } from '../store';
import { resources, getBlob, base64, inlineLimit, release } from './resources';
import { liveRevision } from './console/context';
import { current, state } from './session';
import { record, update, type Grant } from './linkState';

// A pairing is a capability for structured commands, never for JavaScript or
// arbitrary JSON-RPC. Additions to the tool catalog must be classified here.
const levels = {
  console_state: 'inspect',
  console_monitor: 'inspect',
  console_presets: 'inspect',
  console_parameters: 'inspect',
  console_notes: 'inspect',
  console_render: 'inspect',
  console_edit: 'preview',
  console_review: 'preview',
  console_history: 'edit',
  console_transport: 'edit',
  console_view: 'edit',
  console_print: 'edit',
  console_export: 'edit',
  state: 'inspect',
  effects: 'inspect',
  features: 'inspect',
  profiles: 'inspect',
  measure: 'inspect',
  meters: 'inspect',
  samples: 'inspect',
  graph: 'inspect',
  analyze: 'inspect',
  audio: 'inspect',
  read: 'inspect',
  release: 'inspect',
  cancel: 'inspect',
  select: 'preview',
  find_similar: 'preview',
  focus: 'preview',
  preview: 'preview',
  place: 'preview',
  gain: 'preview',
  discard: 'preview',
  fingerprint: 'preview',
  open: 'edit',
  sonify: 'edit',
  close: 'edit',
  apply: 'edit',
  match: 'edit',
  history: 'edit',
  separate: 'edit',
  transport: 'edit',
  export: 'edit',
} satisfies Record<Name, Grant['access']>;
const rank = { inspect: 0, preview: 1, edit: 2 };
type Obj = Record<string, unknown>;
type Id = string | number;
export type Message = {
  method: string;
  id?: Id;
  params?: { name?: string; arguments?: Obj; uri?: string; requestId?: Id; _meta?: { progressToken?: Id } };
};
type SendProgress = (event: object) => void;

function minimum(name: Name, args: Obj) {
  if (name === 'sonify' && (args.output === 'layer' || args.output === 'mask')) return 'preview';
  if ((name === 'console_edit' && args.mode === 'apply') || (name === 'console_review' && args.action === 'apply'))
    return 'edit';
  if (name === 'match' && (!args.action || args.action === 'inspect')) return 'inspect';
  if (name === 'fingerprint' && args.action === 'detect') return 'inspect';
  if (name === 'find_similar' && !args.add) return 'inspect';
  return levels[name];
}
// Have clients discover the exact subset granted by the user before planning.
// Some tools are usable with narrower arguments at a lower access level.
export function capabilities(grant: Grant) {
  const restricted: Partial<Record<Name, Obj>> = {
    ...(!grant.media && { console_render: { kind: ['waveform', 'spectrogram', 'levels', 'meters'] } }),
    ...(grant.access === 'preview' && {
      console_edit: { mode: 'preview' },
      console_review: { action: 'discard' },
      sonify: { output: ['layer', 'mask'] },
    }),
    ...(grant.access !== 'edit' ? { match: { action: 'inspect' } } : {}),
    ...(grant.access === 'inspect' ? { fingerprint: { action: 'detect' }, find_similar: { add: false } } : {}),
  };
  // Publish a restricted read path even when the same tool's editing
  // actions need a higher grant. Use the same permission check as RPC.
  const available = (Object.keys(levels) as Name[]).filter((name) => {
    // A restriction can list several allowed values, while minimum()
    // checks a single call. Use an allowed example for discovery only.
    const args = Object.fromEntries(
      Object.entries(restricted[name] ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]),
    );
    return (
      rank[minimum(name, args)] <= rank[grant.access] &&
      (grant.media || (name !== 'audio' && name !== 'export' && name !== 'console_export'))
    );
  });
  return { apiVersion: version, available, restricted };
}
function title(name: Name, args: Obj) {
  if (name === 'console_transport' && typeof args.action === 'string') {
    const mode =
      args.action === 'mode' && typeof args.automationMode === 'string' ? ' · ' + args.automationMode.slice(0, 8) : '';
    return 'Console · ' + args.action.slice(0, 12) + mode;
  }
  if (name === 'preview') {
    const kind = (args.effect as Obj)?.kind;
    if (typeof kind === 'string') return 'Preview · ' + kind.slice(0, 35);
  }
  if (name === 'gain' && typeof args.gainDb === 'number') return 'Gain · ' + args.gainDb + ' dB';
  return name[0].toUpperCase() + name.slice(1).replaceAll('_', ' ');
}
export function tabAccess(grant: Grant, signal: AbortSignal) {
  const issued = new Set<string>();
  let lastMove = -Infinity;
  const running = new Map<Id, AbortController>();
  let ownedJob: string | undefined;
  let generation = 0,
    seen = 0;
  let seenConsole = liveRevision();
  const unsubscribe = useAppStore.subscribe((a, b) => {
    if (
      a.documentId !== b.documentId ||
      a.activeRecording !== b.activeRecording ||
      current(a) !== current(b) ||
      a.selections !== b.selections ||
      a.selectionInverted !== b.selectionInverted ||
      a.recordings !== b.recordings
    )
      generation++;
  });
  signal.addEventListener(
    'abort',
    () => {
      unsubscribe();
      for (const op of running.values()) op.abort();
      // Media handles from this grant cannot be reused by a later client.
      // Keep the staged proposal available for the person in the editor.
      for (const { id } of resources()) if (issued.has(id)) release(id);
      issued.clear();
    },
    { once: true },
  );

  async function handle(m: Message, notify: SendProgress) {
    const { method, id, params = {} } = m;
    if (method === 'notifications/cancelled' && id === undefined) {
      if (params.requestId !== undefined) running.get(params.requestId)?.abort();
      return;
    }
    const response = (result: object) => ({ jsonrpc: '2.0', id, result });
    const error = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (id === undefined || signal.aborted || running.has(id)) return error(-32600, 'Inactive or invalid request');
    if (method === 'resources/list') {
      return response({
        resources: resources()
          .filter((r) => issued.has(r.id))
          .map(({ id: _, ...r }) => r),
      });
    }
    if (method === 'resources/read') {
      const r = resources().find((r) => r.uri === params.uri && issued.has(r.id));
      if (!r) return error(-32002, 'That output is unavailable to this connection.');
      if (r.size > inlineLimit) return error(-32602, 'Use xpectrum_read with the resource ID.');
      return response({ contents: [{ uri: r.uri, mimeType: r.mimeType, blob: await base64(getBlob(r.id)) }] });
    }
    const name = params.name?.startsWith('xpectrum_') ? params.name.slice(9) : '';
    if (method !== 'tools/call' || !isName(name)) return error(-32601, 'Unsupported operation');
    const args = params.arguments ?? {};
    const label = title(name, args);
    const reject = (message: string, code = 'FORBIDDEN') => {
      record(label + ' · ' + (code === 'FORBIDDEN' ? 'Denied' : 'State changed'), true);
      return response({
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }],
      });
    };
    const access = minimum(name, args);
    if (rank[access] > rank[grant.access])
      return reject('This connection requires ' + access + ' permission for ' + name + '.');
    if (
      (name === 'audio' ||
        name === 'export' ||
        name === 'console_export' ||
        (name === 'console_render' &&
          !['levels', 'waveform', 'spectrogram', 'meters'].includes(args.kind as string))) &&
      !grant.media
    )
      return reject('The user has not enabled sharing clips or media exports.');
    if ((name === 'read' || name === 'release') && !issued.has(String(args.id)))
      return reject('Use only outputs generated by this connection.');
    if (name === 'cancel' && (!ownedJob || args.jobId !== ownedJob))
      return reject('Cannot cancel a task started outside this connection.');
    const consoleCommand = name.startsWith('console_');
    if (
      access !== 'inspect' &&
      (consoleCommand || name === 'open' || (name === 'sonify' && access === 'edit')) &&
      seenConsole !== liveRevision() &&
      args.ifConsoleRevision !== liveRevision()
    )
      return reject('The Console changed. Read console_state before continuing.', 'STALE_REVISION');
    if (access !== 'inspect' && (!consoleCommand || name === 'console_print') && seen !== generation)
      return reject('The editor changed since your last command. Read state before continuing.', 'STALE_REVISION');
    const atRequest = generation;
    const initialRevision = liveRevision();
    const input =
      consoleCommand && access !== 'inspect'
        ? { ...args, ifConsoleRevision: args.ifConsoleRevision ?? initialRevision }
        : args;
    const controller = new AbortController();
    running.set(id, controller);
    const token = params._meta?.progressToken;
    let task: string | undefined;
    try {
      const result = await toolResult(
        name,
        input,
        controller.signal,
        (p) => {
          if (signal.aborted) return;
          task = ownedJob = p.jobId;
          update({ task: { name: label, progress: p.progress, phase: p.phase } });
          if ((typeof token === 'string' || typeof token === 'number') && p.progress > 0 && p.progress < 1)
            notify({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: { progressToken: token, progress: p.progress, total: 1, message: p.phase },
            });
        },
        signal,
      );
      if (signal.aborted) return;
      const failed = 'isError' in result && !!result.isError;
      if (!failed) {
        const data = result.structuredContent as Obj;
        if (name === 'console_state' || (access !== 'inspect' && consoleCommand)) seenConsole = String(data.revision);
        else if (access !== 'inspect' && initialRevision === seenConsole) seenConsole = liveRevision();
        if (name === 'state') seen = atRequest;
        else if (access !== 'inspect' && (!consoleCommand || name === 'console_print')) seen = generation;
        if (data?.resource) {
          const keep = new Set(resources().map((r) => r.id));
          for (const key of issued) if (!keep.has(key)) issued.delete(key);
          issued.add((data.resource as { id: string }).id);
        }
        if (name === 'release') issued.delete(String(args.id));
        if (data?.previewId && ['preview', 'gain', 'place', 'fingerprint', 'sonify'].includes(name)) {
          const s = state();
          const start = s.selection.regions[0]?.start ?? s.playback.seconds;
          if (s.preview?.previewId === data.previewId)
            update({
              review: {
                id: s.preview.previewId,
                label,
                start,
                sourceLength: current().duration,
                duration: s.preview.duration,
              },
            });
        }
      }
      if (
        failed ||
        ![
          'state',
          'console_state',
          'console_monitor',
          'console_presets',
          'console_parameters',
          'console_notes',
          'read',
          'release',
          'profiles',
          'features',
          'effects',
        ].includes(name)
      ) {
        // Continuous movement is part of the same visible gesture. A
        // bounded activity update keeps the shared tab responsive.
        const moving = name === 'console_transport' && (args.action === 'move' || args.action === 'expression');
        if (!moving || failed || performance.now() - lastMove >= 500) {
          if (moving) lastMove = performance.now();
          record(label, failed);
        }
      }
      return response(result);
    } finally {
      running.delete(id);
      if (task && ownedJob === task) {
        ownedJob = undefined;
        if (!signal.aborted) update({ task: undefined });
      }
    }
  }
  return handle;
}
