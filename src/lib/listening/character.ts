import { blocks, available, type Advance } from './flow';
import type { Dynamics, Output } from './hardware';
import type { Trace } from '../processors/dynamics';
import { residual, type Oversampler } from '../processors/oversample';
import { ratio } from './response';

// Calibrate the small-signal slope to unity. This makes drive independent
// of the output trim and avoids a jump in gain as color is introduced.
export function harmonicCurve(spec: Dynamics, drive: number, amount: number) {
  const style = spec.shape,
    gain = spec.gain * ratio(drive);
  const slope = style === 'tube' ? 1 - Math.tanh(0.4) ** 2 : 1;
  const trim = 1 / (gain * slope),
    mix = Math.min(1, spec.blend * amount);
  function run(x: number) {
    const v = x * gain;
    const wet =
      style === 'tape'
        ? v / Math.sqrt(1 + v * v)
        : style === 'tube'
          ? Math.tanh(v + 0.4) - Math.tanh(0.4)
          : style === 'diode' && v < 0
            ? 0.55 * Math.tanh(v / 0.55)
            : Math.tanh(v);
    return mix * (wet * trim - x);
  }
  return { curve: { style, gain, trim, mix }, run };
}
export function compressionDb(db: number, spec: Dynamics, drive: number, amount: number) {
  const over = db + drive - spec.threshold;
  const knee = over <= -3 ? 0 : over >= 3 ? over : (over + 3) ** 2 / 12;
  return Math.min(36, knee * (1 - 1 / spec.ratio) * amount);
}

// A linked quasi-RMS detector with a second low-frequency excursion
// detector for small cones. Interpolate gain between control points
// instead of evaluating exp/log in the sample loop.
function envelope(x: Float32Array[], rate: number, d: Dynamics, drive: number, amount: number, input: Advance) {
  const [l, r] = x;
  const block = Math.max(1, Math.round(rate * 0.00025)),
    step = 32 * block;
  const trace: Trace = { values: new Float32Array(Math.ceil(l.length / step)), step, scale: 12 };
  const attack = 1 - Math.exp(-block / (rate * d.attack * 0.001));
  const release = 1 - Math.exp(-block / (rate * d.release * 0.001));
  const cutoff = d.excursion ? 1 - Math.exp((-2 * Math.PI * 170) / rate) : 0;
  let smoothed = 0,
    prev = 1,
    lowL = 0,
    lowR = 0,
    max = 0;
  const feed = blocks(l.length, block, input, (from, through) => {
    for (let p = from; p < through; p += block) {
      const end = Math.min(p + block, l.length);
      let peak = 0;
      for (let i = p; i < end; i++) {
        const a = l[i],
          b = r ? r[i] : a;
        let level = Math.max(a * a, b * b);
        if (cutoff) {
          lowL += cutoff * (a - lowL);
          lowR += cutoff * (b - lowR);
          level += d.excursion * Math.max(lowL * lowL, lowR * lowR);
        }
        peak += level;
      }
      peak /= end - p;
      smoothed += (peak - smoothed) * (peak > smoothed ? attack : release);
      const reduction = compressionDb(10 * Math.log10(Math.max(1e-22, smoothed)), d, drive, amount);
      max = Math.max(max, reduction);
      const j = Math.floor(p / step);
      trace.values[j] = Math.max(trace.values[j], reduction);
      const target = ratio(-reduction),
        increment = (target - prev) / (end - p);
      if (prev !== 1 || target !== 1)
        for (let i = p; i < end; i++) {
          prev += increment;
          l[i] *= prev;
          if (r) r[i] *= prev;
        }
      prev = target;
    }
  });
  return { feed, read: () => ({ trace: max > 0.05 ? trace : undefined, reduction: max }) };
}

export function character(x: Float32Array[], rate: number, spec: Dynamics | undefined, opt: Output, bank: Oversampler) {
  const stage = characterFlow(x, rate, spec, opt, bank, available);
  stage.feed(x[0].length);
  return stage.read();
}
export function characterFlow(
  x: Float32Array[],
  rate: number,
  spec: Dynamics | undefined,
  opt: Output,
  bank: Oversampler,
  input: Advance,
) {
  const amount = (opt.amount * opt.character) / 10000;
  const flat = { feed: input, read: () => ({ reduction: 0, trace: undefined }) };
  if (!spec || !amount) return flat;
  const result = spec.ratio > 1 ? envelope(x, rate, spec, opt.drive, amount, input) : flat;
  if (!spec.blend) return result;
  const { curve, run } = harmonicCurve(spec, opt.drive, amount);
  const depth = Math.min(3, Math.max(0, Math.ceil(Math.log2(curve.gain / 4))));
  // Use the editor's oversampled residual engine. Only nonlinear content
  // travels through its reconstruction filter. Keep the direct path intact.
  const block = 65536,
    pad = 256;
  const buf = new Float32Array(block + 2 * pad);
  const history = x.map(() => ({ next: new Float32Array(pad), previous: 0, high: 0 }));
  const offset = curve.style === 'tube' || curve.style === 'diode' ? Math.exp((-2 * Math.PI * 8) / rate) : 0;
  const feed = blocks(
    x[0].length,
    block,
    result.feed,
    (from, end) => {
      for (const [c, samples] of x.entries()) {
        const { next } = history[c];
        let { previous, high } = history[c];
        for (let p = from; p < end; p += block) {
          if (p) buf.set(next);
          const count = Math.min(samples.length - p, block);
          const left = p ? pad : 0;
          const src = samples.subarray(p, p + count + pad);
          buf.set(src, left);
          const more = p + count < samples.length;
          if (more) next.set(buf.subarray(left + count - pad, left + count));
          residual(buf.subarray(0, left + src.length), bank, run, { curve, depth });
          for (let j = 0; j < count; j++) {
            let value = buf[left + j];
            if (offset) {
              // AC couple the asymmetry only. Original bass and DC pass intact.
              high = offset * high + value - previous;
              previous = value;
              value = high;
            }
            samples[p + j] += value;
          }
        }
        history[c].high = high;
        history[c].previous = previous;
      }
    },
    pad,
  );
  return { feed, read: result.read };
}
