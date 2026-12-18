import { fft, inverseFft } from '../fft';

export const shapes = {
  bell: 'Bell', lowShelf: 'Low shelf', highShelf: 'High shelf',
  highpass: 'Low cut', lowpass: 'High cut', notch: 'Notch',
};
export type Shape = keyof typeof shapes;
type BandDefaults = { type: Shape; hz: number; q: number };
export type Band = BandDefaults & { gain: number; enabled: boolean; initial?: BandDefaults };
export type EQ = { kind: 'eq'; phase: 'low' | 'linear'; amount: number; bands: Band[] };
export const hasGain = (type: Shape) => type === 'bell' || type === 'lowShelf' || type === 'highShelf';
export const eqMaxHz = (rate: number) => Math.min(24000, Math.floor(rate * .49));
export const defaultEQ = (rate: number): EQ => ({
  kind: 'eq', phase: 'low', amount: 100,
  bands: [80, 320, 1200, 4000, 12000].map((f, i) => ({
    type: i === 0 ? 'lowShelf' : i === 4 ? 'highShelf' : 'bell',
    hz: Math.round(f * Math.min(1, eqMaxHz(rate) / 15000)), enabled: true, gain: 0, q: i === 0 || i === 4 ? .71 : 1,
  })),
});

// Audio EQ Cookbook biquads in normalized [b0,b1,b2,a1,a2] order.
// Bell and shelf amount scales dB. Cuts and notches interpolate with unity.
export function coefficients(eq: EQ, rate: number): number[][] {
  if (!eq.amount) return [];
  const mix = eq.amount / 100;
  const filters: number[][] = [];
  for (const { type, gain, hz, q, enabled } of eq.bands) {
    if (!enabled || (hasGain(type) && !gain)) continue;
    const w = 2 * Math.PI * Math.min(hz, eqMaxHz(rate)) / rate;
    const c = Math.cos(w), alpha = Math.sin(w) / (2 * q);
    const a = 10 ** (gain * mix / 40);
    const u = a + 1, v = a - 1, t = 2 * Math.sqrt(a) * alpha;
    let raw: number[];
    switch (type) {
      case 'bell': raw = [1+alpha*a, -2*c, 1-alpha*a, 1+alpha/a, -2*c, 1-alpha/a]; break;
      case 'lowShelf': raw = [a*(u-v*c+t), 2*a*(v-u*c), a*(u-v*c-t), u+v*c+t, -2*(v+u*c), u+v*c-t]; break;
      case 'highShelf': raw = [a*(u+v*c+t), -2*a*(v+u*c), a*(u+v*c-t), u-v*c+t, 2*(v-u*c), u-v*c-t]; break;
      case 'highpass': raw = [(1+c)/2, -1-c, (1+c)/2, 1+alpha, -2*c, 1-alpha]; break;
      case 'lowpass': raw = [(1-c)/2, 1-c, (1-c)/2, 1+alpha, -2*c, 1-alpha]; break;
      case 'notch': raw = [1,-2*c,1,1+alpha,-2*c,1-alpha]; break;
    }
    const [b0,b1,b2,a0,a1,a2] = raw;
    const m = hasGain(type) ? 1 : mix;
    filters.push([(b0*m+a0*(1-m))/a0,(b1*m+a1*(1-m))/a0,(b2*m+a2*(1-m))/a0,a1/a0,a2/a0]);
  }
  return filters;
}

export function magnitude(filters: number[][], hz: number, rate: number) {
  const w = 2 * Math.PI * hz / rate, c = Math.cos(w), s = Math.sin(w);
  let power = 1;
  for (const [b0,b1,b2,a1,a2] of filters) {
    const re = b1 + (b0+b2)*c, im = (b0-b2)*s;
    const dr = a1 + (1+a2)*c, di = (1-a2)*s;
    power *= (re*re + im*im) / (dr*dr + di*di);
  }
  return Math.sqrt(power);
}

export function equalize(planes: Float32Array[], rate: number, eq: EQ) {
  const filters = coefficients(eq, rate);
  if (!filters.length) return;
  if (eq.phase === 'linear') return linearPhase(planes, rate, filters);
  for (const data of planes) {
    for (const [b0,b1,b2,a1,a2] of filters) {
      let z1 = 0, z2 = 0;
      for (let i = 0; i < data.length; i++) {
        const x = data[i], y = b0*x + z1;
        z1 = b1*x - a1*y + z2;
        z2 = b2*x - a2*y;
        data[i] = y;
      }
    }
  }
}

// Frequency-sample the same magnitude into a real, symmetric, centered FIR.
// A tapered tail bounds the convolution. Overlap-save discards both halos,
// compensating the group delay without shifting or wrapping the recording.
function linearPhase(planes: Float32Array[], rate: number, filters: number[][]) {
  const n = 2 ** Math.ceil(Math.log2(Math.max(16384, rate * .65)));
  const radius = n / 4, step = n / 2;
  const response = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i <= n/2; i++) response[i] = magnitude(filters, i*rate/n, rate);
  for (let i = 1; i < n/2; i++) response[n-i] = response[i];
  inverseFft(response, im);
  for (let i = 1; i <= n/2; i++) {
    const window = i <= radius/2 ? 1 : i >= radius ? 0 : .5 - .5*Math.cos(2*Math.PI*i/radius);
    response[n-i] = response[i] *= window;
  }
  im.fill(0);
  fft(response, im);
  const re = new Float64Array(n);
  const saved = planes.map(() => new Float32Array(radius));
  const data = [re, im];
  for (let pos = 0; pos < planes[0].length; pos += step) {
    re.fill(0);
    im.fill(0);
    const count = Math.min(step, planes[0].length - pos);
    for (let c = 0; c < planes.length; c++) {
      data[c].set(saved[c]);
      data[c].set(planes[c].subarray(pos, pos + step + radius), radius);
      if (count === step) saved[c].set(planes[c].subarray(pos + step - radius, pos + step));
    }
    fft(re, im);
    for (let i = 0; i < n; i++) {
      re[i] *= response[i];
      im[i] *= response[i];
    }
    inverseFft(re, im);
    for (let c = 0; c < planes.length; c++) planes[c].set(data[c].subarray(radius, radius + count), pos);
  }
}
