import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { PcmAudio } from '../dsp/pcm';
import { defaults, overlay, type Options, type Feature, type Result } from './model';
import { trackLevels } from './measureLevels';
import { run } from './run';

export type Session = {
  options: Options;
  result?: Result;
  visible: Feature[];
  lane: Feature | null;
  progress: number | null;
  error?: string;
  change: (patch: Partial<Options>) => void;
  toggle: (id: Feature) => void;
  hide: () => void;
  start: () => Promise<void>;
  cancel: () => void;
};

function session(audio?: PcmAudio) {
  let job: AbortController | undefined;
  return createStore<Session>((set, get) => ({
    options: defaults, visible: [], lane: null, progress: null,
    change: patch => set(s => ({ options: { ...s.options, ...patch } })),
    toggle: id => set(s => overlay(id)
      ? { visible: s.visible.includes(id) ? s.visible.filter(v => v !== id) : [...s.visible, id] }
      : { lane: s.lane === id ? null : id }),
    hide: () => set({ visible: [], lane: null }),
    cancel: () => job?.abort(),
    start: async () => {
      if (!audio || job) return;
      const { options, result: old } = get();
      if (!options.groups.length) return;
      const controller = job = new AbortController();
      set({ progress: 0, error: undefined });
      let last = 0;
      try {
        const result = await run(audio, options, controller.signal, value => {
          if (performance.now() - last < 80) return;
          last = performance.now();
          set({ progress: value });
        });
        if (controller.signal.aborted) return;
        if (result.sourceLevel) trackLevels.set(audio, result.sourceLevel);
        const initial: Feature[] = ['pitch'];
        const visible = (old ? get().visible : initial).filter(id => result.series[id]);
        const previous = get().lane;
        const lane = previous && result.series[previous] ? previous : !old && !visible.length ?
          (result.series.rms ? 'rms' : 'mel') : null;
        set({ result, visible, lane });
      } catch (e) {
        if (!controller.signal.aborted) set({ error: e instanceof Error ? e.message : 'Analysis failed.' });
      } finally {
        job = undefined;
        set({ progress: null });
      }
    },
  }));
}

// PCM objects are immutable and parked by reference. A new edit starts
// fresh, an undo recalls the prior result, and closing a take releases it.
const cache = new WeakMap<PcmAudio, ReturnType<typeof session>>();
const empty = session();
export function sessionFor(audio?: PcmAudio) {
  if (!audio) return empty;
  let state = cache.get(audio);
  if (!state) cache.set(audio, state = session(audio));
  return state;
}

export function useAnalysis<T>(audio: PcmAudio | undefined, select: (s: Session) => T) {
  return useStore(sessionFor(audio), select);
}
