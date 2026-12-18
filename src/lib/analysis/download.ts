import { Zip, ZipDeflate } from 'fflate';
import { dimensions, ids, names, type Result } from './model';

import { filename, type DownloadOptions, type Format } from './prepare';

function metadata(result: Result, options: DownloadOptions) {
  if (!options.settings) return {};
  const { rate, duration, frames, window, hop, options: { groups: _groups, ...setup } } = result;
  const melCentersHz = options.dataset === 'timeline' && options.timeline.includes('mel') &&
    result.series.mel ? Array.from({ length: 24 }, (_, i) =>
      Number((700 * Math.expm1((i+1)/25 * Math.log1p(rate/1400))).toFixed(2))) : undefined;
  return { rate, duration, frames, window, hop, options: setup, melCentersHz };
}

function* serialize(result: Result, options: DownloadOptions, format: Format) {
  const json = format === 'json';
  const sep = format === 'tsv' ? '\t' : ',';
  const info = json ? metadata(result, options) : {};
  if (options.dataset === 'summary') {
    const entries = Object.entries(result.summary).filter(([key]) => options.summary.includes(key));
    if (json) yield JSON.stringify({ ...info, summary: Object.fromEntries(entries) }, null, 2);
    else {
      const cell = (v: string | number) => /[",\t\r\n]/.test(String(v)) ? '"' + String(v).replaceAll('"', '""') + '"' : v;
      yield [['measurement', 'value'], ...entries].map(row => row.map(cell).join(sep)).join('\n') + '\n';
    }
    return;
  }

  const events = options.dataset === 'onsets';
  const columns: { values: Float32Array; count: number; index: number; gap: boolean }[] = [];
  const header: string[] = [options.unit];
  if (!events) for (const id of ids) {
    const values = result.series[id];
    if (!values || !options.timeline.includes(id)) continue;
    const count = dimensions(id);
    for (let index = 0; index < count; index++) {
      header.push(count === 1 ? id : id + '_' + (id === 'chroma' ? names[index] : id === 'mel' ? index+1 : index));
      columns.push({ values, count, index, gap: id === 'tempo' || id === 'pitch' });
    }
  }
  yield json ? JSON.stringify({ ...info, columns: header }).slice(0,-1) + ',"rows":[\n' : header.join(sep) + '\n';
  const scale = options.unit === 'milliseconds' ? 1000 : 1;
  let text = '';
  const rows = events ? result.attacks.length : result.frames;
  for (let f = 0; f < rows; f++) {
    const time = events ? result.attacks[f] : f * result.hop / result.rate;
    if (json) text += f ? ',\n[' : '[';
    text += (time * scale).toFixed(6);
    for (const {values, count, index, gap} of columns) {
      const v = values[f * count + index];
      text += sep + (!Number.isFinite(v) || (gap && !v) ? (json ? 'null' : '') : Number(v.toPrecision(7)));
    }
    text += json ? ']' : '\n';
    if (f % 512 === 511) { yield text; text = ''; }
  }
  yield text + (json ? '\n]}' : '');
}

const mime = { json: 'application/json', csv: 'text/csv', tsv: 'text/tab-separated-values' };
export function buildDownload(result: Result, options: DownloadOptions) {
  const { formats } = options;
  if (!formats.length || (options.dataset !== 'onsets' && !options[options.dataset].length))
    throw new Error('Select a format and at least one measurement.');
  if (formats.length === 1) return new Blob([...serialize(result,options,formats[0])],
    { type: mime[formats[0]] + ';charset=utf-8' });
  // Feed a few hundred rows at a time to avoid holding multiple complete text files.
  const parts: BlobPart[] = [];
  const encoder = new TextEncoder();
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    parts.push(chunk as Uint8Array<ArrayBuffer>);
  });
  for (const format of formats) {
    const file = new ZipDeflate(filename(options,format), { level: 1 });
    zip.add(file);
    for (const text of serialize(result,options,format)) file.push(encoder.encode(text));
    file.push(new Uint8Array(), true);
  }
  zip.end();
  return new Blob(parts, { type: 'application/zip' });
}
