import type { Readings } from '../../lib/metering/analyzer';
import type { Settings } from '../../lib/metering/settings';
import { belowGate, centsText, voicing, type Note, type Voicing } from '../../lib/metering/notation';
import { blue, grid, ink, label, line, soft, type Area, type Brush } from './instruments';

type Options = Settings['pitch'];

// Original vector clefs, in staff spaces. Anchor G to the second treble line
// from the bottom and F to the second bass line from the top. No music font
// or platform-dependent supplementary Unicode glyphs are required.
const treble = new Path2D(
  'M .42 -5.02 C 1.33 -3.5 .34 -2.49 -.65 -1.47 C -2.36 .29 -.56 1.64 .67 .84 ' +
  'C 1.67 .2 .79 -1.38 -.24 -.72 Q -1.01 -.18 -.34 .38 C -1.53 -.08 -.51 -1.99 .77 -1.17 ' +
  'C 2.15 -.29 1.03 1.39 -.18 1.22 C -1.76 1.04 -2.15 -.42 -.9 -1.91 ' +
  'C -.12 -2.82 .83 -3.58 .51 -4.4 Q -.43 -4.07 -.14 -2.55 L .68 1.96 ' +
  'C .92 3.59 -1.09 3.45 -.88 2.37 C -.7 1.67 .26 2.11 -.13 2.65 Q -.25 2.83 -.59 2.75 ' +
  'C -.26 3.3 .68 2.95 .5 2.04 L -.31 -2.56 Q -.64 -4.14 .42 -5.02 Z');
const bass = new Path2D(
  'M -.86 .14 C -.88 -1.3 1.33 -1.77 1.28 -.11 Q 1.23 1.52 -1.23 2.68 ' +
  'Q .61 1.51 .62 -.13 C .61 -1.36 -.56 -1.07 -.63 -.18 ' +
  'C .08 -.62 .36 .48 -.41 .54 Q -.83 .52 -.86 .14 Z');
for (const y of [-0.5, 0.5]) {
  bass.moveTo(1.96, y);
  bass.arc(1.79, y, 0.17, 0, Math.PI * 2);
}
const flat = new Path2D('M -.33 -1.57 L -.21 -1.57 L -.21 -.29 C .45 -.96 .86 .01 -.33 .63 Z M -.21 .4 C .51 -.12 -.12 -.71 -.21 .04 Z');
const sharp = new Path2D(
  'M -.26 -1 L -.16 -1 L -.16 1.11 L -.26 1.11 Z M .16 -1.11 L .26 -1.11 L .26 1 L .16 1 Z ' +
  'M -.48 -.32 L .48 -.61 L .48 -.34 L -.48 -.05 Z M -.48 .4 L .48 .11 L .48 .38 L -.48 .67 Z');

function symbol(c: Brush, path: Path2D, x: number, y: number, size: number, color: string) {
  c.save();
  c.translate(x, y);
  c.scale(size, size);
  c.fillStyle = color;
  c.fill(path, path === flat ? 'evenodd' : 'nonzero');
  c.restore();
}

function notationColumn(group: Voicing) {
  // Give accidentals their own columns whenever they'd overlap vertically.
  const occupied: number[] = [];
  const notes = group.notes.map(note => {
    let column = -1;
    if (note.accidental) {
      column = occupied.findIndex(previous => note.step - previous >= 6);
      if (column === -1) column = occupied.length;
      occupied[column] = note.step;
    }
    return { ...note, column };
  });
  const title = group.chord?.symbol ?? (notes.length === 1 ? notes[0].name : '');
  return { ...group, notes, space: 3.2 + occupied.length, title };
}

type Column = ReturnType<typeof notationColumn> & { color?: string };
const previousInk = '#828b9f';

