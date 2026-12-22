import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Library } from '../../lib/console/model';
import { renderChannel, warmMixdown } from '../../lib/console/prepare';
import type { MixJob } from '../../lib/console/mixdown';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { exportRecording } from '../../lib/exportAudio';
import type { MovieFormat } from '../../lib/export/movie';
import type { Peak } from '../../lib/export/mixDetector';
import { fileGain, measureMix, type Adjustment } from '../../lib/export/mixLevels';
import type { ExportOptions } from '../../lib/export/pcm';
import type { PrepareAudition } from '../ExportAudition';
import { useDownload } from '../ExportFile';
import { useAppStore } from '../../store';

type Rendered = { job: MixJob; audio: PcmAudio; levels: Map<string, Peak> };
export type LevelReport = { before: number; gain: number; unit: string };
type Progress = { label: string; percent: number };

// One immutable floating-point mix per open dialog. Changing a filename,
// encoder, gain, channel matrix or output rate doesn't re-run the console.
// The cache never enters the project, undo stack or Editor document list.
export function useMixdown(
  job: MixJob | undefined,
  library: Library,
  options: ExportOptions,
  level: Adjustment,
  movieFormat: MovieFormat,
  name: string,
  dialog: RefObject<HTMLDialogElement>,
) {
  const cached = useRef<Rendered>();
  const task = useRef<AbortController>();
  const [report, showReport] = useState<LevelReport>();
  const [progress, showProgress] = useState<Progress>();
  const [error, warn] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const { download, clear, deliver } = useDownload();

  useEffect(warmMixdown, []);
  useEffect(
    () => () => {
      task.current?.abort();
      cached.current = undefined;
    },
    [job],
  );
  useEffect(() => {
    warn('');
    clear();
  }, [job, name, options, level, movieFormat]);
  useEffect(() => showReport(undefined), [job, options, level]);

  const prepare = useCallback<PrepareAudition>(
    async (signal, step) => {
      signal.throwIfAborted();
      if (!job) throw new Error('Choose a valid mix range.');
      const { plan, channel, first, end } = job;
      const normalize = level.mode === 'true' || level.mode === 'sample';
      const share = normalize ? 0.78 : 1;
      if (cached.current?.job !== job) {
        const range = first ? { start: first / plan.rate, end: end / plan.rate } : undefined;
        const result = await renderChannel(plan, library, channel, signal, (p) => step(p * share), range);
        signal.throwIfAborted();
        cached.current = { job, audio: result.audio, levels: new Map() };
      }
      const { audio, levels } = cached.current;
      let peak: Peak;
      if (normalize) {
        const key = options.channel + '-' + options.rate;
        peak = levels.get(key);
        if (!peak || (level.mode === 'true' && peak.truePeak === undefined)) {
          peak = await measureMix(audio, options, level.mode === 'true', signal, (p) => step(share + (1 - share) * p));
          signal.throwIfAborted();
          levels.set(key, peak);
        }
      }
      const gain = fileGain(level, peak, options);
      if (peak)
        showReport({
          before: level.mode === 'true' ? peak.truePeak : peak.sample,
          gain,
          unit: level.mode === 'true' ? 'dBTP' : 'dBFS',
        });
      step(1);
      return { audio, options: gain === 1 ? options : { ...options, gain } };
    },
    [job, library, level, options],
  );

  function cancel() {
    task.current?.abort();
  }
  async function run() {
    if (!job || task.current || previewing || !name.trim()) return;
    const app = useAppStore.getState();
    if (app.isProcessing) {
      warn('Finish the current operation first.');
      return;
    }
    const controller = (task.current = new AbortController());
    const { signal } = controller;
    warn('');
    app.setIsProcessing(true);
    let last = -1;
    const progress = (label: string, value: number) => {
      const percent = Math.round(Math.min(100, value));
      if (!signal.aborted && percent !== last) {
        last = percent;
        showProgress({ label, percent });
      }
    };
    try {
      const renderPart = cached.current?.job === job ? 20 : 65;
      progress('Rendering', 0);
      const ready = await prepare(signal, (p) => progress('Rendering', renderPart * p));
      signal.throwIfAborted();
      const stats = { saturated: 0 };
      const write = (percent: number) => progress('Encoding', renderPart + ((100 - renderPart) * percent) / 100);
      const blob = job.picture
        ? await (
            await import('../../lib/export/movie')
          ).exportMovie(
            job.picture,
            ready.audio,
            [],
            { ...ready.options, exactDuration: job.picture.trimmed },
            movieFormat,
            signal,
            write,
            undefined,
            stats,
          )
        : await exportRecording(ready.audio, [], ready.options, signal, write, stats);
      signal.throwIfAborted();
      if (!dialog.current?.open) return;
      deliver(dialog.current, blob, name, job.picture ? movieFormat : options.format, stats.saturated);
    } catch (e) {
      if (!signal.aborted) warn((e as Error).message || 'The file could not be encoded. Try a shorter range.');
    } finally {
      task.current = undefined;
      showProgress(undefined);
      app.setIsProcessing(false);
    }
  }
  return { run, cancel, prepare, progress, previewing, setPreviewing, download, error, report };
}
