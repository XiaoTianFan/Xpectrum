// Standard MIDI Files 0 and 1. One selected instrument plays the merged
// notes. Apply the file's tempo map before placing it on the project clock.
import { beatAt, timeAt, afterBeats, type Pulse } from './tempo';
import { noteLimit, expressionLimit, withExpression, wheelBend, type Expression, type MidiNote } from './instrument';

export const midiFileLimit = 8 * 1024 * 1024;
const maxTime = 86400;
const bad = () => new Error('Invalid or incomplete MIDI file.');
const tooMany = () => new Error('Use a shorter MIDI file with at most 50,000 notes.');
type Change = { tick: number; status: number; key: number; value: number };

export function readMidi(bytes: Uint8Array, origin = 0, clock?: Pulse): MidiNote[] {
  if (!Number.isFinite(origin) || origin < 0 || origin >= maxTime)
    throw new Error('Select an insertion point within the timeline.');
  if (bytes.byteLength > midiFileLimit) throw new Error('Choose a MIDI file up to 8 MB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 14 || view.getUint32(0) !== 0x4d546864)
    throw new Error('Choose a Standard MIDI File (.mid or .midi).');
  const header = view.getUint32(4),
    format = view.getUint16(8),
    tracks = view.getUint16(10),
    division = view.getUint16(12);
  if (format > 1) throw new Error('Choose a type 0 or type 1 MIDI file.');
  if (header < 6 || tracks < 1 || tracks > 2048 || !division) throw bad();
  const smpte = !!(division & 0x8000);
  const fps = 256 - (division >> 8),
    sub = division & 255;
  if (smpte && (![24, 25, 29, 30].includes(fps) || !sub)) throw bad();
  const fixed = smpte ? 1 / ((fps === 29 ? 30000 / 1001 : fps) * sub) : 0;
  const changes: Change[] = [];
  let pos = header + 8,
    end = 0,
    totalTicks = 0,
    count = 0;
  function take() {
    if (pos >= end) throw bad();
    return bytes[pos++];
  }
  function length() {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const v = take();
      n = n * 128 + (v & 127);
      if (v < 128) return n;
    }
    throw bad();
  }
  for (let tr = 0; tr < tracks; ) {
    if (pos + 8 > view.byteLength) throw bad();
    const id = view.getUint32(pos),
      size = view.getUint32(pos + 4);
    pos += 8;
    end = pos + size;
    if (end > view.byteLength) throw bad();
    if (id !== 0x4d54726b) {
      pos = end;
      continue;
    }
    tr++;
    let tick = 0,
      running = 0;
    while (pos < end) {
      if (changes.length > 350000) throw tooMany();
      tick += length();
      let status = take();
      if (status < 0x80) {
        if (!running) throw bad();
        pos--;
        status = running;
      } else running = status < 0xf0 ? status : 0;
      if (status === 0xff || status === 0xf0 || status === 0xf7) {
        const meta = status === 0xff ? take() : -1,
          n = length();
        if (pos + n > end) throw bad();
        if (meta === 0x51 && n === 3) {
          const micros = bytes[pos] * 65536 + bytes[pos + 1] * 256 + bytes[pos + 2];
          if (!micros) throw bad();
          changes.push({ tick, status: 0xff, key: 0, value: micros });
        }
        pos += n;
        if (meta === 0x2f) {
          pos = end;
          break;
        }
        continue;
      }
      if (status >= 0xf0) throw bad();
      const kind = status & 0xf0,
        k = take(),
        v = kind === 0xc0 || kind === 0xd0 ? 0 : take();
      if (k >= 128 || v >= 128) throw bad();
      if (kind === 0x90 && v && ++count > noteLimit) throw tooMany();
      if (kind === 0x80 || kind === 0x90 || kind === 0xe0 || (kind === 0xb0 && [1, 64, 120, 121, 123].includes(k)))
        changes.push({ tick, status, key: k, value: v });
    }
    totalTicks = Math.max(totalTicks, tick);
  }
  const notes: MidiNote[] = [];
  const active = new Map<number, { notes: MidiNote[]; first: number }>();
  const pedals = new Set<number>();
  const delayed = new Map<number, MidiNote[]>();
  const controllers = Array.from({ length: 16 }, () => ({ bend: 0, modulation: 0, notes: new Set<MidiNote>() }));
  let controls = 0;
  let stamp = 0,
    seconds = origin,
    step = fixed || 0.5 / division;
  function point(note: MidiNote, bend: number, modulation: number) {
    if (++controls > expressionLimit) throw new Error('Too much MIDI expression. Import a shorter passage.');
    (note.expression ??= []).push({ at: seconds, bend, modulation });
  }
  function control(ch: number, bend: number, modulation: number) {
    const state = controllers[ch];
    if (state.bend === bend && state.modulation === modulation) return;
    state.bend = bend;
    state.modulation = modulation;
    for (const note of state.notes) point(note, bend, modulation);
  }
  const close = (ch: number, note: MidiNote) => {
    controllers[ch].notes.delete(note);
    note.duration = Math.max(0.001, seconds - note.start);
    if (note.start < 0 || note.start + note.duration > maxTime)
      throw new Error('These notes extend beyond the 24-hour timeline.');
    if (note.expression) {
      const points = note.expression;
      delete note.expression;
      const normalized = withExpression(note, points);
      if (normalized.expression) note.expression = normalized.expression;
    }
  };
  const keyUp = (ch: number, n: MidiNote) => {
    if (!pedals.has(ch)) return close(ch, n);
    const group = delayed.get(ch) ?? [];
    group.push(n);
    delayed.set(ch, group);
  };
  function lift(ch: number) {
    pedals.delete(ch);
    delayed.get(ch)?.forEach((n) => close(ch, n));
    delayed.delete(ch);
  }
  for (const c of changes.sort((a, b) => a.tick - b.tick)) {
    seconds = clock && !fixed ? afterBeats(clock, origin, c.tick / division) : seconds + (c.tick - stamp) * step;
    stamp = c.tick;
    if (c.status === 0xff) {
      if (!fixed) step = (1e-6 * c.value) / division;
      continue;
    }
    const channel = c.status & 15,
      kind = c.status & 0xf0,
      key = channel * 128 + c.key;
    const state = controllers[channel];
    if (kind === 0xe0) {
      control(channel, wheelBend(c.key + 128 * c.value), state.modulation);
    } else if (kind === 0xb0 && c.key === 1) control(channel, state.bend, c.value);
    else if (kind === 0xb0) {
      if (c.key === 121) control(channel, 0, 0);
      if (c.key === 64 && c.value >= 64) pedals.add(channel);
      else if (c.key !== 123) lift(channel);
      if (c.key === 120 || c.key === 123) {
        for (const [k, g] of active)
          if (k >> 7 === channel) {
            while (g.first < g.notes.length) keyUp(channel, g.notes[g.first++]);
            active.delete(k);
          }
      }
    } else if (kind === 0x90 && c.value > 0) {
      const note = { id: crypto.randomUUID(), pitch: c.key, velocity: c.value, start: seconds, duration: 0 };
      state.notes.add(note);
      if (state.bend || state.modulation) point(note, state.bend, state.modulation);
      notes.push(note);
      const group = active.get(key) ?? { notes: [], first: 0 };
      group.notes.push(note);
      active.set(key, group);
    } else {
      const group = active.get(key);
      if (!group) continue;
      keyUp(channel, group.notes[group.first++]);
      if (group.first === group.notes.length) active.delete(key);
    }
  }
  seconds = clock && !fixed ? afterBeats(clock, origin, totalTicks / division) : seconds + (totalTicks - stamp) * step;
  for (const [key, g] of active) while (g.first < g.notes.length) close(key >> 7, g.notes[g.first++]);
  for (const ch of pedals) lift(ch);
  if (!notes.length) throw new Error('No MIDI notes in this file.');
  return notes;
}

