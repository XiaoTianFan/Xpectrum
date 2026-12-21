// Run the actual shipped detector, including resampling and event grouping.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wasmKernel } from '../../src/lib/dsp/kernel.ts';
import { decodeAudioFile } from '../../src/lib/importAudio.ts';
import { breathScores } from '../../src/lib/processors/breathDetector.ts';
import { breathRegions } from '../../src/lib/processors/debreath.ts';

const root = process.argv[2];
if (!root) throw Error('Provide the data directory described in dsp/breath/README.md');
const kernel = wasmKernel(
  new WebAssembly.Instance(
    new WebAssembly.Module(readFileSync(new URL('../../src/lib/dsp/kernel.wasm', import.meta.url))),
  ),
);
const lines = (file) => readFileSync(join(root, file), 'utf8').trim().split(/\r?\n/);
const speech = new Map(
  lines('test-clean.csv')
    .slice(1)
    .map((row) => {
      const i = row.indexOf(',');
      return [row.slice(0, i), JSON.parse(row.slice(i + 1).replace(/^"|"$/g, ''))];
    }),
);
const singing = new Map();
for (const row of lines('clips.jsonl').map(JSON.parse)) {
  if (/^(f3|f8|m6|m9|m1|m4)_/.test(row.clip_id)) singing.set(row.clip_id, []);
}
for (const row of lines('breaths.jsonl').map(JSON.parse)) {
  if (row.kind === 'breath') singing.get(row.clip_id)?.push([row.start_sec, row.end_sec]);
}

// The reference interval and prediction must share at least a quarter
// of their union. Each annotation can match at most one detection.
function score(total, reference, predictions) {
  const unused = new Set(reference);
  total.events += unused.size;
  total.detected += predictions.length;
  for (const { start, end } of predictions) {
    for (const interval of unused) {
      const [a, b] = interval;
      if (Math.min(end, b) - Math.max(start, a) >= 0.25 * (Math.max(end, b) - Math.min(start, a))) {
        unused.delete(interval);
        total.matched++;
        break;
      }
    }
  }
}

for (const [folder, clips] of [
  ['test', speech],
  ['vocal', singing],
]) {
  const totals = [35, 50, 65].map((sensitivity) => ({ sensitivity, events: 0, detected: 0, matched: 0 }));
  let seconds = 0,
    ms = 0;
  for (const [id, labels] of clips) {
    const file = new File([readFileSync(join(root, folder, id + '.wav'))], id + '.wav');
    const pcm = await decodeAudioFile(file);
    const planes = [pcm.read(0)];
    seconds += pcm.duration;
    const t = performance.now();
    const scan = breathScores({ planes, kernel }, pcm.sampleRate);
    ms += performance.now() - t;
    const reference = labels.map((range) => range.map((seconds) => Math.round(seconds * 125)));
    for (const total of totals) score(total, reference, breathRegions(scan, total.sensitivity));
  }
  console.log(folder, clips.size, 'clips', seconds.toFixed(1), 'seconds', ms.toFixed(0), 'ms scanning');
  console.table(totals);
}
