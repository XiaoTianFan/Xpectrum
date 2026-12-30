import { writeFileSync, readFileSync, mkdirSync, openSync, closeSync, writeSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buildPlan } from '../../src/lib/console/graph.ts';
import { Mixer, type Bank } from '../../src/lib/console/render.ts';
import { SLAB, makeFilter } from '../../src/lib/console/source.ts';
import { warpWindow } from '../../src/lib/console/model.ts';
import { archive } from '../../src/lib/console/project.ts';
import { validLane } from '../../src/lib/console/automation.ts';
import { instrumentSchema } from '../../src/lib/console/instrumentSchema.ts';
import { midiDevicesSchema } from '../../src/lib/console/midiDevicesSchema.ts';
import { time } from './time.ts';
import { p, lib, title } from './score.ts';
import { decode } from './library.ts';
import { groupAndConform } from './ensemble.ts';
import './movements.ts';
groupAndConform();
const rate = +(process.env.HZ ?? 48000);
const dir = (process.env.OUT ?? './glass-print') + '/',
  label = process.env.TAKE ?? 'glass';
mkdirSync(dir, { recursive: true });
for (const t of p.tracks) {
  if (t.instrument) {
    t.instrument.notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    const test = instrumentSchema.safeParse(t.instrument);
    if (!test.success) throw Error(t.name + ' ' + test.error.message.slice(0, 450));
  }
  if (t.midiDevices) midiDevicesSchema.parse(t.midiDevices);
  for (const [k, ps] of Object.entries(t.mix.curves))
    if (!validLane(k, ps, t)) throw Error(t.name + ' ' + k + ' invalid ' + JSON.stringify(ps).slice(0, 520));
}
p.clips.sort((a, b) => a.start - b.start);
const a = await archive(p, lib, title, new AbortController().signal, () => {});
const bytes = Buffer.from(await a.arrayBuffer());
writeFileSync(dir + label + '.xpectrum', bytes);
// Reopen the serialized score before every bounce. Decode documents and samples
// exactly as stored, including any separation between the two.
const { project: score, documents, pcm } = decode(bytes);
const plan = buildPlan(score, lib, rate);
const bank: Bank = new Map();
const sims = readFileSync(new URL('../../src/lib/dsp/console.wasm', import.meta.url));
function enter(i: number, planes: Float32Array[], hz: number) {
  const blocks = [];
  for (let o = 0; o < planes[0].length; o += SLAB) blocks.push(planes.map((a) => a.subarray(o, o + SLAB)));
  bank.set(i, hz === rate ? planes : { length: planes[0].length, blocks, filter: makeFilter(hz, rate, sims) });
}
for (const d of documents) enter(d.id, pcm.get(d.id), d.rate);
for (const ch of plan.channels)
  for (const v of ch.voices) {
    if (!v.warped || bank.has(v.source)) continue;
    const { document, edit } = v.warped;
    const { start, count, output, rate: r } = warpWindow(edit, lib.get(document).buffer);
    const planes = pcm.get(document).map((x) => x.slice(start, start + count));
    const results = await time(planes, r, edit);
    if (Math.abs(results[0].length - output) > 1) throw Error('invalid warp');
    enter(v.source, results, r);
  }
const log = plan.channels.map((ch, i) => ({
  name: score.tracks.find((t) => t.id === ch.id).name,
  notes: ch.instrument?.notes.length || 0,
  clips: ch.voices.length,
  peak: 0,
  data: [],
}));
console.log(
  label,
  plan.frames / rate,
  'seconds',
  p.tracks.length,
  'strips',
  p.clips.length,
  'clips',
  log.reduce((s, t) => s + t.notes, 0),
  'notes',
  a.size,
  'bytes',
);
if (process.env.CHECK) process.exit(0);
const block = +(process.env.BLOCK ?? 1024);
const mix = new Mixer(plan, bank, block);
const end = Math.min(plan.frames, Math.round(rate * +(process.env.END || 10000))),
  start = Math.round(rate * +(process.env.START || 0));
const fd = openSync(dir + label + '.f32', 'w');
const data = new Float32Array(block * 2);
const stat = log.map(() => [0, 0, 0]);
const clock = performance.now();
for (let i = start; i < end; i += block) {
  const frames = Math.min(end - i, block);
  mix.process(i, frames);
  const { left, right } = mix.master;
  for (let j = 0; j < frames; j++) {
    data[j * 2] = left[j];
    data[j * 2 + 1] = right[j];
  }
  writeSync(fd, data, 0, frames * 8);
  const finish = i + frames === end || Math.floor((i + frames) / rate) !== Math.floor(i / rate);
  mix.channels.forEach(({ left, right }, k) => {
    const s = stat[k];
    let peak = s[0],
      total = s[1];
    for (let j = 0; j < frames; j++) {
      peak = Math.max(peak, Math.abs(left[j]), Math.abs(right[j]));
      total += left[j] ** 2 + right[j] ** 2;
    }
    s[0] = peak;
    s[1] = total;
    s[2] += frames * 2;
    if (finish) {
      log[k].peak = Math.max(log[k].peak, peak);
      log[k].data.push([peak, Math.sqrt(total / s[2])]);
      s.fill(0);
    }
  });
}
closeSync(fd);
writeFileSync(dir + label + '.json', JSON.stringify(log));
console.log('Render', ((performance.now() - clock) / 1000).toFixed(3));
if (!process.env.QUIET)
  console.log(log.map((t) => t.name + ' ' + Math.round(20 * Math.log10(t.peak)) + 'dB').join(' / '));
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-f',
  'f32le',
  '-ar',
  String(rate),
  '-ac',
  '2',
  '-i',
  dir + label + '.f32',
  '-c:a',
  'pcm_f32le',
  dir + label + '.wav',
]);