function variable(bytes: number[], value: number) {
  if (value >= 0x10000000 || value < 0) throw new Error('The gap between notes exceeds the MIDI time limit.');
  for (let shift = 21; shift > 0; shift -= 7) if (value >= 2 ** shift) bytes.push(0x80 | ((value >> shift) & 127));
  bytes.push(value & 127);
}

export function writeMidi(notes: MidiNote[], bpm: Pulse, beats: number, percussion = false) {
  if (!notes.length) throw new Error('Add MIDI notes before exporting.');
  if (notes.length > noteLimit) throw tooMany();
  const tempo = Math.round(60000000 / (typeof bpm === 'number' ? bpm : bpm[0].bpm));
  if (!Number.isFinite(tempo) || tempo < 1 || tempo > 0xffffff || !Number.isInteger(beats) || beats < 1 || beats > 255)
    throw new Error('Choose a valid MIDI tempo and meter.');
  if (
    notes.some(
      (n) =>
        !Number.isFinite(n.start + n.duration) ||
        n.start < 0 ||
        n.start + n.duration > maxTime + 1e-8 ||
        n.duration <= 0 ||
        !Number.isInteger(n.pitch) ||
        n.pitch < 0 ||
        n.pitch > 127 ||
        !Number.isInteger(n.velocity) ||
        n.velocity < 1 ||
        n.velocity > 127,
    )
  )
    throw bad();
  // Constant clocks follow the exact MIDI integer tempo. Mapped tracks
  // keep musical ticks, then approximate ramps with tempo meta-events.
  let division = 960;
  const tick = (s: number) =>
    Math.round(typeof bpm === 'number' ? (s * division * 1000000) / tempo : beatAt(bpm, s) * division);
  type Event = { at: number; order: number; note: MidiNote; control?: Expression };
  let events: Event[] = [];
  for (;;) {
    events = [];
    for (const note of notes) {
      const at = tick(note.start);
      const end = Math.max(at + 1, tick(note.start + note.duration));
      const start: Event = { at, order: 1, note };
      for (const point of note.expression ?? []) {
        const time = tick(note.start + point.at * note.duration);
        if (time <= at) start.control = point;
        else if (time < end) events.push({ at: time, order: 2, note, control: point });
      }
      events.push(start, { at: end, order: 0, note });
    }
    events.sort((a, b) => a.at - b.at || a.order - b.order || a.note.pitch - b.note.pitch);
    if (!events.some((e, i) => e.at - (events[i - 1]?.at ?? 0) >= 0x10000000)) break;
    if (division < 2) throw new Error('The gap between notes exceeds the MIDI time limit.');
    division = Math.floor(division / 2);
  }
  const body = [0, 255, 81, 3, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255, 0, 255, 88, 4, beats, 2, 24, 8];
  // MIDI 1 controllers affect a whole channel. Keep wheel gestures and
  // overlapping unisons independent by assigning spare channels.
  const occupied = Array.from({ length: 16 }, () => new Set<number>());
  const expressive = new Set<number>();
  const controllers = Array.from({ length: 16 }, () => ({ wheel: 8192, modulation: 0 }));
  const assign = new Map<MidiNote, number>();
  const order = percussion ? [9] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
  let last = 0;
  function emit(at: number, status: number, a: number, b: number) {
    variable(body, at - last);
    body.push(status, a, b);
    last = at;
  }
  // SMF tempo commands are steps. Split until midpoint drift from the
  // analytic map is under 0.25 ms. Accumulate rounding residuals so a
  // long sequence of ramps cannot walk away from the audio clock.
  const changes: { at: number; value: number }[] = [];
  if (typeof bpm !== 'number') {
    const end = events.at(-1).at;
    const seconds = (ticks: number) => timeAt(bpm, ticks / division);
    let elapsed = 0;
    function segment(a: number, b: number, ta: number, tb: number) {
      if (b <= a) return;
      if (b > a + 1) {
        const m = Math.floor((a + b) / 2),
          tm = seconds(m);
        if (Math.abs(tm - ta - ((tb - ta) * (m - a)) / (b - a)) > 0.00025) {
          segment(a, m, ta, tm);
          segment(m, b, tm, tb);
          return;
        }
      }
      const value = Math.max(1, Math.min(0xffffff, Math.round(((tb - elapsed) * 1e6 * division) / (b - a))));
      elapsed += ((b - a) * value) / (1e6 * division);
      if ((changes.at(-1)?.value ?? tempo) !== value) changes.push({ at: a, value });
    }
    let start = 0;
    for (const point of bpm.slice(1)) {
      const stop = Math.min(end, tick(point.time));
      segment(start, stop, seconds(start), seconds(stop));
      start = stop;
      if (stop === end) break;
    }
    segment(start, end, seconds(start), seconds(end));
  }
  let nextTempo = 0;
  for (const { at, order: action, note, control } of events) {
    while (changes[nextTempo]?.at <= at) {
      const event = changes[nextTempo++],
        value = event.value;
      variable(body, event.at - last);
      body.push(255, 81, 3, value >> 16, (value >> 8) & 255, value & 255);
      last = event.at;
    }
    const { pitch } = note;
    let channel = assign.get(note);
    if (action === 0) {
      occupied[channel].delete(pitch);
      expressive.delete(channel);
      assign.delete(note);
      emit(at, 0x80 | channel, pitch, 0);
      continue;
    }
    if (action === 1) {
      const unique = !!note.expression?.length;
      channel = order.find((c) => !expressive.has(c) && (unique ? !occupied[c].size : !occupied[c].has(pitch)));
      if (channel === undefined) {
        if (percussion && !unique && !expressive.has(9)) channel = 9;
        else
          throw new Error(
            'Overlapping MIDI gestures require more independent channels. Export a smaller group of notes.',
          );
      }
      occupied[channel].add(pitch);
      if (unique) expressive.add(channel);
      assign.set(note, channel);
    }
    const bend = control?.bend ?? 0,
      modulation = control?.modulation ?? 0;
    const wheel = 8192 + Math.round((bend * (bend > 0 ? 8191 : 8192)) / 2);
    const current = controllers[channel];
    if (wheel !== current.wheel) emit(at, 0xe0 | channel, wheel & 127, wheel >> 7);
    if (modulation !== current.modulation) emit(at, 0xb0 | channel, 1, modulation);
    current.wheel = wheel;
    current.modulation = modulation;
    if (action === 1) emit(at, 0x90 | channel, pitch, note.velocity);
  }
  body.push(0, 255, 47, 0);
  const out = new Uint8Array(22 + body.length);
  const data = new DataView(out.buffer);
  data.setUint32(0, 0x4d546864);
  data.setUint32(4, 6);
  data.setUint16(10, 1);
  data.setUint16(12, division);
  data.setUint32(14, 0x4d54726b);
  data.setUint32(18, body.length);
  out.set(body, 22);
  return out;
}
