import './movements.ts';
import { beatAt, bpmAt, type TempoPoint } from '../../src/lib/console/tempo.ts';
import { resolveInsert } from '../../src/lib/console/rack.ts';
import { valueAt, type Track } from '../../src/lib/console/model.ts';
import { p, rd, phrase, lane } from './score.ts';

// The eight shorter movements are the exposition. Compose *into* it:
// open the score at a breath or a cadence, leaving both the original
// playing and any sounds already ringing at the seam at their real speed.
// Rows are old second, new length, added beats, intermediate (s, bpm).
const windows: [number, number, number, number[][]][] = [
  [
    40,
    52,
    52,
    [
      [12, 40],
      [24, 60],
      [40, 72],
    ],
  ],
  [
    88,
    96,
    120,
    [
      [24, 52],
      [48, 68],
      [72, 92],
    ],
  ],
  [
    128,
    40,
    76,
    [
      [10, 72],
      [20, 120],
      [30, 144],
    ],
  ],
  [
    200,
    48,
    48,
    [
      [12, 55.2],
      [24, 84],
      [36, 60],
    ],
  ],
  [
    272,
    104,
    96,
    [
      [20, 36],
      [36, 54],
      [60, 66],
      [76, 84],
      [84, 36],
    ],
  ],
  [
    336,
    48,
    88,
    [
      [12, 100],
      [24, 80],
      [36, 120],
    ],
  ],
  [
    360,
    64,
    100,
    [
      [8, 80],
      [20, 40],
      [36, 80],
      [48, 120],
      [56, 130],
    ],
  ],
  [
    432,
    72,
    84,
    [
      [18, 72],
      [36, 88],
      [54, 60],
    ],
  ],
];
const old = p.tempo;
export function printed(t: number, anticipation = 0) {
  let time = t;
  for (const [cut, length] of windows) if (t >= cut - anticipation) time += length;
  return rd(time);
}

for (const t of p.tracks) {
  for (const note of t.instrument?.notes ?? []) note.start = printed(note.start, 0.084);
  for (const device of [t.midiDevices?.sequence, t.midiDevices?.melody])
    if (device) device.start = printed(device.start);
  for (const [key, points] of Object.entries(t.mix.curves)) {
    if (!points.length) continue;
    // Hold across a new passage instead of changing a slope in the old
    // phrase. Local rides below can replace part or all of that hold.
    const result = points.map(({ time, value }) => ({ time: printed(time), value }));
    for (const [cut, length] of windows) {
      if (cut <= points[0].time || cut > points.at(-1).time) continue;
      const value = rd(valueAt(points, cut, 0));
      result.push({ time: printed(cut) - length, value });
      if (!points.some((v) => v.time === cut)) result.push({ time: printed(cut), value });
    }
    t.mix.curves[key] = result.sort((a, b) => a.time - b.time);
  }
}
for (const c of p.clips) c.start = printed(c.start, 0.04);
for (const m of p.markers) m.time = printed(m.time);
const pulse = new Map<number, TempoPoint>();
for (const k of old) {
  const time = printed(k.time);
  pulse.set(time, { ...k, time });
}
for (const [cut, length, , anchors] of windows) {
  const end = printed(cut);
  const bpm = rd(bpmAt(old, cut));
  if (!pulse.has(end)) pulse.set(end, { time: end, bpm, shape: 'ramp' });
  // The first inserted breath keeps the 60 BPM of movement I before
  // handing 72 BPM to the piano. All other cuts inherit the local tempo.
  for (const [offset, speed] of [[0, cut === 40 ? 60 : bpm], ...anchors]) {
    const time = end - length + offset;
    pulse.set(time, { time, bpm: speed, shape: 'ramp' });
  }
}
p.tempo = Array.from(pulse.values()).sort((a, b) => a.time - b.time);
for (const [cut, length, count] of windows) {
  const end = printed(cut);
  const beats = beatAt(p.tempo, end) - beatAt(p.tempo, end - length);
  if (Math.abs(beats - count) > 1e-6) throw Error('Unexpected beat count at ' + cut + ': ' + beats);
}
for (const m of p.markers) {
  const bars = beatAt(p.tempo, m.time) / p.beats;
  if (Math.abs(bars - Math.round(bars)) > 1e-6) throw Error(m.name + ' is not at a bar line');
}
export const hz = (key: number) => 440 * 2 ** ((key - 69) / 12);
export function variation(index: number) {
  const [cut, length, beats] = windows[index - 1];
  const time = printed(cut) - length;
  const sec = (offset: number) => rd(time + offset);
  return { ...phrase(time), sec, time, length, beats };
}

// Draw a bounded mixer gesture and put the old curve back on both sides.
// This also handles a parameter with no automation before the variation.
export function ride(track: Track, key: string, coords: number[][], margin = 0.2) {
  const old = track.mix.curves[key] ?? [];
  const before = Math.max(0, rd(coords[0][0] - margin));
  const after = rd(coords.at(-1)[0] + margin);
  // Fader and pan automation are offsets. The score writes gain
  // *changes* but stage positions in absolute left/right coordinates.
  // A zero here must really meet at centre even with a panned strip.
  const fallback =
    key === 'pan' || key === 'gain'
      ? 0
      : key.startsWith('fx.')
        ? resolveInsert(track.mix.fx)[key.slice(3)]
        : key.startsWith('synth.')
          ? track.instrument.patch[key.slice(6)]
          : key.startsWith('sampler.')
            ? track.instrument.sampler[key.slice(8)]
            : key.startsWith('send.')
              ? track.sends.find((t) => t.to === key.split('.')[1]).gain
              : track.mix[key];
  const read = (time: number) => valueAt(old, time, Number(fallback));
  const keep = old.filter((p) => p.time < before || p.time > after);
  track.mix.curves[key] = keep;
  lane(track, key, [
    ...(before < coords[0][0] ? [[before, read(before)]] : []),
    ...(key === 'pan' ? coords.map(([x, y]) => [x, y - track.mix.pan]) : coords),
    [after, read(after)],
  ]);
}
export const local = (sec: (s: number) => number) => (track: Track, key: string, points: number[][], margin?: number) =>
  ride(
    track,
    key,
    points.map(([x, v]) => [sec(x), v]),
    margin,
  );
export const route = (to: Track) => 'send.' + to.id + '.gain';

// Seconds from the first strike of the breaking glass. The falling
// gesture in VII survives as a different player's phrasing in VIII.
export const fall = [0, 0.15, 0.395, 0.505, 0.63, 0.755, 0.845, 0.92, 1.055, 1.15, 1.31];
