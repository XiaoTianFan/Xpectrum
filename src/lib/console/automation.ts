import { type Pulse } from './tempo';
import { samplerRange, samplerCatalog } from './samplerParameters';
import { movesWindow, windowAt, windowNames, type Boundary, type SampleWindow } from './samplerWindow';
import { midiParameters, midiRange, midiLatch } from './midiLanes';
import { toggleAt } from './curveEdit';
import { clamp, valueAt, type Point, type Strip, type Track } from './model';
import { instrumentAutomation, instrumentDiscreteAutomation } from './instrument';
import { insertParameters, insertRange } from './rack';

export type AutomationParameter = {
  key: string;
  label: string;
  group: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  log?: boolean;
  toggle?: boolean;
  choices?: readonly string[];
  discrete?: boolean;
  timing?: 'note' | 'step' | 'chord' | 'repeat';
};

const db = { min: -90, max: 12, step: 0.1, unit: 'dB' };
const pan = { min: -100, max: 100, step: 1, unit: '%' };
const switched = { min: 0, max: 1, step: 1, unit: '', toggle: true };
const switches = new Set(['mute', 'solo', 'invert']);

// Fader and pan curves are trims, following the original session format.
// All other lanes write absolute parameters. One catalog drives the list,
// graph, numerical entry and validation when opening a saved arrangement.
export function automationParameters(
  track: Track,
  strip: Strip,
  tracks?: Pick<Track, 'id' | 'name'>[],
): AutomationParameter[] {
  const channel = 'Channel';
  const list: AutomationParameter[] = [
    { key: 'gain', label: 'Gain', group: channel, value: 0, ...db },
    { key: 'pan', label: 'Pan', group: channel, value: 0, ...pan },
    { key: 'mute', label: 'Mute', group: channel, value: +track.mute, ...switched },
    { key: 'invert', label: 'Polarity', group: channel, value: +strip.invert, ...switched },
  ];
  if (track.kind !== 'master')
    list.push({ key: 'solo', label: 'Solo', group: channel, value: +track.solo, ...switched });
  track.sends.forEach((send, i) => {
    const label = tracks?.find((t) => t.id === send.to)?.name || 'Send ' + (i + 1);
    list.push(
      { key: 'send.' + send.to + '.gain', group: 'Sends', label: label + ' level', value: send.gain, ...db },
      { key: 'send.' + send.to + '.pre', group: 'Sends', label: label + ' pre-fader', value: +send.pre, ...switched },
    );
  });
  list.push(...insertParameters(strip.fx));
  if (track.instrument && strip === track.mix) list.push(...midiParameters(track.midiDevices, strip));
  if (track.instrument?.sampler && strip === track.mix) {
    list.push(
      ...samplerCatalog(
        track.instrument.sampler,
        [...Object.keys(strip.curves), ...Object.keys(strip.bypassed ?? {})],
        track.instrument.sample,
      ),
    );
    return list;
  }
  if (track.instrument && strip === track.mix)
    for (const p of instrumentAutomation) {
      const patch = track.instrument.patch;
      const value = Number(patch[p.id.slice(6) as keyof typeof patch]);
      list.push({ ...p, key: p.id, group: 'Instrument', value });
    }
  if (track.instrument && strip === track.mix)
    for (const p of instrumentDiscreteAutomation)
      list.push({ ...p, key: p.id, group: 'Instrument', value: p.value(track.instrument.patch), discrete: true });
  return list;
}
export function activeParameter(list: AutomationParameter[], requested: string, curves: Record<string, Point[]>) {
  return list.find((p) => p.key === requested) ?? list.find((p) => curves[p.key]?.length) ?? list[0];
}
export function validLane(
  key: string,
  points: Point[],
  track: Pick<Track, 'instrument' | 'sends' | 'kind' | 'midiDevices'>,
) {
  let range:
    | { min: number; max: number; discrete?: boolean; toggle?: boolean; choices?: readonly string[] }
    | undefined;
  if (key === 'gain') range = db;
  else if (key === 'pan') range = pan;
  else if (switches.has(key) && !(key === 'solo' && track.kind === 'master')) range = switched;
  else if (key.startsWith('fx.')) range = insertRange(key);
  else if (key.startsWith('midi.') && track.instrument) range = midiRange(key, track.midiDevices);
  else if (key.startsWith('sampler.') && track.instrument?.sampler) range = samplerRange(key);
  else if (key.startsWith('synth.') && track.instrument && !track.instrument.sampler)
    range = instrumentAutomation.find((p) => p.id === key) ?? instrumentDiscreteAutomation.find((p) => p.id === key);
  else if (key.startsWith('send.')) {
    const parts = key.split('.');
    if (parts.length === 3 && track.sends.some((s) => s.to === parts[1]))
      range = parts[2] === 'pre' ? switched : parts[2] === 'gain' ? db : undefined;
  }
  return (
    !!range &&
    points.every(
      (p) =>
        p.value >= range.min &&
        p.value <= range.max &&
        (!(range.toggle || range.discrete || range.choices || key === 'synth.polyphony') || Number.isInteger(p.value)),
    )
  );
}
export function fraction(p: AutomationParameter, value: number) {
  const { min, max } = p;
  if (p.log && min > 0) return Math.log(clamp(value, min, max) / min) / Math.log(max / min);
  return clamp((value - min) / (max - min), 0, 1);
}
export function parameterAt(p: AutomationParameter, fraction: number) {
  const f = clamp(fraction, 0, 1);
  const value = p.log && p.min > 0 ? p.min * (p.max / p.min) ** f : p.min + f * (p.max - p.min);
  return clamp(Number((Math.round(value / p.step) * p.step).toFixed(6)), p.min, p.max);
}
export function parameterLabel(p: AutomationParameter, value: number) {
  if (p.unit === 's') return Number(value.toFixed(5)) + ' s';
  if (p.choices) return p.choices[Math.round(value)] ?? String(value);
  if (p.toggle) return value >= 0.5 ? 'On' : 'Off';
  if (p.unit === 'dB' && value <= -90) return '−∞ dB';
  return Number(value.toFixed(p.step < 0.1 ? 2 : p.step < 1 ? 1 : 0)) + (p.unit ? ' ' + p.unit : '');
}

