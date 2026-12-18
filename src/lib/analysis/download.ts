import { dimensions, ids, names, type Result } from './model';

export function csv(result: Result) {
  const columns: { values: Float32Array; count: number; index: number }[] = [];
  const header = ['seconds'];
  for (const id of ids) {
    if (!result.series[id]) continue;
    const count = dimensions(id);
    for (let index = 0; index < count; index++) {
      header.push(count === 1 ? id : id + '_' + (id === 'chroma' ? names[index] : id === 'mel' ? index+1 : index));
      columns.push({ values: result.series[id], count, index });
    }
  }
  const parts: string[] = [];
  let text = header.join(',') + '\n';
  for (let f = 0; f < result.frames; f++) {
    text += (f * result.hop / result.rate).toFixed(6);
    for (const {values, count, index} of columns) {
      const value = values[f * count + index];
      text += ',' + Number(value.toPrecision(7));
    }
    text += '\n';
    if (f % 1024 === 1023) { parts.push(text); text = ''; }
  }
  return new Blob([...parts, text], { type: 'text/csv;charset=utf-8' });
}

export function download(result: Result, name: string, format: 'csv' | 'json') {
  const { series, ...metadata } = result;
  const melCentersHz = series.mel && Array.from({ length: 24 }, (_, i) =>
    Number((700 * Math.expm1((i+1)/25 * Math.log1p(result.rate/1400))).toFixed(2)));
  const body = format === 'csv' ? csv(result)
    : new Blob([JSON.stringify({ ...metadata, melCentersHz }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(body);
  const link = document.createElement('a');
  link.href = url;
  link.download = (name || 'audio').replace(/\.[^.]+$/, '') + '-analysis.' + format;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
