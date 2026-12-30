import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { coefficients, eqMaxHz, hasGain, magnitude } from '../../lib/processors/eq';
import { clamp, dB, faderLabel, type Insert } from '../../lib/console/model';
import {
  bandFor,
  bandKeys,
  eqFor,
  insertOn,
  type BandKey,
  type InsertId,
  type ResolvedInsert,
} from '../../lib/console/rack';
import { noteName } from '../../lib/console/instrument';
import { modeHz, modeAmplitude, modeCount } from '../../lib/console/resonator';
import { fftSize, observeRack, type RackReading } from '../../lib/console/rackMeter';
import { rackFrame, StereoSpectrum, transfer } from '../../lib/console/rackDisplay';
import { mixRate, useTransport } from '../../lib/console/transport';
import { graphLanes } from './insertControls';
import { wasHeld } from './laneGesture';
import { drag, useSize } from './Controls';

type Pen = CanvasRenderingContext2D;
const blue = '#0030a7',
  ink = '#5f5a56',
  line = '#dedbd5',
  light = '#eeebe7',
  amber = '#b55a22',
  teal = '#007965',
  paper = '#fffefa';
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ratio = (x: number, a: number, b: number) => clamp((x - a) / (b - a), 0, 1);
function stroke(g: Pen, x: number, y: number, u: number, v: number, color = line, width = 1) {
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(u, v);
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke();
}
function label(g: Pen, text: string, x: number, y: number, align: CanvasTextAlign = 'center', color = ink) {
  g.fillStyle = color;
  g.textAlign = align;
  g.fillText(text, x, y);
}
function dot(g: Pen, x: number, y: number, r: number, color: string, fill = paper, border = 1.5) {
  g.fillStyle = fill;
  g.strokeStyle = color;
  g.lineWidth = border;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
  g.stroke();
}
function plot(width: number, height: number, right = width - 32) {
  const left = 32,
    top = 14,
    bottom = height - 25;
  return { left, top, bottom, right, width: right - left, height: bottom - top };
}
type Plot = ReturnType<typeof plot>;
function freqScale(rate: number, p: Plot) {
  const high = Math.min(eqMaxHz(rate), 20000);
  const octaves = Math.log(high / 20);
  const x = (hz: number) => lerp(p.left, p.right, clamp(Math.log(hz / 20) / octaves, 0, 1));
  const hz = (x: number) => Math.round(20 * Math.exp(octaves * ratio(x, p.left, p.right)));
  const y = (db: number) => lerp(p.bottom, p.top, ratio(db, -18, 18));
  return { x, hz, y };
}