function notation(c: Brush, groups: Column[], options: Options, x: number, width: number, height: number) {
  const current = groups[groups.length - 1];
  const columns = [current];
  let required = 4 + current.space;
  for (let i = groups.length - 2; i >= 0; i--) {
    const next = groups[i];
    if (!next.color && (required + next.space) * Math.min(12, height / 11) > width) break;
    required += next.space;
    columns.unshift(next);
  }
  const all = columns.flatMap(group => group.notes);
  // An empty staff starts on treble until there is a range to fit.
  const steps = all.length ? all.map(n => n.step) : [34];
  const low = Math.min(...steps), high = Math.max(...steps);
  const clef = options.clef === 'auto' ?
    low < 26 && high >= 30 ? 'grand' : high < 28 || (low < 24 && high <= 29) ? 'bass' : 'treble'
    : options.clef;
  const grand = clef === 'grand';
  const center = clef === 'bass' ? 22 : grand ? 28 : 34;
  const offset = (step: number) => (center - step) / 2 + (grand ? (step < 28 ? 1 : -1) : 0);
  const top = Math.min(grand ? -8.1 : clef === 'treble' ? -4.1 : -2.5, offset(high) - 2);
  const bottom = Math.max(grand ? 6.7 : clef === 'treble' ? 4.4 : 2.6, offset(low) + 1.3);
  const captions = !current.color && columns.length > 1 && height > 140;
  const labelSize = Math.min(19, Math.max(11, width / 18));
  const headroom = captions ? labelSize * 1.7 : 0;
  const maxSize = options.trail ? Math.max(12, width / 13) : 32;
  const u = Math.min(width / required, (height - headroom - 8) / (bottom - top), maxSize, 32);
  const y = (height + headroom - (top + bottom) * u) / 2;
  const py = (step: number) => y + offset(step) * u;
  const stroke = Math.max(0.65, u * 0.065);
  const staff = (mid: number) => {
    for (let i = -4; i <= 4; i += 2) {
      line(c, x, py(mid + i), x + width, py(mid + i), '#999792', stroke);
    }
    symbol(c, mid === 34 ? treble : bass, x + 1.74 * u, py(mid === 34 ? 32 : 24), u, ink);
  };
  if (clef !== 'bass') staff(34);
  if (clef !== 'treble') staff(22);
  if (grand) line(c, x, py(38), x, py(18), ink, stroke);
  // The last slot is reserved for the current sound, including rests.
  const spare = (width - required * u) / (columns.length + 1);
  let pen = x + 4 * u + spare;
  for (const group of columns) {
    const color = group.color ?? (group === current ? blue : previousInk);
    const cx = pen + (group.space - 1.6) * u;
    if (captions && group.title) {
      const textX = pen + u * group.space / 2;
      const size = Math.min(labelSize, (group.space * u + spare - 3) / (group.title.length * 0.75));
      if (size >= 9) label(c, group.title, textX, y + top * u - headroom / 2, size, color, 'center', 700);
    }
    pen += group.space * u + spare;
    let lastStep = -100, shift = false;
    for (const note of group.notes) {
      // Seconds share a stem position. Offset alternate heads horizontally.
      shift = !shift && note.step - lastStep < 2;
      lastStep = note.step;
      const nx = cx + (shift ? 1.06 * u : 0), ny = py(note.step);
      const mid = grand ? note.step < 28 ? 22 : 34 : center;
      const direction = Math.sign(note.step - mid);
      for (let i = 6; i <= Math.abs(note.step - mid); i += 2) {
        const yy = py(mid + i * direction);
        line(c, nx - u, yy, nx + u, yy, color, stroke * 1.35);
      }
      if (note.column >= 0) {
        symbol(c, note.accidental === '♯' ? sharp : flat, cx - (1.25 + note.column) * u, ny, u, color);
      }
      c.beginPath();
      c.ellipse(nx, ny, u * 0.67, u * 0.46, -0.35, 0, 2 * Math.PI);
      c.fillStyle = color;
      c.fill();
    }
  }
}

function tuner(c: Brush, note: Note, x: number, w: number, h: number) {
  const y = h * 0.73;
  const size = Math.min(w * 0.13, h * 0.1, 17);
  label(c, note.name, x, h * 0.3, Math.min(w * 0.37, h * 0.34, 68), blue, 'center', 800);
  label(c, note.hz.toFixed(1) + ' Hz', x, h * 0.53, size, ink);
  const half = w * 0.39;
  line(c, x - half, y, x + half, y, grid);
  for (let i = -5; i <= 5; i++) {
    const xx = x + half * i / 5;
    const dy = Math.min(8, 0.05 * h) * (i === 0 ? 1.35 : i % 5 ? 0.48 : 0.8);
    line(c, xx, y - dy, xx, y + dy, i === 0 ? ink : '#a29d98', 1);
  }
  c.beginPath();
  c.arc(x + half * note.cents / 50, y, Math.min(5, 0.035 * h), 0, 2 * Math.PI);
  c.fillStyle = blue;
  c.fill();
  label(c, centsText(note.cents), x, h * 0.89, size * 0.94, soft);
}

