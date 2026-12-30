import type { Args } from './catalog';
import { check, get, lockEditor, type Job } from './jobs';
import { current, localFile, recording, stage, summary } from './session';
import { editable, guard, liveRevision } from './console/context';
import { session } from '../lib/console/session';
import { defaults, limits, upperLimit, validate, type Material } from '../lib/sonify/model';
import { editorTarget, revision, SoundRenderer, trackName } from '../lib/sonify/client';
import { readText, readImage } from '../lib/sonify/sources';
import { medium } from '../lib/sonify/classify';
import { checkText } from '../lib/sonify/text';

async function materialFor(args: Args<'sonify'>, job: Job): Promise<{ material: Material; name: string }> {
  const { source } = args;
  const file =
    'fromTrack' in source
      ? recording(source.fromTrack).doc.video?.file
      : 'base64' in source
        ? localFile(source)
        : undefined;
  const kind = file ? medium(file) : undefined;
  if ('fromTrack' in source) check(file, 'That recording has no video.');
  if (kind !== 'video')
    check(args.start === undefined && args.end === undefined, 'Only videos have an input time range.');
  if ('text' in source) return { material: { kind: 'text', text: checkText(source.text) }, name: 'Text' };
  check(file && kind, 'Supply a local image, text file, or video.');
  const name = file.name;
  if (kind === 'image') return { material: await readImage(file, job.signal), name };
  if (kind === 'text') return { material: { kind: 'text', text: await readText(file, job.signal) }, name };
  const { videoLength, readVideo } = await import('../lib/sonify/video');
  const seconds = await videoLength(file, job.signal);
  const from = args.start ?? 0,
    to = args.end ?? Math.min(seconds, from + limits.maxSeconds);
  check(
    from < to && to <= seconds + 0.00001 && to - from <= limits.maxSeconds + 0.00001,
    'Choose up to 300 seconds within the video.',
  );
  const { material } = await readVideo(file, { from, to }, job.signal, (n) =>
    job.update(0.3 * n, 'Reading pictures'),
  );
  return { material, name };
}

// New recordings follow the existing open policy. A layer or mask always
// stages an immutable revision so audio, graph, apply and discard work
// exactly as they do for other editor previews.
export async function sonify(args: Args<'sonify'>, job: Job) {
  editable();
  const sourceState = get();
  const { output } = args;
  const newTrack = output === 'track';
  const target = newTrack ? undefined : editorTarget(sourceState);
  const consoleRevision = liveRevision();
  async function generate() {
    const { material, name } = await materialFor(args, job);
    const s = defaults(material.kind);
    const rate = target?.source.sampleRate ?? 48000;
    if (material.kind === 'video')
      s.seconds = Math.min(limits.maxSeconds, Math.max(limits.minSeconds, material.seconds));
    if (args.settings?.mapping === 'wave') s.low = 20;
    if (args.settings?.mapping === 'bits' || args.settings?.mapping === 'print') {
      s.low = 80;
      s.high = 8000;
    }
    s.high = Math.min(s.high, upperLimit(rate));
    const settings = { ...s, ...args.settings, output };
    validate(material.kind, settings, rate);
    const renderer = new SoundRenderer();
    const result = await renderer
      .prepare(material, settings, target, job.signal, (n) => job.update(0.3 + 0.5 * n, 'Rendering sound'))
      .finally(() => renderer.dispose());
    check(
      !result.unchanged && (result.peak > 0 || output === 'mask'),
      result.note || 'Silent result. Try another mapping.',
    );
    const audio = await revision(result, trackName(name, material.kind), target, job.signal, (n) =>
      job.update(0.8 + 0.2 * n, 'Analyzing sound'),
    );
    job.signal.throwIfAborted();
    return {
      audio,
      options: { preserveSelections: true },
      report: { mapping: settings.mapping, peak: result.peak, note: result.note },
    };
  }
  if (!newTrack) {
    const preview = await stage(job, generate);
    return { ...preview, output, mapping: (preview.report as { mapping: string }).mapping };
  }
  check(session().project.tracks.length < 512, 'Maximum 512 Console tracks.');
  return lockEditor(async () => {
    const { audio, report } = await generate();
    check(
      sourceState.documentId === get().documentId && current(sourceState) === current(),
      'Document changed during sonification.',
      'STALE_REVISION',
    );
    guard(consoleRevision);
    sourceState.openFiles([{ audio }]);
    return { ...summary(audio), track: get().activeRecording, output, mapping: report.mapping, report };
  });
}