function drawFrequencies(
  g: Pen,
  p: Plot,
  rate: number,
  f: ResolvedInsert,
  selected: BandKey | undefined,
  spectrum?: StereoSpectrum,
) {
  const { x, hz, y } = freqScale(rate, p);
  const { top, bottom, left, right } = p;
  for (let i = -18; i <= 18; i += 6) {
    const v = y(i);
    stroke(g, left, v, right, v, i ? line : '#b6b0a9');
    if (selected) label(g, (i > 0 ? '+' : '') + i, left - 6, v, 'right', blue);
    label(g, String((i - 18) * 2), right + 6, v, 'left', teal);
  }
  for (const n of [
    20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 2000, 3000, 4000, 5000, 6000,
    7000, 8000, 9000, 10000, 20000,
  ]) {
    if (n > eqMaxHz(rate)) break;
    const mark = (
      p.width < 400 ? [20, 100, 500, 2000, 10000, 20000] : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
    ).includes(n);
    const u = x(n);
    stroke(g, u, top, u, bottom, mark ? line : light);
    if (mark) label(g, n < 1000 ? String(n) : n / 1000 + 'k', u, bottom + 13);
  }
  if (spectrum) {
    const trace = (bins: Float32Array, color: string) => {
      const y = (value: number) => lerp(bottom, top, ratio(value, -72, 0));
      g.beginPath();
      g.moveTo(left, bottom);
      let previous = -1,
        peak = -Infinity;
      for (let i = 1; i < bins.length; i++) {
        const frequency = (i * rate) / fftSize;
        if (frequency > 20000) break;
        const u = Math.round(x(frequency));
        if (previous !== u) {
          if (previous >= 0) g.lineTo(previous, y(peak));
          peak = -Infinity;
          previous = u;
        }
        peak = Math.max(peak, bins[i]);
      }
      if (previous >= 0) g.lineTo(previous, y(peak));
      g.lineTo(right, bottom);
      g.strokeStyle = color;
      g.lineWidth = 1.2;
      g.stroke();
      g.fillStyle = color + '1a';
      g.fill();
    };
    trace(spectrum.input, amber);
    trace(spectrum.output, teal);
  }
  if (selected === undefined) {
    // The lines are the mode centres. The actual in/out FFTs are drawn
    // behind them on the right-hand dB scale, just like the equalizer.
    const root = x(f.tuneHz);
    const pitch = Math.round(69 + 12 * Math.log2(f.tuneHz / 440));
    const labelY = top + 4;
    label(g, noteName(pitch) + '  ' + f.tuneHz.toFixed(1) + ' Hz', root, labelY, 'center', blue);
    for (let m = modeCount - 1; m >= 0; m--) {
      const freq = modeHz(f, m);
      const strength = modeAmplitude(f, m, freq, rate);
      if (!strength) continue;
      const u = x(freq);
      const v = bottom - (p.height - 24) * strength;
      const delta = Math.abs(x(modeHz(f, m, 1)) - u);
      stroke(g, u - delta, v, u - delta, bottom, blue, 1.6);
      if (delta) stroke(g, u + delta, v, u + delta, bottom, blue, 1.6);
      dot(g, u, v, m ? 3 : 6, blue, m ? paper : blue);
    }
    return;
  }
  const filters = coefficients(eqFor(f), rate);
  g.beginPath();
  for (let u = left; u <= right; u++) g.lineTo(u, y(dB(magnitude(filters, hz(u), rate))));
  g.lineWidth = 2;
  g.strokeStyle = blue;
  g.stroke();
  const draw = (k: BandKey) => {
    const band = bandFor(f, k);
    const active = k === selected;
    const u = x(band.hz),
      v = y(hasGain(band.type) ? band.gain : 0);
    if (active) {
      stroke(g, u, top, u, bottom, blue + '55');
      dot(g, u, v, 8, paper, blue, 2);
      dot(g, u, v, 2, paper, paper, 1);
    } else dot(g, u, v, 4.5, band.enabled ? blue : '#918b83', paper);
  };
  for (const k of bandKeys) if (k !== selected) draw(k);
  draw(selected);
}

function drawCompressor(g: Pen, p: Plot, f: ResolvedInsert, data?: RackReading) {
  const { left, right, top, bottom } = p;
  const x = (v: number) => lerp(left, right, ratio(v, -60, 6));
  const y = (v: number) => lerp(bottom, top, ratio(v, -60, 6));
  for (let i = -60; i <= 0; i += 12) {
    stroke(g, left, y(i), right, y(i));
    stroke(g, x(i), top, x(i), bottom);
    label(g, '' + i, x(i), bottom + 13);
    label(g, '' + i, left - 6, y(i), 'right');
  }
  stroke(g, left, bottom, right, top, '#b7b1aa');
  if (f.knee) {
    g.fillStyle = blue + '0a';
    g.fillRect(x(f.threshold - f.knee / 2), top, x(f.threshold + f.knee / 2) - x(f.threshold - f.knee / 2), p.height);
  }
  const threshold = x(f.threshold);
  stroke(g, threshold, top, threshold, bottom, blue + '99');
  g.beginPath();
  for (let i = -60; i <= 6; i += 0.25) g.lineTo(x(i), y(transfer(i, f)));
  g.strokeStyle = blue;
  g.lineWidth = 2;
  g.stroke();
  dot(g, threshold, y(transfer(f.threshold, f)), 6, blue, paper, 2);
  if (data?.peakIn) {
    const u = x(dB(data.peakIn)),
      v = y(dB(data.peakOut));
    stroke(g, u, bottom, u, v, amber, 2);
    stroke(g, left, v, u, v, teal, 2);
    dot(g, u, v, 5, paper, teal, 2);
  }
  label(g, 'Out', left + 6, top + 2, 'left', teal);
  label(g, 'In', right - 3, bottom - 8, 'right', amber);
}

