import { fft } from '../fft';
export type CodecSpectrum = { frequencies: number[]; source: number[]; decoded: number[]; difference: number[] };

// Compare equally spaced Hann windows in the source and round trip.
// Use both channels' power, so panning and polarity cannot hide losses.
export function codecSpectrum(source: Float32Array[], rate: number) {
  const size = Math.min(8192, 2 ** Math.round(Math.log2(rate / 20)));
  const upper = Math.min(24000, rate / 2);
  const low = Math.max(20, rate / size);
  const frequencies = Array.from({ length: 56 }, (_, i) => low * (upper / low) ** (i / 55));
  const band = new Uint8Array(size / 2 + 1);
  for (let k = 1; k < band.length; k++)
    band[k] = Math.min(56, Math.max(0, Math.round((55 * Math.log((k * rate) / size / low)) / Math.log(upper / low))));
  const win = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const re = new Float64Array(size),
    im = new Float64Array(size);
  const power = Array.from({ length: 3 }, () => new Float64Array(frequencies.length));
  const step = Math.max(1, Math.ceil(source[0].length / 16384 / 96));
  let windows = 0,
    index = 0;
  return {
    push(decoded: Float32Array[], start: number) {
      if (index++ % step) return;
      const count = Math.min(size, decoded[0].length);
      const from = Math.floor((decoded[0].length - count) / 2);
      const offset = Math.floor((size - count) / 2);
      for (let c = 0; c < source.length; c++) {
        re.fill(0);
        im.fill(0);
        for (let i = 0; i < count; i++) {
          re[offset + i] = source[c][start + from + i] * win[offset + i];
          im[offset + i] = decoded[c][from + i] * win[offset + i];
        }
        fft(re, im);
        // Unpack the FFT of source + j*decoded into two complex spectra.
        for (let k = 1; k <= size / 2; k++) {
          const b = band[k];
          if (b >= frequencies.length) continue;
          const x = re[k] + re[size - k],
            y = im[k] - im[size - k],
            u = im[k] + im[size - k],
            v = re[size - k] - re[k];
          power[0][b] += x * x + y * y;
          power[1][b] += u * u + v * v;
          power[2][b] += (x - u) ** 2 + (y - v) ** 2;
        }
        windows++;
      }
    },
    finish(): CodecSpectrum {
      // Interpolate the few logarithmic low bands narrower than one FFT bin.
      const scale = 1 / (0.75 * size * size * Math.max(1, windows));
      const db = power.map((p) => {
        const points = Array.from(p, (x) => 10 * Math.log10(Math.max(1e-14, x * scale)));
        for (let i = 0; i < points.length; i++) {
          if (band.includes(i, 1)) continue;
          let a = i - 1,
            b = i + 1;
          while (b < points.length && !band.includes(b, 1)) b++;
          points[i] =
            a < 0 ? points[b] : b === points.length ? points[a] : points[a] + (points[b] - points[a]) / (b - a);
        }
        return points;
      });
      return { frequencies, source: db[0], decoded: db[1], difference: db[2] };
    },
  };
}
