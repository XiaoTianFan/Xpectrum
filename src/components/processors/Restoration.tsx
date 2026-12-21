import { NoiseGraph } from './NoiseGraph';
import { parameterReset } from '../parameterReset';
import { useEffect, useRef, useState } from 'react';
import { differenceAudio } from '../../lib/processors/difference';
import { useAppStore } from '../../store';
import { selectionSpans } from '../../lib/dsp/playbackLoop';
import type { PcmAudio } from '../../lib/dsp/pcm';
import type { Panel, Rendered, Tools } from '../../lib/processors/model';
import { Slider } from './Controls';

export const titles: Record<Panel, string> = {
  gate: 'Noise gate',
  stems: 'Stem separation',
  mixing: 'Mixing',
  streaming: 'Streaming Preview',
  systems: 'Sound Systems',
  microphone: 'Mic Emulator',
  deplosive: 'De-plosive',
  debreath: 'De-breath',
  dereverb: 'De-reverb',
  dewind: 'De-wind',
  coloration: 'Coloration',
  deess: 'De-ess',
  clipper: 'Clipper',
  declip: 'De-clip',
  normalize: 'Normalize',
  phase: 'Phase',
  fade: 'Fade',
  image: 'Stereo image',
  loudness: 'Loudness',
  ambience: 'Ambience Match',
  repair: 'Spectral Repair',
  denoise: 'De-noise',
  declick: 'De-click',
  dehum: 'De-hum',
  pitch: 'Pitch shift',
  stretch: 'Time stretch',
};

export function Removed({ prepared, audio }: { prepared: Rendered; audio: PcmAudio }) {
  const task = useRef<AbortController>(null);
  const [waiting, wait] = useState(false);
  const [error, fail] = useState('');
  const { buffer, effect } = prepared;
  const pressed = prepared.listen && !!prepared.removed;
  useEffect(() => {
    wait(false);
    fail('');
    return () => {
      task.current?.abort();
      task.current = null;
    };
  }, [audio, buffer]);
  const toggle = async () => {
    if (task.current) {
      task.current.abort();
      task.current = null;
      wait(false);
      return;
    }
    const controller = (task.current = new AbortController());
    fail('');
    try {
      let difference = prepared.difference;
      if (!difference) {
        wait(true);
        difference = await differenceAudio(audio, prepared.delivery?.decoded ?? buffer, effect.kind === 'declip', controller.signal);
      }
      const state = useAppStore.getState();
      const current = state.monitor;
      if (controller.signal.aborted || state.isProcessing || current?.kind !== 'rendered' ||
        current.buffer !== buffer || current.effect !== effect || current.listen !== prepared.listen) return;
      state.setMonitor({ ...current, listen: true, removed: !pressed, difference });
    } catch (err) {
      if (!controller.signal.aborted) fail(err instanceof Error ? err.message : 'Could not prepare the difference.');
    } finally {
      if (task.current === controller) {
        task.current = null;
        wait(false);
      }
    }
  };
  return (
    <>
      <label className="gate-check">
        <input type="checkbox" checked={pressed || waiting} aria-busy={waiting} onChange={toggle} />
        {prepared.delivery ? 'Listen to codec difference only' : effect.kind === 'declip' ? 'Listen to restored signal only' : 'Listen to removed signal only'}
      </label>
      {error && <p className="fx-caution" role="alert">{error}</p>}
    </>
  );
}

