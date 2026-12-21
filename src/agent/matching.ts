import { useAppStore } from '../store';
import { measureLevels, trackLevels } from '../lib/analysis/measureLevels';
import { planMatch, matchedDb } from '../lib/loudnessMatch';
import { exactSearch, type Offset, type Alignment, type Search } from '../lib/processors/alignment';
import { matchTimeline } from '../lib/processors/matchTimeline';
import { renderMatch, type RenderMatch } from '../lib/processors/renderMatch';
import { sendTake } from '../lib/processors/sendTake';
import type { PcmAudio } from '../lib/dsp/pcm';
import { generatePrivateEmbedKeyToken } from '../lib/watermarkEngine';
import { detectRevision, fingerprintRevision } from '../lib/watermarkCommand';
import { get, check, type Job } from './jobs';
import type { Args } from './catalog';
import { stage, resolve, recording } from './session';

async function timing(inputs: { id: number; audio: PcmAudio }[], reference: number, options: Search, job: Job) {
  const worker = new Worker(new URL('../lib/processors/align.worker.ts', import.meta.url), { type: 'module' });
  let stop: () => void;
  const anchor = inputs.find((x) => x.id === reference);
  const others = inputs.filter((x) => x !== anchor);
  const match: Alignment = { reference, options, offsets: { [reference]: { seconds: 0, score: 1 } }, choices: {} };
  try {
    return await new Promise<Alignment>((resolve, reject) => {
      let next = 0;
      stop = () => reject(job.signal.reason);
      job.signal.addEventListener('abort', stop, { once: true });
      worker.onerror = worker.onmessageerror = () => reject(Error('Could not align these recordings.'));
      worker.onmessage = ({ data }: MessageEvent<Offset[]>) => {
        const { id } = others[next++];
        if (data?.length) {
          match.offsets[id] = data[0];
          match.choices[id] = data;
        }
        job.update(next / others.length);
        if (next === others.length) resolve(match);
        else
          try {
            sendTake(worker, others[next].audio, false, options);
          } catch (error) {
            reject(error);
          }
      };
      sendTake(worker, anchor.audio, true, options);
      sendTake(worker, others[0].audio, false, options);
    });
  } finally {
    job.signal.removeEventListener('abort', stop);
    worker.terminate();
  }
}

export async function match(args: Args<'match'>, job: Job) {
  const { mode, reference, action, search } = args;
  const s = get();
  recording(reference);
  if (action === 'off') {
    if (mode === 'time') useAppStore.setState({ alignment: null, alignmentPreview: null });
    else s.setLoudnessMatch(null);
    return { mode, action };
  }
  check(s.recordings.length > 1, 'Open two recordings to compare.');
  const inputs = s.recordings.map(({ id }) => {
    const { doc, source } = recording(id);
    return { id, audio: source.audioBuffer, manual: doc.volumeDb };
  });
  const scan: Job = {
    signal: job.signal,
    update: (p) => job.update(action === 'render' ? p * 0.5 : p, 'Matching ' + mode),
  };
  let plan: RenderMatch, info: object, commit: () => void;
  if (mode === 'loudness') {
    check(!search, 'Search settings only apply to time alignment.');
    await measureLevels(
      inputs.map((i) => i.audio),
      job.signal,
      scan.update,
    );
    const sources = inputs.map((s) => ({ ...s, level: trackLevels.get(s.audio) }));
    const level = planMatch(sources, reference, s.loudnessMatch);
    check(level, 'Choose two audible, unmuted recordings with measurable loudness.');
    info = {
      targetLufs: level.target,
      trim: level.trim,
      reduction: level.reduction,
      tracks: sources.map((t) => ({
        track: t.id,
        lufs: t.level?.lufs,
        matched: level.gains.has(t.id),
        playbackDb: matchedDb(level, t.id, t.audio, t.manual),
      })),
    };
    commit = () => s.setLoudnessMatch(level);
    plan = { level };
  } else {
    const alignment = await timing(inputs, reference, { ...exactSearch, ...search }, scan);
    const time = matchTimeline(inputs, alignment);
    check(time.lanes.length > 1, 'No matching passages. Broaden the search or lower fit.', 'NO_MATCH');
    info = {
      duration: time.duration,
      tracks: time.lanes.map(({ id, start, end, offset, pins, highlights }) => ({
        track: id,
        start,
        end,
        score: offset.score,
        offsetSeconds: offset.seconds,
        pins,
        highlights,
        candidates: alignment.choices[id]?.map(({ seconds, score, overlap }) => ({ seconds, score, overlap })),
      })),
    };
    commit = () => useAppStore.setState({ alignment, alignmentPreview: null });
    plan = { time };
  }
  job.signal.throwIfAborted();
  check(
    get().recordings === s.recordings &&
      !get().isProcessing &&
      inputs.every(({ id, audio, manual }) => {
        const r = recording(id);
        return r.source.audioBuffer === audio && r.doc.volumeDb === manual;
      }),
    'Recordings changed during matching.',
    'STALE_REVISION',
  );
  if (action === 'playback') commit();
  if (action === 'render') await renderMatch(plan, job.signal, (n) => job.update(0.5 + n * 0.5, 'Rendering match'));
  return { reference, mode, action, ...info };
}

export async function fingerprint(args: Args<'fingerprint'>, job: Job) {
  const { action, detectorToken, payload, strength, redundancy, minFrequency, maxFrequency } = args;
  const config = get().fingerprint;
  if (action === 'embed') {
    check(
      !detectorToken && payload && args.version === 'current' && args.track === undefined && !args.previewId,
      'Provide a payload and use the active recording to embed.',
    );
    check(new TextEncoder().encode(payload).length <= 24, 'Payload exceeds 24 UTF-8 bytes.');
    const settings = {
      payload,
      strength: strength ?? config.strength,
      redundancy: redundancy ?? config.redundancy,
      minFrequency: minFrequency ?? config.minFrequency,
      maxFrequency: maxFrequency ?? config.maxFrequency,
    };
    return stage(job, async (source) => {
      // Never expose or use an existing private signing identity on behalf of a visitor.
      const privateEmbedKey = await generatePrivateEmbedKeyToken();
      job.signal.throwIfAborted();
      const { audio, verification, publicDetectorToken } = await fingerprintRevision(
        source,
        { ...settings, privateEmbedKey, publicDetectorToken: '' },
        job,
      );
      check(
        audio,
        'Watermark did not survive verification. Use a longer recording or adjust the band.',
        'PROCESSING_FAILED',
      );
      return {
        audio,
        options: { preserveSelections: true },
        report: { status: 'verified', confidence: verification.confidence, detectorToken: publicDetectorToken },
      };
    });
  }
  check(
    !payload && !strength && !redundancy && !minFrequency && !maxFrequency,
    'Detection uses settings from the public detector token.',
  );
  const token = detectorToken ?? config.publicDetectorToken;
  check(token, 'Provide a public detector token or configure one in the editor.');
  const { audio, info } = resolve(args);
  const result = await detectRevision(audio, config, token, job.signal);
  job.signal.throwIfAborted();
  const { status, confidence, bitErrorRate, validAuth, detectedBits, totalBits } = result;
  return { ...info, status, confidence, bitErrorRate, validAuth, detectedBits, totalBits, payload: result.payload };
}