type Tick = { x: number; input: number; output: number };
function drawTime(g: Pen, p: Plot, id: InsertId, f: ResolvedInsert, history: Tick[], rate: number) {
  const { left, right, top, bottom } = p;
  const split = Math.floor(lerp(left, right, 0.5));
  const timeEnd = split - 9,
    historyStart = split + 9;
  const y = (v: number) => lerp(bottom, top + 20, ratio(v, -60, 0));
  for (let db = 0; db >= -60; db -= 15) {
    const v = y(db);
    stroke(g, left, v, timeEnd, v);
    stroke(g, historyStart, v, right, v);
    label(g, '' + db, left - 5, v, 'right');
  }
  const echo = id === 'echo';
  label(g, echo ? 'Repeat levels' : 'Room decay', left, top, 'left', blue);
  label(g, 'Live peaks', historyStart, top, 'left');
  label(g, '0', left, bottom + 13);
  const delay = echo ? f.delayMs / 1000 : f.predelay / 1000 + 0.0297;
  const span = echo ? delay * 5.5 : delay + f.decay * 1.1;
  const timeX = (seconds: number) => lerp(left, timeEnd, seconds / span);
  for (let i = 1; i <= 4; i++) stroke(g, timeX((span * i) / 4), y(0), timeX((span * i) / 4), bottom, light);
  if (echo) {
    let amplitude = f.echo * 0.01;
    for (let i = 1; i <= 5; i++) {
      const v = y(dB(amplitude));
      const u = timeX(delay * i);
      if (v < bottom) stroke(g, u, bottom, u, v, blue, i === 1 ? 4 : 2);
      amplitude *= f.feedback * 0.01;
    }
  } else {
    const a = timeX(delay),
      b = timeX(delay + f.decay);
    const level = dB(f.room * 0.01);
    const v = y(level);
    // Nominal low-frequency RT60. The second slope estimates the
    // shorter decay around 6 kHz from the one-pole loss at each bounce.
    const pole = Math.exp((-2 * Math.PI * f.damping) / rate);
    const omega = (2 * Math.PI * 6000) / rate;
    const loss = dB((1 - pole) / Math.sqrt(1 + pole * pole - 2 * pole * Math.cos(omega)));
    const high = 60 / (60 / f.decay - loss / 0.0379);
    g.beginPath();
    g.moveTo(a, bottom);
    g.lineTo(a, v);
    g.lineTo(b, bottom);
    g.fillStyle = blue + '14';
    g.fill();
    stroke(g, a, bottom, a, v, blue, 2);
    stroke(g, a, v, b, bottom, blue, 2);
    g.setLineDash([4, 3]);
    stroke(g, a, v, timeX(delay + high), bottom, blue + 'aa', 1.5);
    g.setLineDash([]);
  }
  label(g, span < 1 ? Math.round(span * 1000) + ' ms' : Number(span.toFixed(2)) + ' s', timeEnd, bottom + 13, 'right');
  label(g, '−3 s', historyStart, bottom + 13, 'left');
  label(g, 'Now', right, bottom + 13, 'right');
  for (let i = 0; i < 4; i++) {
    const x = lerp(historyStart, right, i / 3);
    stroke(g, x, y(0), x, bottom, line);
  }
  if (!history.length) return;
  const end = history.at(-1).x;
  for (const key of ['input', 'output'] as const) {
    g.beginPath();
    for (const point of history) {
      const u = lerp(right, historyStart, Math.min(1, (end - point.x) / 3));
      g.lineTo(u, y(point[key]));
    }
    g.lineWidth = 1.6;
    g.strokeStyle = key === 'input' ? amber : teal;
    g.stroke();
  }
}

type Props = {
  key?: InsertId;
  id: InsertId;
  track: string;
  fx: ResolvedInsert;
  selected: BandKey;
  tuningLocked?: boolean;
  select: (key: BandKey) => void;
  update: (delta: Partial<Insert>, gesture?: string) => void;
};

