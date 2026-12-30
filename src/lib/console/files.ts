import { create } from 'zustand';
import { useAppStore } from '../../store';
import { stopLiveInput } from '../audioSession';
import type { ImportedRecording } from '../recordings';
import { AudioImportError, SilentVideoError, importRecording } from '../importAudio';
import { medium } from '../sonify/classify';
import { openSession, popup } from './actions';
import { stopConsole } from './transport';

type Status = { progress: string | null; fileName: string; controller: AbortController | null };
export const useImportStatus = create<Status>(() => ({ progress: null, fileName: '', controller: null }));
const setProgress = (progress: string) => useImportStatus.setState({ progress });

export function cancelImport() {
  const { controller } = useImportStatus.getState();
  if (controller) {
    controller.abort();
    setProgress('Cancelling…');
  }
}

export type Drop = { time: number; lane?: string };
export async function openMedia(files: File[], track?: number, drop?: Drop) {
  const { openFiles, setIsProcessing, setProcessingWarning, isProcessing } = useAppStore.getState();
  if (!files.length || isProcessing || useImportStatus.getState().controller) return;
  if (files.length === 1 && /\.xpectrum$/i.test(files[0].name)) {
    if (drop?.lane) return setProcessingWarning('Use Open session to load a project. Choose a media file for this track.');
    return openSession(files[0]);
  }
  if (
    track !== undefined &&
    useAppStore.getState().audioHistory.length > 1 &&
    !window.confirm('Switch tracks and discard the edit history? Export your changes first.')
  )
    return;
  // Release the device as soon as a file is chosen, before decoding or
  // waiting for the live controls to unmount. Cancelling the picker keeps it.
  stopLiveInput();
  stopConsole();
  const controller = new AbortController();
  useImportStatus.setState({ controller });
  const { signal } = controller;
  const results: ImportedRecording[] = [];
  const creative: File[] = [];
  const failures: string[] = [];
  try {
    setIsProcessing(true);
    setProcessingWarning(null);
    // Decode sequentially to bound temporary memory. Cancellation leaves
    // the open set untouched. One bad file does not lose the other mixes.
    for (const [i, file] of files.entries()) {
      const kind = medium(file);
      if (track === undefined && (kind === 'image' || kind === 'text')) {
        creative.push(file);
        continue;
      }
      useImportStatus.setState({ fileName: file.name });
      const phase = (label: string) => {
        const step = files.length > 1 ? i + 1 + ' / ' + files.length + ' · ' + label : label;
        setProgress(step);
        return { signal, update: (part: number) => setProgress(step + ' · ' + Math.round(part * 100) + '%') };
      };
      try {
        const result = await importRecording(file, phase, track);
        if (signal.aborted) return;
        if (drop)
          result.placement = { time: drop.time, lane: files.length === 1 ? drop.lane : undefined, dropped: true };
        results.push(result);
      } catch (error) {
        if (signal.aborted) return;
        if (track === undefined && error instanceof SilentVideoError) {
          creative.push(file);
          continue;
        }
        const reason =
          error instanceof AudioImportError
            ? error.message
            : 'This recording could not be analyzed. Try a shorter excerpt or a lower sample rate to reduce memory use.';
        failures.push(files.length > 1 ? file.name + ' — ' + reason : reason);
      }
    }
    if (results.length) openFiles(results, track !== undefined);
    if (failures.length)
      setProcessingWarning(failures[0] + (failures.length > 1 ? ' (' + failures.length + ' files skipped)' : ''));
  } finally {
    useImportStatus.setState({ controller: null, progress: null, fileName: '' });
    setIsProcessing(false);
  }
  if (creative.length && !signal.aborted) popup('sonify', {
    files: creative, drop: drop && { time: drop.time, lane: files.length === 1 ? drop.lane : undefined },
  });
}
