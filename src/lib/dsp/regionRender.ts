import { BINS, HOP_SIZE as H, OVERLAP, loadKernel, normalization, type Kernel } from './kernel';
import { extendMask, fillMask, melMap } from './mask';
import { PAGE_SIZE, PcmAudio, type AudioPatch } from './pcm';
import { extent, type DropMode, type Placement, type Region } from './region';

// Preserve unmodified pages, including when an edit extends the recording.
// A prepend that is not page-aligned needs a new page grid.
async function pad(source: PcmAudio, before: number, length: number) {
  if (before === 0 && source.length === length) return source;
  const planes: Float32Array[][] = source.planes.map(() => []);
  const silence = new Float32Array(PAGE_SIZE);
  let next = performance.now() + 8;
  for (let base = 0; base < length; base += PAGE_SIZE) {
    const n = Math.min(length - base, PAGE_SIZE);
    const from = base - before;
    for (let c = 0; c < planes.length; c++) {
      const existing = source.planes[c][from / PAGE_SIZE];
      if (existing?.length === n) planes[c].push(existing);
      else if (from >= source.length || from + n <= 0) planes[c].push(silence.subarray(0, n));
      else {
        const page = new Float32Array(n);
        const skip = Math.max(0, -from);
        source.copyTo(page, skip, c, from + skip, n - skip);
        planes[c].push(page);
      }
    }
    if (performance.now() > next) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      next = performance.now() + 8;
    }
  }
  return PcmAudio.fromPages(planes, source.sampleRate, length);
}

// Move complex coefficients, including phase advance between successive
// windows. A shift of one bin advances by a quarter cycle per hop. Without
// this rotation, overlapping windows cancel odd-bin shifts.
function translate(kernel: Kernel, frames: number, first: number, bins: number) {
  const { input, output, weights } = kernel;
  kernel.readBand(frames, BINS);
  input.fill(0, 0, frames * 2 * BINS);
  const low = Math.max(0, -bins),
    high = Math.min(BINS, BINS - bins);
  for (let f = 0; f < frames; f++) {
    const phase = ((f + first) * bins) & 3;
    const cos = phase === 0 ? 1 : phase === 2 ? -1 : 0;
    const sin = phase === 1 ? 1 : phase === 3 ? -1 : 0;
    for (let k = low; k < high; k++) {
      const weight = weights[f * BINS + k];
      if (!weight) continue;
      const i = f * 2 * BINS + k;
      const re = output[i],
        im = output[i + BINS];
      // DC has no mirrored negative-frequency partner.
      const scale = (weight / 255) * (k === 0 ? 0.5 : k + bins === 0 ? 2 : 1);
      input[i + bins] = scale * (cos * re - sin * im);
      input[i + bins + BINS] = k + bins === 0 ? 0 : scale * (sin * re + cos * im);
    }
  }
  kernel.inverseBand(frames, BINS);
}

// Evaluate the same centered mask as Solo on the source sample clock. For
// Replace, read the destination at the identical sub-hop offset and move
// only the weights, so unrelated bins at the destination survive.
function project(
  kernel: Kernel,
  clip: Region,
  audio: PcmAudio,
  start: number,
  n: number,
  offset: number,
  bins: number,
  destination: boolean,
) {
  const first = Math.floor(start / H) - OVERLAP;
  const frames = Math.ceil((start + n) / H) - first;
  const total = Math.ceil(clip.audio.length / H);
  const from = first + 2;
  const left = Math.max(0, -from);
  const right = Math.min(frames, total - from);
  const { input, output, weights } = kernel;
  fillMask(
    clip.spectral,
    from + left,
    right - left,
    total,
    melMap(audio.sampleRate, BINS).rows,
    weights.subarray(left * BINS),
  );
  extendMask(weights, left, right, frames);
  if (destination && bins) {
    for (let f = 0; f < frames; f++) {
      const row = weights.subarray(f * BINS, (f + 1) * BINS);
      if (bins > 0) {
        row.copyWithin(bins, 0);
        row.fill(0, 0, bins);
      } else {
        row.copyWithin(0, -bins);
        row.fill(0, BINS + bins);
      }
    }
  }
  const width = (frames + OVERLAP) * H;
  const base = first * H + offset;
  const skip = Math.max(0, -base);
  return audio.planes.map((_, c) => {
    input.fill(0, 0, width);
    audio.copyTo(input, skip, c, base + skip, width - skip);
    if (!destination && bins) translate(kernel, frames, first, bins);
    else kernel.gain(frames, 1);
    const samples = output.slice(start - first * H, start - first * H + n);
    for (let i = 0; i < n; i++) samples[i] *= normalization[OVERLAP * H + ((start + i) % H)];
    for (const span of clip.whole) {
      const a = Math.max(start, span.start),
        b = Math.min(start + n, span.end);
      if (b > a) audio.copyTo(samples, a - start, c, a + offset, b - a);
    }
    if (clip.inverted) {
      const original = audio.read(c, start + offset, n);
      for (const span of clip.selected) {
        const a = Math.max(0, span.start - start),
          b = Math.min(n, span.end - start);
        for (let i = a; i < b; i++) original[i] -= samples[i];
      }
      return original;
    }
    return samples;
  });
}

export async function renderRegion(p: Placement, drop: DropMode, kernel?: Kernel, target = p.clip.audio) {
  const { clip, mode, offset, bins } = p;
  const { before, length } = extent(p, target);
  if (!Number.isSafeInteger(length) || length > 0x7fffffff)
    throw Error('This placement exceeds the supported track length.');
  if (!clip.full) kernel ??= await loadKernel();
  const original = clip.audio;
  let next = performance.now() + 8;
  // Each pass reads immutable input, even for overlapping moves. Complete
  // the cut first so Replace cannot subtract the same material twice.
  async function pass(base: PcmAudio, cut: boolean) {
    const shift = cut ? 0 : before + offset;
    const patches: AudioPatch[] = [];
    for (const span of clip.spans) {
      for (let i = span.start; i < span.end; i += PAGE_SIZE) {
        const n = Math.min(PAGE_SIZE, span.end - i);
        const at = i + shift;
        const samples = base.planes.map((_, c) => base.read(c, at, n));
        if (clip.full) {
          samples.forEach((out, c) => {
            if (cut) out.fill(0);
            else if (drop === 'replace') original.copyTo(out, 0, c, i, n);
            else {
              const part = original.read(c, i, n);
              for (let j = 0; j < n; j++) out[j] += part[j];
            }
          });
        } else {
          const remove =
            cut || drop === 'replace' ? project(kernel, clip, base, i, n, shift, cut ? 0 : bins, true) : null;
          const add = cut ? null : project(kernel, clip, original, i, n, 0, bins, false);
          samples.forEach((out, c) => {
            for (let j = 0; j < n; j++) out[j] += (add ? add[c][j] : 0) - (remove ? remove[c][j] : 0);
          });
        }
        patches.push({ start: at, samples });
        if (performance.now() > next) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          next = performance.now() + 8;
        }
      }
    }
    return base.withPatches(patches);
  }
  const cut = mode === 'move' ? await pass(original, true) : target;
  return pass(await pad(cut, before, length), false);
}
