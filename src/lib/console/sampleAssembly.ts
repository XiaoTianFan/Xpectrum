import { chunks, convertedFrames, Resampler } from '../dsp/resample';
import { inspectTuning } from './sampleAnalysis';
import { sampleBlock, prepareLevels } from './sampleData';
import { maxSampleSeconds, sliceAt, sliceLimit, type Slice, type SampleSource } from './sampler';

export type Piece = { name: string; rate: number; planes: Float32Array[]; cut?: Slice };
export const rootModes = { listen: 'Learn pitches', label: 'Notes in filenames', step: 'Adjacent keys' };
export type BuildRequest = {
  kind: 'assemble';
  pieces: Piece[];
  name: string;
  mode: 'zones' | 'slices';
  roots: keyof typeof rootModes;
};
export function namedKey(name: string) {
  const m = /(?:^|[^a-z0-9])([a-g])([#♯b♭]?)(-?\d)(?=$|[^a-z0-9])/i.exec(name);
  if (!m) return;
  const key =
    12 * (Number(m[3]) + 1) + 'C D EF G A B'.indexOf(m[1].toUpperCase()) + (m[2] ? (/[b♭]/i.test(m[2]) ? -1 : 1) : 0);
  return key >= 0 && key < 128 ? key : undefined;
}
// Convert each sound in isolation, preserving the highest source rate.
// The rate converter and onset detector never see neighboring samples.
export function assemble({ pieces, name, mode, roots }: BuildRequest) {
  if (!pieces.length || pieces.length > sliceLimit) throw new Error('Choose up to ' + sliceLimit + ' samples.');
  const rate = Math.max(...pieces.map((p) => p.rate));
  const channels = Math.max(...pieces.map((p) => p.planes.length));
  if (
    channels > 2 ||
    pieces.some(
      (p) =>
        !(p.rate >= 8000 && p.rate <= 96000) ||
        !p.planes[0]?.length ||
        p.planes.some((c) => c.length !== p.planes[0].length),
    )
  )
    throw new Error('Choose mono or stereo samples from 8 to 96 kHz.');
  const lengths = pieces.map((p) => convertedFrames(p.planes[0].length, p.rate / rate));
  const frames = lengths.reduce((sum, n) => sum + n, 0);
  if (frames > rate * maxSampleSeconds)
    throw new Error('The combined sounds exceed ' + maxSampleSeconds + ' seconds. Trim the clips or remove a sound.');
  const planes = Array.from({ length: channels }, () => sampleBlock(frames));
  let at = 0;
  const slices: Slice[] = [];
  const converters = new Map<number, Resampler>();
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    const label = piece.name.slice(0, 120);
    const cut: Slice = piece.cut ? { ...piece.cut, frame: at } : { ...sliceAt(at), label };
    if (mode === 'zones' && cut.root === undefined) {
      const detected =
        roots === 'listen' ? inspectTuning(piece.planes, piece.rate, [0, piece.planes[0].length])[0] : null;
      const fromName = roots !== 'step' ? namedKey(piece.name) : undefined;
      cut.root = detected?.root ?? fromName ?? 60 + i;
      if (detected) cut.correction = detected.correction;
    }
    slices.push(cut);
    const ratio = piece.rate / rate;
    if (ratio === 1) {
      for (let c = 0; c < channels; c++) planes[c].set(piece.planes[c] ?? piece.planes[0], at);
    } else {
      let converter = converters.get(ratio);
      if (!converter) {
        converter = new Resampler(ratio);
        if (converters.size < 4) converters.set(ratio, converter);
      }
      for (const block of chunks(piece.planes[0].length, ratio)) {
        const input = piece.planes.map((x) => x.subarray(block.start, block.start + block.length));
        const result = converter.convert(input, block);
        for (let c = 0; c < channels; c++) planes[c].set(result[c] ?? result[0], at + block.offset);
      }
    }
    at += lengths[i];
  }
  const sample: SampleSource = {
    id: crypto.randomUUID(),
    name: (name.trim() || 'Combined sounds').slice(0, 512),
    rate,
    channels,
    frames,
    planes,
    levels: prepareLevels(planes),
  };
  return { sample, slices };
}