type Restore = Tools['repair' | 'denoise' | 'declick' | 'dehum'];
export function Restoration({ value: v, audio, toggle }: { value: Restore; audio: PcmAudio; toggle:()=>void }) {
  const [learning, learn] = useState(false);
  const [failed, fail] = useState(false);
  const selections = useAppStore((s) => s.selections);
  const inverted = useAppStore((s) => s.selectionInverted);
  const defaults = useAppStore.getInitialState().trackTools;
  const { setEffect } = useAppStore.getState();
  switch (v.kind) {
    case 'repair':
      return (
        <>
          <p>Paint over a defect or select a short gap. Xpectrum reconstructs it from nearby sound.</p>
          <div className="fx-report">
            {selections.length
              ? (inverted ? 'Outside ' : '') +
                selections.length +
                ' selected region' +
                (selections.length === 1 ? '' : 's')
              : 'Select a region first'}
          </div>
          <div className="fx-label">Use neighbors in</div>
          <div className="fx-segment" {...parameterReset(() => setEffect({ ...v, direction: defaults.repair.direction }))}>
            {(['both', 'time', 'frequency'] as const).map((direction) => (
              <button
                key={direction}
                aria-pressed={v.direction === direction}
                onClick={() => setEffect({ ...v, direction })}
              >
                {direction === 'both' ? '2D · Both' : direction === 'time' ? 'Horizontal' : 'Vertical'}
              </button>
            ))}
          </div>
          <Slider
            name="Strength"
            unit="%"
            min={1}
            max={100}
            neutral={defaults.repair.strength} value={v.strength}
            change={(strength) => setEffect({ ...v, strength })}
          />
        </>
      );
    case 'denoise': {
      async function capture() {
        const current = useAppStore.getState();
        const settings = current.trackTools.denoise;
        current.setIsProcessing(true);
        learn(true);
        fail(false);
        try {
          const { noiseProfile } = await import('../../lib/processors/restore');
          const spans = selectionSpans(selections, audio.length);
          // Sample at most 128 windows so learning a long selection doesn't
          // require cloning the recording or retaining its sample pages.
          const length = spans.reduce((n, r) => n + r.end - r.start, 0);
          const size = 2048;
          const count = Math.min(128, Math.max(1, Math.ceil(length / size)));
          const ranges: { start: number; end: number }[] = [];
          const { loadKernel } = await import('../../lib/dsp/kernel');
          const kernel = await loadKernel();
          const power: Float64Array[] = [];
          for (let c = 0; c < audio.numberOfChannels; c++) {
            const chunks = new Float32Array(count * size);
            let index = 0,
              previous = 0;
            for (let j = 0; j < count; j++) {
              const position = Math.floor(((j + 0.5) * length) / count);
              while (index < spans.length - 1 && position >= previous + spans[index].end - spans[index].start) {
                previous += spans[index].end - spans[index].start;
                index++;
              }
              const { start, end } = spans[index];
              const offset = Math.max(start, Math.min(end - size, start + position - previous - size / 2));
              const n = Math.min(size, end - start);
              if (!c) ranges.push({ start: j * size, end: j * size + n });
              audio.copyTo(chunks, j * size, c, offset, n);
            }
            power.push(noiseProfile(chunks, ranges, kernel));
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          const now = useAppStore.getState();
          if (
            now.trackTools.denoise === settings &&
            now.audioHistory[now.currentHistoryIndex]?.audioBuffer === audio &&
            now.processorPanel === 'denoise'
          ) {
            setEffect({ ...settings, profile: { seconds: length / audio.sampleRate, power } });
          }
        } catch {
          fail(true);
        } finally {
          learn(false);
          current.setIsProcessing(false);
        }
      }
      return (
        <>
          <p>Choose a time range of room tone to learn its noise profile, or use an automatic estimate.</p>
          <div className="fx-report">
            {v.profile
              ? 'Noise print · ' + v.profile.seconds.toFixed(2) + ' s'
              : 'Automatic · quietest sounds by frequency'}
          </div>
          <div className="fx-buttons">
            <button disabled={!selections.length || learning} onClick={capture}>
              {learning ? 'Learning…' : 'Learn selection'}
            </button>
            <button aria-pressed={!v.profile} onClick={() => setEffect({ ...v, profile: undefined })}>
              Automatic
            </button>
          </div>
          {failed && <p role="alert">Could not learn this selection. Choose another range.</p>}
          <NoiseGraph value={v} audio={audio} toggle={toggle} />
        </>
      );
    }
    case 'declick':
      return (
        <>
          <p>
            Repair short spikes such as mouth clicks or record scratches. Purple marks show repaired clicks in each channel.
          </p>
          <Slider
            name="Sensitivity"
            unit="%"
            min={0}
            max={100}
            neutral={defaults.declick.sensitivity} value={v.sensitivity}
            change={(sensitivity) => setEffect({ ...v, sensitivity })}
          />
          <Slider
            name="Max click width"
            unit="ms"
            min={0.1}
            max={10}
            step={0.1}
            neutral={defaults.declick.width} value={v.width}
            change={(width) => setEffect({ ...v, width })}
          />
          <label className="gate-check" {...parameterReset(() => setEffect({ ...v, crackle: defaults.declick.crackle }))}>
            <input
              type="checkbox"
              checked={v.crackle}
              onChange={(e) => setEffect({ ...v, crackle: e.target.checked })}
            />
            De-crackle · smaller clicks
          </label>
        </>
      );
    case 'dehum':
      return (
        <>
          <p>Track electrical hum and its harmonics. Amber lines follow the hum removed in each channel.</p>
          <div className="fx-buttons" {...parameterReset(() => setEffect({ ...v, hz: defaults.dehum.hz }))}>
            {[50, 60].map((hz) => (
              <button aria-pressed={hz === v.hz} key={hz} onClick={() => setEffect({ ...v, hz })}>
                {hz} Hz
              </button>
            ))}
          </div>
          <Slider
            name="Fundamental"
            unit="Hz"
            min={30}
            max={200}
            step={0.1}
            neutral={defaults.dehum.hz} value={v.hz}
            change={(hz) => setEffect({ ...v, hz })}
          />
          <Slider
            name="Harmonics"
            min={1}
            max={16}
            neutral={defaults.dehum.harmonics} value={v.harmonics}
            change={(harmonics) => setEffect({ ...v, harmonics })}
          />
          <Slider
            name="Track drift"
            unit="± Hz"
            min={0}
            max={4}
            step={0.1}
            neutral={defaults.dehum.drift} value={v.drift}
            change={(drift) => setEffect({ ...v, drift })}
          />
          <Slider
            name="Reduction"
            unit="dB"
            min={1}
            max={60}
            neutral={defaults.dehum.depth} value={v.depth}
            change={(depth) => setEffect({ ...v, depth })}
          />
        </>
      );
  }
}
