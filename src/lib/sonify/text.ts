import { clamp, limits, pitchAt, type Settings } from './model';

type Unit = { label: string; weight: number; rest: boolean };
export type Pulse = { start: number; end: number; hz: number; level: number; pan: number };

function tokenID(s: string) {
  // A small, stable integer per token. The same token gets the same pitch,
  // including when the surrounding phrase changes.
  let n = 0;
  for (const c of s.normalize('NFC').toLowerCase()) {
    n = Math.imul(n ^ c.codePointAt(0), 0x45d9f3b);
    n ^= n >>> 16;
  }
  return (n >>> 0) / 4294967296;
}

export function units(text: string, mode: Settings['unit']): Unit[] {
  const result: Unit[] = [];
  const source = text.normalize('NFC');
  const segmenter =
    typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('und', { granularity: mode }) : null;
  const parts = segmenter ? segmenter.segment(source) : null;
  const add = (label: string) => {
    const last = result.at(-1);
    const rest = /^[\p{P}\p{Z}\s]+$/u.test(label);
    const weight = rest
      ? /[.。！？?!\n]/.test(label)
        ? 1.25
        : /^\s+$/u.test(label)
          ? 0.18
          : 0.55
      : mode === 'grapheme'
        ? 1
        : 0.8 + 0.42 * Math.sqrt(Math.min(24, [...label].length));
    if (rest && last?.rest) last.weight = Math.max(last.weight, weight);
    else result.push({ label, weight, rest });
  };
  if (parts) for (const p of parts) add(p.segment);
  else for (const word of mode === 'word' ? (source.match(/[\p{L}\p{M}\p{N}]+|./gsu) ?? []) : source) add(word);
  return result;
}

export function checkText(value: string) {
  if (!value.trim()) throw Error('Enter text or choose a text file.');
  if (value.length > limits.maxText) throw Error('Use an excerpt of up to 32,768 characters.');
  if (/[\u0000-\u0008\u000E-\u001F]/.test(value)) throw Error('Choose a plain text file.');
  // Keep original whitespace and Unicode representation for Code bands.
  // The token view does its own normalization after choosing a mapping.
  return value;
}

export function pulses(text: string, s: Settings, seconds: number) {
  const list: Pulse[] = [];
  const unit = (start: number, end: number, y: number, level: number, pan: number) => {
    const hz = pitchAt(y, s);
    list.push({ start, end, hz, level, pan });
  };
  const validateSpeed = (n: number) => {
    if (seconds / n < 0.008)
      throw Error('Too much text for this duration. Try a shorter excerpt or a longer sound.');
  };
  let note: string;
  if (s.mapping === 'bits') {
    const bytes = new TextEncoder().encode(text);
    validateSpeed(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      const value = bytes[i],
        start = i / bytes.length,
        end = (i + 0.94) / bytes.length;
      for (let bit = 0; bit < 8; bit++)
        if (value & (1 << bit)) unit(start, end, (bit + 0.5) / 8, 1, (bit - 3.5) / 4);
    }
    note = bytes.length + ' UTF-8 byte' + (bytes.length === 1 ? '' : 's');
  } else {
    const parts = units(text.trim(), s.unit);
    const total = parts.reduce((sum, p) => sum + p.weight, 0);
    const n = parts.reduce((count, p) => count + Number(!p.rest), 0);
    if (!n) throw Error('Use words, numbers or symbols, or try Code bands.');
    validateSpeed(n);
    let offset = 0;
    for (const { label, weight, rest } of parts) {
      const start = offset / total;
      offset += weight;
      if (rest) continue;
      const end = (offset - 0.05 * weight) / total;
      const id = tokenID(label);
      const y = 0.08 + 0.78 * id;
      const pan = 2 * tokenID(label + '\u200b') - 1;
      const length = [...label].length;
      const amplitude = 0.55 + 0.45 * clamp((length - 1) / 6);
      unit(start, end, y, amplitude, pan);
      // Readable pitches with a brighter attack on longer tokens.
      const fundamental = pitchAt(y, s);
      for (let h = 2; h <= Math.min(5, length + 1) && fundamental * h < s.high; h++) {
        list.push({
          start,
          end: start + (end - start) * (0.5 + 1 / h),
          hz: fundamental * h,
          level: (amplitude * 0.52) / h,
          pan,
        });
      }
    }
    note = n + ' ' + (s.unit === 'word' ? 'token' : 'grapheme') + (n === 1 ? '' : 's');
  }
  return { list, note };
}
