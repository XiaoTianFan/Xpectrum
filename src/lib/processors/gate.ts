import type { PcmAudio } from '../dsp/pcm';

export type NoiseGate = {
  kind: 'gate'; threshold: number; attack: number; release: number; hold: number; depth: number; mute: boolean; trim?: boolean; minGap?: number;
};
export const defaultGate: NoiseGate = {
  kind: 'gate', threshold: -45, attack: 8, release: 160, hold: 50, depth: 24, mute: false, trim: false, minGap: 80,
};
export type GateTrace = { step: number; gain: Float32Array; seconds: number; floor: number };
export type Detector = { peaks: Float32Array; step: number; rate: number; length: number };

export function detector(rate: number, length: number): Detector {
  const step = Math.max(1, Math.round(rate / 1000));
  return { peaks: new Float32Array(Math.ceil(length / step)), step, rate, length };
}

// One linked peak detector avoids moving the stereo image on quiet passages.
export function detect({ peaks, step }: Detector, samples: Float32Array, offset = 0) {
  for (let i = 0; i < samples.length;) {
    const bin = Math.floor((offset + i) / step);
    const end = Math.min(samples.length, (bin+1)*step - offset);
    let peak = peaks[bin];
    for (; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]));
    peaks[bin] = peak;
  }
}

const cache = new WeakMap<PcmAudio, Detector>();
export async function gateDetector(audio: PcmAudio, signal: AbortSignal) {
  const previous = cache.get(audio);
  if (previous) return previous;
  const result = detector(audio.sampleRate, audio.length);
  let deadline = performance.now() + 5;
  for (const channel of audio.planes) {
    let offset = 0;
    for (const page of channel) {
      signal.throwIfAborted();
      detect(result, page, offset);
      offset += page.length;
      if (performance.now() >= deadline) {
        await new Promise(resolve => setTimeout(resolve, 0));
        deadline = performance.now() + 5;
      }
    }
  }
  cache.set(audio, result);
  return result;
}

// Fade in ahead of the crossing to preserve attacks. For nearby passages,
// take the higher of the closing and opening ramps to avoid a hard retrigger.
export function gateTrace({ peaks, step, rate, length }: Detector, gate: NoiseGate): GateTrace {
  const threshold = 10 ** (gate.threshold / 20);
  const floor = gate.mute || gate.trim ? 0 : 10 ** (-gate.depth / 20);
  const bins = rate / (1000 * step);
  const hold = Math.round(gate.hold * bins);
  const attack = gate.attack * bins, release = gate.release * bins;
  const gain = new Float32Array(peaks.length);
  const ramp = (d: number, span: number) => d >= span ? floor :
    floor + (1-floor) * (.5 + .5*Math.cos(Math.PI * d / span));
  let close = -Infinity;
  for (let i = 0; i < peaks.length; i++) {
    if (peaks[i] >= threshold) close = i + hold + 1;
    gain[i] = i < close ? 1 : ramp(i - close, release);
  }
  let open = Infinity, affected = 0;
  for (let i = peaks.length - 1; i >= 0; i--) {
    if (peaks[i] >= threshold) open = i;
    if (open - i < attack) gain[i] = Math.max(gain[i], ramp(open - i, attack));
    if (gain[i] < .99999) affected += Math.min(step, length - i*step);
  }
  if(gate.trim){
    // Only fade into real cuts. A short breath below the minimum gap
    // should retain both its duration and its original audio.
    affected=0;
    for(let i=0;i<gain.length;){
      if(gain[i]===1){i++;continue;}
      const first=i;
      while(i<gain.length && gain[i]<1)i++;
      let a=first,b=i;
      while(a<b && gain[a]>0)a++;
      while(b>a && gain[b-1]>0)b--;
      const end=Math.min(length,(b-(b<gain.length && gate.attack?1:0))*step);
      const removed=end-a*step;
      if(removed<Math.max(1,rate*(gate.minGap??80)/1000))gain.fill(1,first,i);
      else affected+=removed;
    }
  }
  return { step, gain, floor, seconds: affected / rate };
}

export function applyGate(planes: Float32Array[], rate: number, gate: NoiseGate) {
  const levels = detector(rate, planes[0].length);
  for (const channel of planes) detect(levels, channel);
  const trace = gateTrace(levels, gate);
  const { step, gain } = trace;
  for (let i = 0; i < gain.length; i++) {
    const start = i*step, end = Math.min(start + step, planes[0].length);
    const value = gain[i], delta = (gain[i+1] ?? value) - value;
    const slope = (delta > 0 ? gate.attack : gate.release) ? delta/step : 0;
    if (value === 1 && !slope) continue;
    for (const data of planes) {
      for (let j = start; j < end; j++) data[j] *= value + slope * (j-start);
    }
  }
  return trace;
}