function chordReadout(c: Brush, { notes, chord }: Voicing, width: number, height: number, stacked: boolean) {
  const title = chord?.symbol ?? notes.length + ' notes';
  const nameWidth = stacked ? width * 0.45 : width;
  const x = nameWidth / 2;
  const size = Math.min(58, nameWidth * 1.34 / Math.max(title.length, 4), height * (stacked ? 0.36 : 0.235));
  const caption = chord && (height >= Math.max(128, notes.length * 25) || stacked);
  const start = stacked ? 0 : height * (caption ? 0.4 : 0.31);
  const row = Math.min((height - start - 6) / notes.length, height * (stacked ? 0.24 : 0.17), 39);
  const y = stacked ? (height - row * notes.length) / 2 : start;
  const left = stacked ? nameWidth + 10 : width * 0.07, right = width - (stacked ? 13 : width * 0.07);
  const small = Math.min((right - left) / 7.6, row * 0.8, 19);
  label(c, title, x, height * (stacked ? 0.41 : 0.16), size, blue, 'center', 800);
  if (caption) label(c, chord.quality, x, height * (stacked ? 0.67 : 0.325), Math.min(nameWidth / 8.4, height * 0.092, 17), soft, 'center', 600);
  notes.forEach((note, i) => {
    const yy = y + row * (i + 0.5);
    label(c, note.name, left, yy, small * 1.08, ink, 'left', 700);
    label(c, note.hz.toFixed(1) + ' Hz', right, yy, small, soft, 'right');
  });
}

export function pitchPlot({ ctx: c, w, h, settings }: Area, bg: Brush) {
  const options = settings.pitch;
  const stacked = h > 250 && h > w * 0.8;
  const readout = stacked ? w : Math.min(300, Math.max(w * 0.37, Math.min(106, w * 0.45)));
  const head = stacked ? Math.min(260, h * 0.425) : h;
  const left = stacked ? 14 : readout + 16;
  const x = readout / 2;
  if (stacked) line(bg, 14, head, w - 14, head, grid);
  else line(bg, readout + 8, 9, readout + 8, h - 12, grid);
  return (frame: Readings | null) => {
    if (frame?.comparison) {
      const layers = frame.comparison;
      const span = w / layers.length;
      const columns = layers.map(({ reading, color, label: tag }, i) => {
        const group = voicing(reading?.pitch?.frequencies ?? [], options);
        const column = notationColumn(group);
        const text = tag + ' · ' + (column.title || (group.notes.length ? group.notes.map(n => n.name).join(' ') : '—'));
        label(c, text, span * (i + .5), h * .115, Math.min(18, h * .15, span / (text.length * .8)), color, 'center', 800);
        return { ...column, color };
      });
      c.save();
      c.translate(0, h * .22);
      notation(c, columns, options, 12, w - 24, h * .76);
      c.restore();
      return;
    }
    const data = frame?.pitch;
    const current = voicing(data?.frequencies ?? [], options);
    const history = options.trail && data ? data.previous.slice(-options.trail).map(f => voicing(f, options)) : [];
    const height = Math.min(head, readout * 1.85, 360);
    c.save();
    c.translate(stacked ? 0 : 4, (head - height) / 2);
    if (!current.notes.length) {
      const gated = data && belowGate(data, options);
      label(c, '—', x, height * 0.38, Math.min(44, readout * 0.4, height * 0.36), blue, 'center', 700);
      label(c, gated ? 'Below gate' : data ? 'No pitch' : 'Waiting', x, height * 0.6, Math.min(15, readout / 8), ink, 'center', 600);
      label(c, gated ? options.gateDb + ' dBFS' : 'A4 = ' + options.tuning + ' Hz', x, height * 0.8, Math.min(13, readout / 7.5), soft);
    } else if (current.notes.length === 1) tuner(c, current.notes[0], x, Math.min(readout, 300), height);
    else chordReadout(c, current, readout, height, stacked);
    c.restore();
    c.save();
    if (stacked) c.translate(0, head);
    notation(c, [...history, current].map(notationColumn), options, left, w - left - 15, stacked ? h - head : h);
    c.restore();
  };
}
