import { playbackDb } from '../lib/loudnessMatch';
import { useEffect, useRef } from 'react';
import { useAppStore } from '../store';
import { amplitude } from '../lib/playbackGain';
import { observePlayback } from '../lib/useAudioPlayback';
import type { PcmAudio } from '../lib/dsp/pcm';
import './playbackMeter.css';

const ticks = [0, -6, -12, -18, -24, -36, -48, -60];
const db = (peak: number) => peak > .001 ? 20 * Math.log10(peak) : -60;
const height = (level: number) => Math.min(1, (level + 60) / 60);

export function PlaybackMeter({ audio }: { audio: PcmAudio }) {
  const ref = useRef<HTMLDivElement>(null);
  const surround = audio.sourcePeaks;
  const mix = audio.numberOfChannels === 1 ? ['M'] : ['L', 'R'];
  const labels = [...mix, ...Array.from({ length: surround?.channels ?? 0 }, (_, i) => String(i + 1))];

  useEffect(() => {
    const values = ref.current.querySelectorAll<HTMLElement>('.peak-values output');
    const bars = Array.from<HTMLElement>(ref.current.querySelectorAll('[role=meter]')).map((el, i) => ({
      value: values[i], text: '',
      el, mask: el.querySelector('i'), hold: el.querySelector('b'),
      level: -60, peak: -60, until: 0, over: 0,
    }));
    const inputs = new Float32Array(surround?.channels ?? 0);
    let previous = -1;
    let last = 0;
    function update(index: number, peak: number, now: number, elapsed: number) {
      const bar = bars[index];
      const current = db(peak);
      bar.level = Math.max(current, bar.level - elapsed * .032);
      if (current >= bar.peak) {
        bar.peak = current;
        bar.until = now + 650;
      } else if (now > bar.until) {
        bar.peak = Math.max(bar.level, bar.peak - elapsed * .022);
      }
      if (peak > 1) bar.over = now + 1200;
      bar.mask.style.transform = 'scaleY(' + (1-height(bar.level)) + ')';
      bar.hold.style.bottom = 100 * height(bar.peak) + '%';
      bar.hold.hidden = bar.peak <= -60;
      bar.el.toggleAttribute('data-over', now < bar.over);
      const value = bar.level.toFixed(1);
      if (bar.text === value) return;
      bar.text = value;
      bar.value.textContent = bar.level <= -60 ? '−∞' : value;
      bar.el.setAttribute('aria-valuenow', bar.level > 0 ? '0' : value);
      const text = (bar.level <= -60 ? 'Below −60' : value) + ' dBFS';
      bar.el.setAttribute('aria-valuetext', text);
    }
    function reset() {
      previous = -1;
      bars.forEach((bar,i) => {
        bar.level = bar.peak = -60;
        bar.over = bar.until = 0;
        update(i,0,0,0);
      });
    }
    reset();
    // Reuse the worklet's 25 Hz cursor reports. No extra AudioContext,
    // analyser graph, animation loop or React update per audio block.
    const stop = observePlayback((pcm, start, end, source, peaks) => {
      if (pcm !== audio || !peaks || !useAppStore.getState().isPlaying) return;
      if (previous !== start) reset();
      previous = end;
      const now = performance.now();
      const elapsed = now - last;
      last = now;
      for (let c = 0; c < audio.numberOfChannels; c++) update(c, peaks[c], now, elapsed);
      if (surround) {
        surround.read(source, start, end, inputs);
        const gain = amplitude(playbackDb(useAppStore.getState()));
        for (let c = 0; c < inputs.length; c++) update(c + audio.numberOfChannels, inputs[c] * gain, now, elapsed);
      }
    });
    const unsubscribe = useAppStore.subscribe((s, prev) => {
      if (!s.isPlaying && prev.isPlaying) reset();
    });
    return () => { stop(); unsubscribe(); };
  }, [audio, surround]);

  return <div className="playback-meter" ref={ref} role="group" aria-label="Playback peaks in dBFS"
    tabIndex={0} onPointerDown={event => {
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.setAttribute('data-held', '');
    }} onLostPointerCapture={event => event.currentTarget.removeAttribute('data-held')}>
    <div className="peak-values" aria-hidden="true">
      <strong>Peak · dBFS</strong>
      {labels.map((label, i) => <div key={label}>
        <span>{i < mix.length ? label : 'Source ' + label}</span><output/>
      </div>)}
    </div>
    <div className="playback-scale" aria-hidden="true">
      {ticks.map(v => <span key={v} style={{ top: -100*v/60 + '%' }}>{v}</span>)}
    </div>
    {labels.map((label,i) => {
      const input = i >= mix.length;
      const name = input ? 'Source channel ' + label + ' before stereo mix' :
        (label === 'M' ? 'Mono' : label === 'L' ? 'Left' : 'Right') + ' playback peak';
      return <div className={input ? 'playback-bar source-bar' : 'playback-bar'} key={label} role="meter"
        aria-label={name} aria-valuemin={-60} aria-valuemax={0} aria-valuenow={-60}>
        <i/><b hidden/><span aria-hidden="true">{label}</span>
      </div>;
    })}
  </div>;
}
