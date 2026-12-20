import { Loudness } from '../metering/loudness';
import { fft } from '../fft';
import { fundamentals, noteNumber, peaks } from '../metering/pitch';
import { dimensions, features, ids, layout, type Options, type Result } from './model';
import { attacks, keyOf, rhythm } from './music';

export type Block = { first: number; count: number; start: number; planes: Float32Array[] };
const db = (power: number) => 10 * Math.log10(Math.max(1e-12, power));
const round = (value: number) => Math.round(value * 100) / 100;

export function createAnalysis(rate: number, length: number, options: Options) {
  const shape = layout(rate, length, options);
  const { window: n, hop, frames, duration } = shape;
  const series: Result['series'] = {};
  for (const id of ids) {
    if (features[id][1] === 'stereo') continue;
    if (options.groups.includes(features[id][1])) series[id] = new Float32Array(frames * dimensions(id));
  }
  const { pitch, chroma, flux, rms, centroid, mel } = series;
  const loudness = rms && new Loudness(rate, 'offline');
  const size = n / 2, step = rate / n, gate = 10 ** (options.gate / 20);
  const re = new Float32Array(n), im = new Float32Array(n);
  const hann = Float32Array.from({ length: n }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / n));
  const power = new Float32Array(size), left = new Float32Array(size), previous = new Float32Array(size);
  const chromaSum = new Float64Array(12);
  let tuningX = 0, tuningY = 0, totalEnergy = 0, maxPeak = 0;
  const melIndex = Float32Array.from({length: size}, (_, i) =>
    25 * Math.log1p(i * step / 700) / Math.log1p(rate / 1400) - 1);
  const dct = Float32Array.from({length: 13 * 24}, (_, i) =>
    Math.sqrt((i < 24 ? 1 : 2) / 24) * Math.cos(Math.PI * (i % 24 + .5) * Math.floor(i / 24) / 24));
  const octave = Uint8Array.from({length: size}, (_, i) =>
    Math.max(0, Math.min(6, Math.floor(Math.log2(i * step / 125)) + 1)));
  const floor = new Float32Array(7), ceiling = new Float32Array(7);

  function analyzeFrame(f: number, start: number, planes: Float32Array[]) {
    const [a, b = a] = planes;
    const stereo = a !== b;
    const at = f * hop - start;
    if (!f && stereo && options.groups.includes('stereo')) {
      series.width = new Float32Array(frames);
      series.correlation = new Float32Array(frames);
    }
    // Integrate each sample only once, regardless of analysis overlap.
    if (rms) {
      // A frame at t reports the last complete trailing windows at t.
      // Feed only its new PCM, excluding the overlapping FFT margins.
      series.momentaryLUFS[f] = loudness.momentary;
      series.shortTermLUFS[f] = loudness.shortTerm;
      loudness.push(a.subarray(at, at + hop), planes[1]?.subarray(at, at + hop), false, 0, 0);
      for (let i = at; i < Math.min(at + hop, a.length); i++) {
        totalEnergy += .5 * (a[i]*a[i] + b[i]*b[i]);
        maxPeak = Math.max(maxPeak, Math.abs(a[i]), Math.abs(b[i]));
      }
    }
    let energy = 0, peak = 0, crossings = 0, valid = 0;
    let xx = 0, yy = 0, xy = 0;
    for (let i = 0; i < n; i++) {
      const j = at - size + i;
      const inside = j >= 0 && j < a.length;
      const x = inside ? a[j] : 0, y = inside ? b[j] : 0;
      if (inside) valid++;
      if (series.width) { xx += x*x; yy += y*y; xy += x*y; }
      if (rms) {
        energy += .5 * (x*x + y*y);
        peak = Math.max(peak, Math.abs(x), Math.abs(y));
        if (i && j > 0 && inside) crossings += Number((x < 0) !== (a[j-1] < 0)) + Number((y < 0) !== (b[j-1] < 0));
      }
      re[i] = x * hann[i];
      im[i] = stereo ? y * hann[i] : 0;
    }
    if (series.width) {
      series.width[f] = xx + yy > 0 ? 50 * (1 - 2*xy/(xx+yy)) : 0;
      series.correlation[f] = xx && yy ? xy / Math.sqrt(xx*yy) : 0;
    }
    if (rms) {
      rms[f] = db(energy / Math.max(valid, 1));
      series.peak[f] = db(peak * peak);
      series.crest[f] = series.peak[f] - rms[f];
      series.zcr[f] = 50 * crossings / Math.max(valid-1, 1);
    }
    if (!(pitch || flux || centroid || mel)) return;
    // Pack L+iR into one FFT. Reconstruct the channel powers separately
    // so a centered voice and a phase-inverted stereo pair both survive.
    fft(re, im);
    let sum = 0, weighted = 0, square = 0, sumLog = 0, sumPLogP = 0;
    let change = 0, strongest = 0, bass = 0, bright = 0;
    floor.fill(Infinity);
    ceiling.fill(0);
    const gain = 16 / (n*n);
    for (let k = 1; k < size; k++) {
      const r = re[k], i = im[k];
      let p = (r*r + i*i) * gain;
      if (stereo) {
        const u = re[n-k], v = im[n-k];
        if (pitch) left[k] = ((r+u)**2 + (i-v)**2) * gain / 4;
        p = .5 * (p + (u*u + v*v) * gain);
      }
      power[k] = p;
      sum += p;
      strongest = Math.max(strongest, p);
      if (centroid) {
        if (k * step < 250) bass += p;
        if (k * step >= 1500) bright += p;
        weighted += p * k;
        square += p * k * k;
        const log = Math.log(p + 1e-18);
        sumLog += log;
        sumPLogP += p * log;
        const band = octave[k];
        ceiling[band] = Math.max(p, ceiling[band]);
        floor[band] = Math.min(p, floor[band]);
      }
      if (flux) {
        const magnitude = Math.sqrt(p);
        const diff = magnitude - previous[k];
        if (diff > 0) change += diff * diff;
        previous[k] = magnitude;
      }
      if (mel) {
        const j = Math.floor(melIndex[k]), t = melIndex[k] - j;
        if (j >= 0) mel[f*24+j] += p * (1-t);
        if (j < 23) mel[f*24+j+1] += p * t;
      }
    }
    if (mel) {
      for (let j = 0; j < 24; j++) mel[f*24+j] = db(mel[f*24+j]);
      for (let j = 0; j < 13; j++) {
        let value = 0;
        for (let k = 0; k < 24; k++) value += mel[f*24+k] * dct[j*24+k];
        series.mfcc[f*13+j] = value;
      }
    }
    if (flux) flux[f] = sum > gate * gate ? Math.sqrt(change) : 0;
    if (centroid && sum > 1e-11) {
      series.bass[f] = 100*bass/sum;
      series.brightness[f] = 100*bright/sum;
      const center = weighted / sum;
      centroid[f] = center * step;
      series.spread[f] = Math.sqrt(Math.max(0, square / sum - center * center)) * step;
      series.flatness[f] = 100 * Math.min(1, Math.exp(sumLog / (size-1)) * (size-1) / sum);
      series.entropy[f] = Math.max(0, (Math.log(sum) - sumPLogP / sum) / Math.log(size-1));
      let partial = 0, count = 0;
      for (let k = 1; k < size; k++) {
        partial += power[k];
        if (!series.rolloff[f] && partial >= .85 * sum) series.rolloff[f] = k * step;
        if (power[k] > strongest * .001 && power[k] > power[k-1] && power[k] >= power[k+1]) count++;
      }
      series.complexity[f] = count;
      let contrast = 0, bands = 0;
      for (let j = 0; j < ceiling.length; j++) {
        if (ceiling[j] < strongest * 1e-6) continue;
        contrast += db(ceiling[j]) - db(floor[j]);
        bands++;
      }
      series.contrast[f] = contrast / Math.max(1,bands);
    }
    if (!pitch || strongest < gate * gate / 4) return;
    const partials = peaks(power, step, stereo ? left : undefined).filter(p => p.level >= gate);
    if (!partials.length) return;
    const base = fundamentals(partials, step, gate, 1)[0];
    let mass = 0, harmonic = 0, deviation = 0, rough = 0, pairs = 0;
    for (const [i, p] of partials.entries()) {
      const weight = p.amplitude ** 2;
      mass += weight;
      if (base) {
        const multiple = Math.max(1, Math.round(p.hz / base));
        const error = Math.abs(p.hz - multiple * base);
        if (error <= Math.max(step*.65, p.hz*.014)) harmonic += weight;
        deviation += weight * error / (base * multiple);
      }
      if (p.hz >= 55 && p.hz <= 4400) {
        const midi = noteNumber(p.hz, 440);
        const j = (Math.round(midi) + 120) % 12;
        chroma[f*12+j] += p.amplitude;
        tuningX += weight * Math.cos(2*Math.PI*midi);
        tuningY += weight * Math.sin(2*Math.PI*midi);
      }
      // Weighted pairwise sensory roughness (Sethares critical band curve).
      if (i < 12) for (let j = 0; j < i; j++) {
        const q = partials[j];
        const distance = .24 * Math.abs(q.hz-p.hz) / (.0207 * Math.min(p.hz,q.hz) + 18.96);
        const w = q.amplitude * p.amplitude;
        rough += w * (Math.exp(-3.5*distance) - Math.exp(-5.75*distance));
        pairs += w;
      }
    }
    let max = 0;
    for (let j = 0; j < 12; j++) max = Math.max(max, chroma[f*12+j]);
    if (max) for (let j = 0; j < 12; j++) chromaSum[j] += (chroma[f*12+j] /= max);
    // Cosine distance at a fixed 100 ms lag is independent of signal level.
    const before = f - Math.max(1, Math.round(.1 * rate/hop));
    if (before >= 0 && max) {
      let dot = 0, u = 0, v = 0;
      for (let j = 0; j < 12; j++) {
        const a = chroma[before*12+j], b = chroma[f*12+j];
        dot += a*b;
        u += a*a;
        v += b*b;
      }
      if (u && v) series.chromaChange[f] = Math.max(0, 1 - dot / Math.sqrt(u*v));
    }
    if (base) {
      pitch[f] = base;
      series.salience[f] = 100 * harmonic / mass;
      series.inharmonicity[f] = 100 * deviation / mass;
    }
    series.dissonance[f] = pairs ? rough / pairs : 0;
  }

  return {
    push({ first, count, start, planes }: Block) {
      for (let f = first; f < first + count; f++) analyzeFrame(f, start, planes);
    },
    finish(): Result {
      let sourceLevel: Result['sourceLevel'];
      const summary: Result['summary'] = {};
      const dt = hop / rate;
      const times = flux ? attacks(flux, series.onsets, dt, options.sensitivity) : [];
      if (pitch) {
        summary['Key estimate'] = keyOf(chromaSum);
        const angle = Math.atan2(tuningY, tuningX) / (2*Math.PI);
        summary['A4 tuning (Hz)'] = tuningX || tuningY ? round(440 * 2 ** (angle/12)) : '—';
        const voiced = pitch.filter(v => v > 0).sort();
        summary['Median pitch (Hz)'] = voiced.length ? round(voiced[voiced.length >> 1]) : '—';
      }
      if (flux) {
        const bpm = rhythm(times, dt, duration, options, series.tempo, series.onsetRate, series.pulse);
        let low = Infinity, high = 0;
        for (const v of series.tempo) if (v) { low = Math.min(low, v); high = Math.max(high, v); }
        if (high) summary['Local tempo (BPM)'] = low === high ? low : low + '–' + high;
        summary['Tempo (BPM)'] = bpm ?? '—';
        summary['Onsets / s'] = round(times.length / duration);
        if (bpm) summary['Half / double time'] = bpm/2 + ' / ' + bpm*2;
      }
      if (rms) {
        const { integrated } = loudness.snapshot(false);
        if (options.input === 'source') sourceLevel = { lufs: integrated, peakDb: 20 * Math.log10(maxPeak) };
        summary['Integrated LUFS'] = Number.isFinite(integrated) ? round(integrated) : '—';
        summary['RMS (dBFS)'] = round(db(totalEnergy/length));
        summary['Peak (dBFS)'] = round(db(maxPeak*maxPeak));
        summary['Energy (FS²·s)'] = Number((totalEnergy/rate).toPrecision(5));
        const active = rms.filter(x => x >= options.gate);
        const mean = active.reduce((a,b) => a+b, 0) / active.length;
        summary['Dynamic complexity (dB)'] = active.length
          ? round(active.reduce((a,b) => a + Math.abs(b-mean), 0) / active.length) : '—';
        const bins = new Uint32Array(32);
        for (const v of series.zcr) bins[Math.min(31,Math.floor(v*.32))]++;
        summary['ZCR entropy (bits)'] = round(-bins.reduce((sum,b) => b ? sum + b/frames * Math.log2(b/frames) : sum, 0));
      }
      if (centroid) {
        const active = centroid.filter(x => x > 0);
        summary['Mean centroid (Hz)'] = active.length ? round(active.reduce((a,b) => a+b,0) / active.length) : '—';
      }
      if (mel) {
        let brightest = 0, strongest = 0;
        for (let i = 0; i < 24; i++) {
          let power = 0;
          for (let f = 0; f < frames; f++) power += 10 ** (mel[f*24+i]/10);
          if (power > strongest) { strongest = power; brightest = i; }
        }
        summary['Strongest Mel band'] = strongest > frames*1e-11 ? brightest + 1 : '—';
        summary['Mean MFCC C0'] = round(series.mfcc.reduce((a,x,i) => i%13 ? a : a+x, 0)/frames);
      }
      return { ...shape, options, series, summary, attacks: times, sourceLevel };
    },
  };
}
