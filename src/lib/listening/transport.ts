import { available, blocks, type Advance } from './flow';
import { convertDelivery } from './convert';
import { clamp } from './response';

// ITU-T G.711 µ-law round trip. The complement and polarity bits cancel
// between encode and decode. Quantize the biased 16-bit magnitude in the
// appropriate logarithmic segment and reconstruct its bin center.
export function muLaw(sample: number) {
  const code = clamp(Math.round(sample * 32768), -32635, 32635);
  const x = Math.abs(code) + 132;
  const segment = 24 - Math.clz32(x);
  const mantissa = (x >> (segment + 3)) & 15;
  const magnitude = ((132 + 8 * mantissa) << segment) - 132;
  return (code < 0 ? -magnitude : magnitude) / 32768;
}

export function telephone(x: Float32Array[], rate: number, mix: number, converter?: WebAssembly.Module) {
  const result = x.map((channel) => new Float32Array(channel.length));
  convertDelivery(
    x,
    rate,
    { codec: 'pcm', depth: 32, rate: 8000, bitrate: 0 },
    undefined,
    converter,
    (pcm, from) => pcm.forEach((samples, c) => result[c].set(samples, from)),
    muLaw,
  );
  for (const [c, channel] of x.entries()) {
    const y = result[c];
    if (mix === 1) channel.set(y);
    else for (let i = 0; i < y.length; i++) channel[i] += mix * (y[i] - channel[i]);
  }
}

// One repeatable capstan trajectory for both channels. A polyphase
// fractional delay preserves high frequencies as the read head moves.
const lobes = 12;
let phases: Float64Array[];
function phaseTable() {
  const rows: Float64Array[] = [];
  for (let k = 0; k <= 256; k++) {
    const row = new Float64Array(2 * lobes);
    let sum = 0;
    for (let j = 0; j < row.length; j++) {
      const angle = Math.PI * (j - lobes + 1 - k / 256),
        t = angle / lobes;
      row[j] = (angle ? Math.sin(angle) / angle : 1) * (0.42 + 0.5 * Math.cos(t) + 0.08 * Math.cos(2 * t));
      sum += row[j];
    }
    for (let j = 0; j < row.length; j++) row[j] /= sum;
    rows.push(row);
  }
  return rows;
}
export function flutter(x: Float32Array[], rate: number, amount: number) {
  flutterFlow(x, rate, amount, available)(x[0].length);
}
export function flutterFlow(x: Float32Array[], rate: number, amount: number, input: Advance): Advance {
  if (!amount) return input;
  phases ??= phaseTable();
  const size = 4096,
    halo = lobes + Math.ceil(rate * amount * 0.0014);
  const scratch = x.map(() => new Float32Array(size + 2 * halo));
  const n = x[0].length,
    omega = (2 * Math.PI) / rate;
  return blocks(
    n,
    size,
    input,
    (from, end) => {
      for (let p = from; p < end; p += size) {
        const count = Math.min(n - p, size);
        for (const [c, buf] of scratch.entries()) {
          // The preceding samples have already been processed in place.
          if (p) buf.copyWithin(0, size, size + halo);
          const original = x[c].subarray(p, p + count + halo);
          buf.set(original, halo);
          buf.fill(0, original.length + halo);
        }
        for (let i = 0; i < count; i++) {
          const j = p + i,
            t = j * omega;
          const drift =
            0.00088 * Math.sin(0.61 * t + 0.42 * Math.sin(0.147 * t)) +
            0.00029 * Math.sin(1.07 * t) +
            0.00006 * Math.sin(6.7 * t + 0.21 * Math.sin(0.39 * t)) +
            0.000009 * Math.sin(12.18 * t);
          const ease = Math.min(1, Math.min(j, n - 1 - j) / (0.08 * rate));
          const read = halo + i + drift * amount * rate * ease * ease * (3 - 2 * ease);
          const floor = Math.floor(read),
            start = floor - lobes + 1;
          const phase = (read - floor) * 256,
            h = Math.floor(phase),
            f = phase - h;
          const a = phases[h],
            b = phases[h + 1];
          for (let c = 0; c < x.length; c++) {
            const y = scratch[c];
            let value = 0;
            for (let k = 0; k < 2 * lobes; k++) value += y[k + start] * (a[k] + (b[k] - a[k]) * f);
            x[c][j] = value;
          }
        }
      }
    },
    halo,
  );
}
