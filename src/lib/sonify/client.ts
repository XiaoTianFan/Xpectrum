import RenderWorker from './render.worker.ts?worker&inline';
import type { AppState, AudioHistoryState, SelectionArea } from '../../store';
import { refreshRegions } from '../audioEngine';
import { analyze } from '../console/documents';
import { PcmAudio, residentBlock } from '../dsp/pcm';
import { selectionSpans } from '../dsp/playbackLoop';
import { limits, type Material, type Render, type Report, type Request, type Settings } from './model';
import { typeset } from './sources';

export type Target = {
  source: AudioHistoryState;
  start: number;
  end: number;
  regions: SelectionArea[];
  inverted: boolean;
  hardness: number;
};

export function editorTarget(state: AppState): Target | undefined {
  const source = state.audioHistory[state.currentHistoryIndex];
  if (!source) return;
  const regions = state.selections;
  const inverted = !!regions.length && state.selectionInverted;
  const length = source.audioBuffer.length;
  const spans = !inverted && regions.length ? selectionSpans(regions, length) : [];
  return {
    source,
    regions,
    inverted,
    hardness: state.hardness,
    start: spans[0]?.start ?? 0,
    end: spans.at(-1)?.end ?? length,
  };
}

export function targetDuration(target: Target) {
  return (target.end - target.start) / target.source.sampleRate;
}

export function targetAudio(target: Target) {
  const {
    start,
    end,
    source: { audioBuffer: pcm },
  } = target;
  const count = end - start;
  if (count > limits.maxSamples || count / pcm.sampleRate > limits.maxSeconds)
    throw Error(
      'Select a shorter section in the editor. This render supports up to ' +
        Math.floor(Math.min(limits.maxSeconds, limits.maxSamples / pcm.sampleRate)) +
        ' seconds.',
    );
  return pcm.planes.map((_, channel) => pcm.sharedView(channel, start, count) ?? pcm.read(channel, start, count));
}

// Keep a warm worker per dialog. Reuse the decoded input and immutable
// dry span. An interrupted render never blocks the next parameter change.
export class SoundRenderer {
  private worker?: Worker;
  private source?: Material;
  private target?: Target;
  private cancel?: () => void;

  dispose() {
    this.cancel?.();
    this.worker?.terminate();
    this.worker = undefined;
    this.source = undefined;
    this.target = undefined;
    this.cancel = undefined;
  }

  async prepare(
    material: Material,
    s: Settings,
    target: Target | undefined,
    signal: AbortSignal,
    update: Report,
  ) {
    signal.throwIfAborted();
    if (this.cancel) this.dispose();
    if (material.kind === 'text' && s.mapping === 'print')
      material = { ...material, glyphs: typeset(material.text, s.weight) };
    const job: Partial<Request> = { settings: s };
    if (material !== this.source) job.material = material;
    const transfer: Transferable[] = [];
    if (s.output !== 'track' && (!target || this.target !== target)) {
      if (!target) throw Error('Open a recording to edit first.');
      const dry = targetAudio(target);
      const {
        start,
        regions,
        inverted,
        hardness,
        source: { audioBuffer: pcm },
      } = target;
      job.edit = { start, length: pcm.length, rate: pcm.sampleRate, dry, regions, inverted, hardness };
      for (const p of dry) if (p.buffer instanceof ArrayBuffer) transfer.push(p.buffer);
    }

    // Inline the worker in this lazy tool. No separate module has to be
    // revalidated under cross-origin isolation on subsequent WebKit loads.
    const worker = (this.worker ??= new RenderWorker());
    let cancel: () => void;
    try {
      return await new Promise<Render>((resolve, reject) => {
        cancel = this.cancel = () => reject(signal.reason ?? new DOMException('Closed', 'AbortError'));
        signal.addEventListener('abort', cancel, { once: true });
        worker.onmessage = ({ data }) => {
          if (data.error) reject(Error(data.error));
          else if (data.result) {
            this.target = target;
            this.source = material;
            resolve(data.result);
          } else update(data.part);
        };
        worker.onerror = worker.onmessageerror = () =>
          reject(Error('Could not run the sound renderer. Reload the studio and try again.'));
        worker.postMessage(job, transfer);
      });
    } catch (error) {
      if (this.worker === worker) this.dispose();
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
      if (this.cancel === cancel) this.cancel = undefined;
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
    }
  }
}

export function trackName(name: string, kind: Material['kind']) {
  const safe = name
    .replace(/\.[^.]*$/, '')
    .replace(/[\x00-\x1f/\\:*?"<>|]/g, ' ')
    .trim()
    .slice(0, 110);
  return (safe || (kind === 'text' ? 'Text' : 'Media')) + ' – sound.wav';
}

export async function revision(
  result: Render,
  name: string,
  target: Target | undefined,
  signal: AbortSignal,
  update: Report,
): Promise<AudioHistoryState> {
  signal.throwIfAborted();
  if (!target) {
    const pcm = PcmAudio.fromChannels(result.planes.map(residentBlock), result.rate);
    return analyze(pcm, name, signal, update);
  }
  const { source, start, end } = target;
  const pcm = source.audioBuffer.withPatches([{ start, samples: result.planes }]);
  const refreshed = await refreshRegions(source, pcm, [{ start, end }], { signal, update });
  signal.throwIfAborted();
  let clippedSamples = 0;
  for (const channel of result.planes)
    for (let i = 0; i < channel.length; i++) if (Math.abs(channel[i]) > 1) clippedSamples++;
  return {
    ...source,
    ...refreshed,
    operation: {
      id: crypto.randomUUID(),
      type: 'sonify',
      createdAt: Date.now(),
      selectionCount: target.regions.length,
      clippedSamples,
    },
  };
}
