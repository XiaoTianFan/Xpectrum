import { fft } from './fft';
import type { PcmAudio } from './dsp/pcm';

// AnalyserNode reports a Blackman-windowed DFT normalized by N. A unit
// sine on a bin has magnitude .42 / 2. Average *power* between channels
// so wide or opposite-polarity signals do not disappear in a mono sum.
const calibration = -20 * Math.log10(0.42 / 2);
const floor = -90;
export function spectrumTrace(rate: number, fftSize: number, low: number, high: number, columns: number) {
  const last = fftSize / 2 - 1;
  const edges = Float64Array.from({ length: columns + 1 }, (_, i) =>
    Math.min(last, Math.max(1, (low * (high / low) ** (i / columns) * fftSize) / rate)),
  );
  const levels = new Float32Array(columns).fill(floor);
  const power = new Float32Array(last + 1);
  const amplitude = (i: number) => {
    const k = Math.floor(i);
    return power[k] + (i - k) * (power[Math.min(last, k + 1)] - power[k]);
  };
  return (left: Float32Array, right: Float32Array, elapsed: number) => {
    for (let k = Math.floor(edges[0]); k <= Math.ceil(edges[columns]); k++) {
      power[k] = (10 ** (left[k] / 10) + 10 ** (right[k] / 10)) / 2;
    }
    for (let i = 0; i < columns; i++) {
      const a = edges[i],
        b = edges[i + 1];
      // Interpolate sparse bass bins and retain narrow treble peaks.
      let peak = Math.max(amplitude(a), amplitude(b));
      for (let k = Math.ceil(a); k < b; k++) peak = Math.max(peak, power[k]);
      const db = calibration + 10 * Math.log10(peak);
      levels[i] = Math.max(floor, db, levels[i] - elapsed * 90);
    }
    return levels;
  };
}

export function tapSpectrum(output: AudioWorkletNode, low: number, high: number, columns: number, bus=0) {
  const ctx = output.context;
  const fftSize = ctx.sampleRate > 48000 ? 16384 : ctx.sampleRate > 24000 ? 8192 : 4096;
  const split = ctx.createChannelSplitter(2);
  const channels = [0, 1].map((index) => {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = fftSize;
    analyser.smoothingTimeConstant = 0;
    split.connect(analyser, index);
    return { analyser, bins: new Float32Array(analyser.frequencyBinCount) };
  });
  const trace = spectrumTrace(ctx.sampleRate, fftSize, low, high, columns);
  let previous = ctx.currentTime;
  let session: number, clearUntil = 0;
  // This is an analysis-only branch. Never reroute or duplicate playback.
  output.connect(split,bus);
  return {
    output,
    read(nextSession: number) {
      const now = ctx.currentTime;
      const elapsed = now - previous;
      if (elapsed < 0.03) return;
      // Seeks and A/B changes reuse the same node. Bypass peak release
      // while old audio is being flushed out of the analysis window.
      if (session !== nextSession) {
        session = nextSession;
        clearUntil = now + fftSize / ctx.sampleRate;
      }
      previous = now;
      for (const { analyser, bins } of channels) analyser.getFloatFrequencyData(bins);
      return trace(channels[0].bins, channels[1].bins, now <= clearUntil ? 2 : elapsed);
    },
    stop() {
      // A sample-rate change may already have disconnected the whole graph.
      try {
        output.disconnect(split,bus);
      } catch {
        /* The worklet was disposed. */
      }
      split.disconnect();
    },
  };
}

// Linear-phase EQ is rendered ahead of playback. Its worklet input is
// already processed, so analyze the corresponding original PCM window.
// One complex FFT packs the two real channels, including anti-phase audio.
export function sourceSpectrum(rate:number,low:number,high:number,columns:number){
 const n=rate>48000?16384:rate>24000?8192:4096;
 const r=new Float32Array(n),q=new Float32Array(n),bins=new Float32Array(n/2);
 const window=Float32Array.from({length:n},(_,i)=>.42-.5*Math.cos(2*Math.PI*i/n)+.08*Math.cos(4*Math.PI*i/n));
 const trace=spectrumTrace(rate,n,low,high,columns);
 return (audio:PcmAudio,end:number,volume:number,elapsed:number)=>{
   end=Math.max(0,Math.min(audio.length,Math.round(end)));
   const count=Math.min(n,end);
   for (const [c,x] of [r,q].entries()){
     x.fill(0,0,n-count);
     if(count)audio.copyTo(x,n-count,Math.min(c,audio.numberOfChannels-1),end-count,count);
     for(let i=n-count;i<n;i++)x[i]*=window[i];
   }
   fft(r,q);
   for(let i=1;i<n/2;i++)bins[i]=10*Math.log10((r[i]**2+q[i]**2+r[n-i]**2+q[n-i]**2)/(4*n*n))+volume;
   return trace(bins,bins,elapsed);
 };
}
