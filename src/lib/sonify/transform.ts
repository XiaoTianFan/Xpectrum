import { fft, inverseFft } from '../fft';
import { BINS, HOP_SIZE as hop, WINDOW_SIZE as size, hann } from '../dsp/kernel';
import { melMap } from '../dsp/mask';
import { gainMask } from '../dsp/feather';
import { complementSpans, selectionSpan, selectionSpans } from '../dsp/playbackLoop';
import { clamp, type Field, type Settings, type Edit, type Report } from './model';
import { empty, lookup } from './synthesis';

// Prepare only the source interval the user will hear. The history store
// splices this exact result into the current revision after approval.
function selection(edit: Edit, c: number) {
  const { regions, rate, length, start, inverted, hardness } = edit;
  const channel = regions.filter((r) => {
    if (r.channels && r.channels !== 'all' && !r.channels.includes(c)) return false;
    const span = selectionSpan(r, length);
    return span.end > span.start;
  });
  const direct = !regions.length || (inverted && !channel.length);
  const spectral = channel.some((r) => r.type !== 'time');
  // Playback treats an empty set as the entire song. For an edit the
  // other channel of a channel-specific selection must remain untouched.
  const intervals = channel.length ? selectionSpans(channel, length) : [];
  const times =
    direct || (inverted && spectral)
      ? [{ start: 0, end: length }]
      : inverted
        ? complementSpans(intervals, length)
        : intervals;
  const mask = spectral ? new Uint8Array(64 * BINS) : null;
  let first = -1;
  const total = Math.ceil(length / hop),
    rows = melMap(rate, BINS).rows;
  function read(center: number) {
    if (!mask) return 0;
    const col = clamp(Math.floor((start + center) / hop), 0, total - 1);
    if (first < 0 || col >= first + 64) {
      first = col;
      mask.fill(0);
      gainMask(channel, first, Math.min(total - first, 64), total, rows, mask, rate, hardness);
    }
    return (col - first) * BINS;
  }
  return { read, mask, times };
}

// For directly synthesized text pulses and wavetables, use the sounding
// partials as the mask. The short symmetric kernel spreads a line across
// adjacent bins so a carrier needn't hit exactly the same tuning.
function partials(source: Float32Array, center: number, re: Float32Array, im: Float32Array, dest: Float32Array) {
  im.fill(0);
  for (let i = 0; i < size; i++) re[i] = (source[i + center - BINS] ?? 0) * hann[i];
  fft(re, im);
  let max = 0.1;
  for (let k = 0; k < BINS; k++) {
    const amp = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    re[k] = amp;
    max = Math.max(amp, max);
  }
  for (let k = 0; k < BINS; k++) {
    const r = Math.max(2, Math.round(0.022 * k));
    let m = 0;
    for (let j = Math.max(0, k - r); j <= Math.min(BINS - 1, k + r); j++)
      m = Math.max(m, re[j] * (1 - Math.abs(j - k) / (r + 1)));
    dest[k] = Math.sqrt(m / max);
  }
}

export function transform(
  edit: Edit,
  s: Settings,
  map: Field | undefined,
  sound: Float32Array[] | undefined,
  report: Report,
) {
  const { dry, rate, start, inverted } = edit;
  const layer = s.output === 'layer',
    length = dry[0].length;
  const out = empty(length, dry.length);
  const scale = 10 ** (s.level / 20);
  const projected = !layer && map ? lookup(map, s, rate, size, length / hop) : undefined;
  const levels = projected?.levels ?? new Float32Array(BINS);
  const bin = rate / size,
    first = Math.max(1, Math.ceil(s.low / bin)),
    end = Math.min(BINS, 1 + Math.floor(s.high / bin));
  const re = new Float32Array(size),
    im = new Float32Array(size);
  const norm = Float32Array.from(
    { length: hop },
    (_, i) => 1 / (hann[i] ** 2 + hann[i + hop] ** 2 + hann[i + 2 * hop] ** 2 + hann[i + 3 * hop] ** 2),
  );
  for (let c = 0; c < dry.length; c++) {
    const { mask, times, read } = selection(edit, c);
    if (!times.length) {
      out[c].set(dry[c]);
      continue;
    }
    const input = layer ? sound[c] : dry[c];
    const wet = out[c];
    if (!mask && layer) wet.set(input);
    else if (times.length)
      for (let a = -size + hop; a < length; a += hop) {
        const center = a + BINS;
        const offset = read(center);
        if (!layer) {
          if (projected) projected.column(clamp(center / length));
          else partials(sound[0], center, re, im, levels);
        }
        im.fill(0);
        for (let i = 0; i < size; i++) re[i] = (input[a + i] ?? 0) * hann[i];
        fft(re, im);
        // Calculate a delta. A white mask and untouched bins stay bit exact.
        for (let k = 0; k <= BINS; k++) {
          let factor = 1;
          if (mask) {
            const weight = mask[offset + Math.min(k, BINS - 1)] / 255;
            factor = inverted ? 1 - weight : weight;
          }
          if (!layer) {
            if (k < first || k >= end) factor = 0;
            else factor *= 10 ** ((-s.depth * (1 - clamp(levels[k]))) / 20) - 1;
          }
          re[k] *= factor;
          im[k] *= factor;
          if (k > 0 && k < BINS) {
            re[size - k] = re[k];
            im[size - k] = -im[k];
          }
        }
        inverseFft(re, im);
        for (let j = Math.max(0, -a); j < Math.min(size, length - a); j++)
          wet[a + j] += re[j] * hann[j] * norm[j % hop];
        if (!(a % (hop * 32))) report((c + clamp(a / length)) / dry.length);
      }
    // Trim synthesis-window spill beyond exact time selections and taper
    // both sides of each cut. Leave every gap and unaffected channel alone.
    let cursor = 0;
    for (const time of times) {
      const a = clamp(time.start - start, 0, length),
        b = clamp(time.end - start, 0, length);
      const fade = Math.min((b - a) / 2, rate * (0.004 + 0.025 * (1 - edit.hardness / 100)));
      wet.set(dry[c].subarray(cursor, a), cursor);
      for (let i = a; i < b; i++) {
        const t = fade ? Math.min(1, (i - a) / fade, (b - 1 - i) / fade) : 1;
        wet[i] = dry[c][i] + wet[i] * (layer ? scale : 1) * t * t * (3 - 2 * t);
      }
      cursor = b;
    }
    wet.set(dry[c].subarray(cursor), cursor);
  }
  return out;
}