export function curveValue(p: AutomationParameter, points: Point[], time: number) {
  return (p.toggle || p.discrete || p.choices ? toggleAt : valueAt)(points, time, p.value);
}

// A point's stored value is not always the setting the user hears.
// Share trim, swing, repeat timing and bounded sample windows between
// contextual controls and the page-local agent interface.
export function readingAt(track: Track, strip: Strip, p: AutomationParameter, bpm: Pulse, at: number) {
  const { key } = p;
  const lane = curveValue(p, strip.curves[key] ?? [], at);
  const latched = midiLatch(track, key, bpm, at);
  const base = key === 'pan' || key === 'gain' ? strip[key] : p.value;
  let current = latched?.value ?? lane;
  if (key === 'pan') current = clamp(base + lane, p.min, p.max);
  else if (key === 'gain') current = base <= -90 || lane <= -90 ? -90 : base + lane;
  else if (key.startsWith('sampler.') && Object.hasOwn(windowNames, key.slice(8))) {
    const { sample, sampler } = track.instrument;
    if (sample && movesWindow(sampler, strip.curves)) {
      const span = windowAt(sampler, sample, strip.curves, at, {} as SampleWindow);
      current = span[key.slice(8) as Boundary] / sample.rate;
    }
  }
  return { base, lane, current, sampledAt: latched?.at };
}

// At most one copy of a lane is present. Required trim slots stay in the
// active dictionary even while bypassed, for older sessions and DSP code.
export function withLane(strip: Strip, key: string, points: Point[], bypass = false): Strip {
  const off = bypass && points.length > 0;
  if (points === (off ? strip.bypassed?.[key] : strip.curves[key]) && (points.length || !strip.bypassed?.[key]))
    return strip;
  if (!points.length && !strip.curves[key]?.length && !strip.bypassed?.[key]) return strip;
  const curves = { ...strip.curves };
  if (!off && points.length) curves[key] = points;
  else if (key === 'gain' || key === 'pan') curves[key] = [];
  else delete curves[key];
  const next = { ...strip, curves };
  if (off) next.bypassed = { ...strip.bypassed, [key]: points };
  else if (strip.bypassed?.[key]) {
    next.bypassed = { ...strip.bypassed };
    delete next.bypassed[key];
    if (!Object.keys(next.bypassed).length) delete next.bypassed;
  }
  return next;
}
