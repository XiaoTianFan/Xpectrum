// The score carries its own source library. Extract *only* the embedded
// recordings, not a mix or a rendered stem. Rebuilding is entirely local.
import { readFileSync } from 'node:fs';
import { validateSessionHeader } from '../../src/lib/console/project.ts';
import type { Project } from '../../src/lib/console/model.ts';
import type { SampleSource } from '../../src/lib/console/sampler.ts';

export function decode(bytes: Buffer) {
  const offset = 12 + bytes.readUInt32LE(8);
  const { project: header, documents } = validateSessionHeader(JSON.parse(bytes.toString('utf8', 12, offset)));
  // The session header omits the PCM planes. Attach them below in
  // archive order, just as openSession does in the Studio.
  const project = header as Project;
  let pos = offset;
  const read = ({ channels, frames }: Pick<SampleSource, 'channels' | 'frames'>) =>
    Array.from({ length: channels }, () => {
      const data = new Float32Array(frames);
      new Uint8Array(data.buffer).set(bytes.subarray(pos, pos + 4 * frames));
      pos += frames * 4;
      return data;
    });
  const pcm = new Map(documents.map((d) => [d.id, read(d)]));
  const samples = new Map<string, Float32Array[]>();
  for (const t of project.tracks) {
    const a = t.instrument?.sample;
    if (!a) continue;
    if (!samples.has(a.id)) samples.set(a.id, read(a));
    a.planes = samples.get(a.id);
  }
  if (pos !== bytes.length) throw Error('Unexpected PCM layout');
  return { project, documents, pcm };
}
const input = decode(
  readFileSync(
    process.env.GLASS_SOURCE ?? new URL('../../public/demo/The-Weather-Inside-Glass.xpectrum', import.meta.url),
  ),
);
const names = {
  felt: 'Felt • D4',
  bell: 'A glass, +10 cents',
  pads: 'A wet paper kit',
  cello: 'Open D • bow grain',
  air: 'Breath • bottle mouth',
  paper: 'Paper • score for tearing',
  drops: 'Water • close hydrophone',
  bow: 'Glass • a strike in reverse',
  ink: 'Image • Meniscus',
  reed: 'Image • Wavetable and ice',
  light: 'Film • Crossing lights',
  poem: 'Text • Weather and water',
  fog: 'Breath • Four sides of a pane',
  rush: 'Breath • In pursuit',
  pour: 'Water • Filling the neck',
  pane: 'Rain • Skylight',
  shards: 'Glass • Three fractures',
  knocks: 'Percussion • Table for two',
  rim: 'Glass • Singing rim',
  clarinet: 'Clarinet • Chalumeau D',
};
export type Sound = keyof typeof names;
export function recording(key: Sound, id: string): SampleSource {
  const name = names[key];
  const doc = input.documents.find((d) => d.name === name + '.wav');
  const sample = input.project.tracks.map((t) => t.instrument?.sample).find((s) => s?.name === name);
  const object = doc ?? sample;
  if (!object) throw Error('Missing source: ' + name);
  const { rate, channels, frames } = object;
  return { id, name, rate, channels, frames, planes: doc ? input.pcm.get(doc.id) : sample.planes };
}