export function InsertDisplay({ id, track, fx, selected, select, update, tuningLocked }: Props) {
  const [box, size] = useSize<HTMLDivElement>();
  const rate = useTransport((s) => s.rate) || mixRate();
  const active = useTransport((s) => s.phase === 'playing' || s.phase === 'recording' || s.midi);
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLElement>(null),
    output = useRef<HTMLElement>(null),
    gr = useRef<HTMLElement>(null);
  const paint = useRef<(data?: RackReading) => void>(undefined);
  const reading = useRef<RackReading>(undefined);
  const history = useRef<Tick[]>([]);
  const spectrum = useRef<StereoSpectrum>(undefined);
  useLayoutEffect(() => {
    const { width, height } = size;
    if (!width || !height) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const c = canvas.current;
    if (c.width !== Math.round(width * dpr) || c.height !== Math.round(height * dpr)) {
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
    }
    const g = c.getContext('2d');
    if (!g) return;
    const p = plot(width, height, id === 'eq' || id === 'resonator' ? width - 32 : width - 16);
    const draw = (data?: RackReading) => {
      const controls = data?.controls ?? fx;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, width, height);
      g.font = '600 10px ui-monospace, monospace';
      g.textBaseline = 'middle';
      if (id === 'eq' || id === 'resonator')
        drawFrequencies(
          g,
          p,
          data?.rate ?? rate,
          controls,
          id === 'eq' ? selected : undefined,
          data?.frames ? spectrum.current : undefined,
        );
      else if (id === 'compressor') drawCompressor(g, p, controls, data);
      else drawTime(g, p, id, controls, history.current, data?.rate ?? rate);
      if (data) {
        c.dataset.peakIn = String(data.peakIn);
        c.dataset.peakOut = String(data.peakOut);
        c.dataset.active = String(controls.enabled && insertOn(controls, id));
      }
      input.current.textContent = faderLabel(dB(data?.peakIn ?? 0));
      output.current.textContent = faderLabel(dB(data?.peakOut ?? 0));
      if (gr.current) gr.current.textContent = (data?.reduction ?? 0).toFixed(1);
    };
    paint.current = draw;
    draw(reading.current);
  }, [size, id, fx, rate, selected]);

  useEffect(() => {
    if (!active) {
      reading.current = undefined;
      history.current.length = 0;
      paint.current?.();
      return;
    }
    let pending: RackReading | undefined;
    let frame: number | undefined;
    const flush = () => {
      frame = undefined;
      const data = pending;
      pending = undefined;
      if (!data) return;
      if (data.input && data.output) {
        const s = (spectrum.current ??= new StereoSpectrum());
        s.analyse(data.input, data.cursor, s.input);
        s.analyse(data.output, data.cursor, s.output);
      }
      reading.current = data;
      paint.current?.(data);
    };
    const close = observeRack({ track, insert: id }, (data) => {
      // Preserve every time-domain sample even when the display is busy.
      // A background tab holds one FFT window and a bounded three seconds.
      if (id === 'echo' || id === 'reverb') {
        const ticks = history.current;
        const x = (ticks.at(-1)?.x ?? 0) + data.frames / data.rate;
        ticks.push({ x, input: dB(data.peakIn), output: dB(data.peakOut) });
        while (ticks.length && (x - ticks[0].x > 3 || ticks.length > 320)) ticks.shift();
      }
      pending = rackFrame(pending, data);
      frame ??= requestAnimationFrame(flush);
    });
    return () => {
      close();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [track, id, active]);

  function start(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!e.isPrimary || !(id === 'eq' || id === 'compressor' || id === 'resonator')) return;
    const direct = e.pointerType === 'mouse';
    function gesture(write: (event: PointerEvent) => void, tap: boolean) {
      if (e.button !== 0) return;
      let changed = false;
      if (tap && direct) write(e.nativeEvent);
      drag(
        e,
        (event) => {
          changed = true;
          write(event);
        },
        (event) => {
          if (event.type === 'pointerup' && !direct && !changed && tap && !wasHeld(e.nativeEvent)) write(e.nativeEvent);
        },
      );
    }
    const bounds = e.currentTarget.getBoundingClientRect();
    const p = plot(size.width, size.height, id === 'eq' || id === 'resonator' ? size.width - 32 : size.width - 16);
    const u = e.clientX - bounds.left,
      v = e.clientY - bounds.top;
    if (id === 'resonator') {
      if (tuningLocked) return;
      const span = Math.log(Math.min(20000, eqMaxHz(rate)) / 20);
      const near = Math.abs(freqScale(rate, p).x(fx.tuneHz) - u) < 18;
      const offset = near ? freqScale(rate, p).x(fx.tuneHz) - u : 0;
      gesture((event) => {
        const x = ratio(event.clientX - bounds.left + offset, p.left, p.right);
        update({ tuneHz: clamp(Math.round(200 * Math.exp(span * x)) / 10, 36, 2400) }, 'tuneHz');
      }, !near);
      return;
    }
    if (id === 'compressor') {
      const set = (x: number) =>
        update({ threshold: Math.min(0, Math.round((-60 + 66 * ratio(x, p.left, p.right)) * 10) / 10) }, 'threshold');
      gesture((event) => set(event.clientX - bounds.left), true);
      return;
    }
    const { x, hz, y } = freqScale(rate, p);
    let near: BandKey,
      dist = e.pointerType === 'mouse' ? 14 : 24;
    for (const k of [selected, ...bandKeys]) {
      const b = bandFor(fx, k);
      const d = Math.hypot(x(b.hz) - u, y(hasGain(b.type) ? b.gain : 0) - v);
      if (d < dist) {
        near = k;
        dist = d;
      }
    }
    const key = near ?? selected;
    const b = bandFor(fx, key);
    const cut = key === 'highpass' || key === 'lowpass';
    const gain = hasGain(b.type);
    const x0 = near ? x(b.hz) : u,
      y0 = near ? y(b.gain) : v;
    const write = (dx: number, dy: number, shift: boolean) => {
      const patch: Partial<Insert> = {};
      if (!shift) patch[cut ? key : key + 'Hz'] = hz(x0 + dx);
      if (!cut) patch[key + 'On'] = true;
      if (shift || !gain) patch[key + 'Q'] = clamp(Math.round(100 * b.q * 180 ** (-dy / p.height)) / 100, 0.1, 18);
      else patch[key] = Math.round(10 * lerp(18, -18, ratio(y0 + dy, p.top, p.bottom))) / 10;
      update(patch, 'eq-' + key);
    };
    const lanes = graphLanes(id, key);
    e.currentTarget.dataset.laneKey = lanes['data-lane-key'];
    e.currentTarget.dataset.otherKeys = lanes['data-other-keys'];
    if (e.button !== 0) return;
    select(key);
    gesture((event) => write(event.clientX - e.clientX, event.clientY - e.clientY, event.shiftKey), !near);
  }
  const title =
    id === 'eq'
      ? 'Drag bands to set frequency and gain. Shift-drag for Q.'
      : id === 'compressor'
        ? 'Drag the threshold left or right.'
        : id === 'resonator'
          ? tuningLocked
            ? 'Pitch follows automation. Blue lines show the four resonances.'
            : 'Drag to tune the lowest mode. Blue lines show the four resonances.'
          : id === 'echo'
            ? 'Predicted repeats and measured peaks.'
            : 'Nominal decay, high-frequency decay and measured peaks.';
  return (
    <div className="insert-display">
      <div className="insert-legend">
        <span className="in-signal">
          In <b ref={input}>−∞</b>
        </span>
        <span className="out-signal">
          Out <b ref={output}>−∞</b>
        </span>
        <small>dBFS</small>
        {id === 'compressor' && (
          <span className="reduction">
            GR <b ref={gr}>0.0</b> dB
          </span>
        )}
        {id === 'resonator' && <span className="eq-signal">Modes · Hz</span>}
        {id === 'eq' && <span className="eq-signal">EQ · dB</span>}
      </div>
      <div className="insert-chart" ref={box}>
        <canvas
          ref={canvas}
          {...graphLanes(id, selected)}
          aria-label={title}
          title={title}
          onPointerDown={start}
          data-drag={id === 'eq' || id === 'compressor' || (id === 'resonator' && !tuningLocked)}
        />
      </div>
    </div>
  );
}
