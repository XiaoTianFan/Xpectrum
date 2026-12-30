import { catalog, isName, type Args, type Name } from './catalog';
import { AgentError, check, failure, runJob, status, cancel, type Job, type JobOptions } from './jobs';
import {
  active,
  apply,
  closeTrack,
  current,
  discard,
  focus,
  history,
  importBytes,
  openFiles,
  revision,
  state,
  transport,
} from './session';
import { select, similar } from './regions';
import { profiles, effects } from './recipes';
import { gain, preview, placeSelection, separate } from './edits';
import { listen, exportFile } from './media';
import { samples } from './plots';
import { graph } from './graph';
import { features, analyze, measure, meters } from './readings';
import { match, fingerprint } from './matching';
import { read, release } from './resources';

// Keep the lazy boundary, but avoid a fresh browser module-loading task on
// every point edit while the transport is running. Retry a failed preload.
let consoleModule: Promise<typeof import('./console/commands')> | undefined;
const consoleTools = () =>
  (consoleModule ??= import('./console/commands').catch((error) => {
    consoleModule = undefined;
    throw error;
  }));
const commands: { [N in Name]: (args: Args<N>, job: Job) => object | Promise<object> } = {
  console_state: async (a) => (await consoleTools()).state(a),
  console_monitor: async (a, j) => (await consoleTools()).monitor(a, j),
  console_presets: async () => (await consoleTools()).presets(),
  console_parameters: async (a) => (await consoleTools()).parameters(a),
  console_notes: async (a) => (await consoleTools()).notes(a),
  console_edit: async (a, j) => (await consoleTools()).edit(a, j),
  console_review: async (a, j) => (await consoleTools()).review(a, j),
  console_history: async (a) => (await consoleTools()).undo(a),
  console_view: async (a) => (await consoleTools()).view(a),
  console_transport: async (a, j) => (await consoleTools()).control(a, j),
  console_render: async (a, j) => (await consoleTools()).audition(a, j),
  console_export: async (a, j) => (await consoleTools()).output(a, j),
  console_print: async (a, j) => (await consoleTools()).print(a, j),
  state: (args) => state(args.points, true),
  open: importBytes,
  sonify: async (args, job) => (await import('./sonify')).sonify(args, job),
  focus: (args) => focus(args.track),
  close: closeTrack,
  history,
  transport,
  select: (args) => {
    select(args, active());
    return state().selection;
  },
  find_similar: (args, job) => similar(args, active(), job),
  place: placeSelection,
  profiles,
  effects,
  preview,
  gain,
  apply,
  discard: (args) => discard(args.previewId),
  separate,
  match,
  fingerprint,
  features,
  analyze,
  measure,
  meters,
  audio: listen,
  graph,
  samples,
  export: exportFile,
  read,
  release: (args) => release(args.id),
  cancel: (args) => cancel(args.jobId),
};
const lightweight = new Set<Name>([
  'state',
  'console_state',
  'console_monitor',
  'console_parameters',
  'console_presets',
  'console_notes',
  'features',
  'effects',
  'profiles',
  'read',
  'release',
  'cancel',
]);

// All protocols return detached JSON. An agent cannot mutate a live store,
// a metering buffer, a preset, or an undo entry through a result reference.
export function detach<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v)),
  );
}
async function dispatch<N extends Name>(name: N, raw: unknown, options: JobOptions) {
  const { signal } = options;
  signal?.throwIfAborted();
  check(isName(name), 'Unknown Xpectrum tool.', 'UNKNOWN_TOOL');
  const parsed = catalog[name].schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 10).map((e) => ({ path: e.path.join('.'), message: e.message }));
    throw new AgentError('INVALID_ARGUMENT', issues[0].path + ' ' + issues[0].message, issues);
  }
  const args = parsed.data as Args<N>;
  if ('ifRevision' in args && args.ifRevision !== undefined)
    check(
      revision(current()) === args.ifRevision,
      'Source changed. Read state and review the new version.',
      'STALE_REVISION',
    );
  const run = async (job: Job) => commands[name](args, job);
  // A fader stream has its own synchronous recorder. Keep it responsive
  // while rendering a frozen A/B snapshot. Never interleave with edits.
  const action = name === 'console_transport' && (args as Args<'console_transport'>).action;
  const realtime =
    action &&
    ['adjust', 'begin', 'move', 'release', 'keys', 'expression'].includes(action) &&
    (!status() || status().name === 'console_render');
  if (lightweight.has(name) || realtime)
    return run({ connection: options.connection, signal: signal ?? new AbortController().signal, update: () => {} });
  return runJob(name, options, run);
}
export async function call(name: Name, args: unknown = {}, options: JobOptions = {}) {
  try {
    return detach(await dispatch(name, args, options));
  } catch (error) {
    const { code, message, details } = failure(error);
    throw new AgentError(code, message, details);
  }
}
export async function open(files: File | File[] | FileList, options: JobOptions = {}) {
  try {
    check(files, 'Provide a local File or list of Files.');
    const items = Array.from(files instanceof File ? [files] : files).map((file) => ({ file }));
    return detach(await runJob('open', options, (job) => openFiles(items, job)));
  } catch (error) {
    const { code, message, details } = failure(error);
    throw new AgentError(code, message, details);
  }
}
