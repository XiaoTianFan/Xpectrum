import { boundaries, windowNames } from './samplerWindow';
import { maxSampleSeconds, type SampleSource } from './sampler';
import type { AutomationParameter } from './automation';
import { noteName } from './instrument';
import { samplerParameters, filters, loops, triggers, sliceAt, sliceLimit, type SamplerPatch } from './sampler';
import { filterKeys, loopKeys, triggerKeys, padControl } from './samplerLanes';

const control = (label: string, min: number, max: number, step = 1, unit = '') => ({ label, min, max, step, unit });
const when = { timing: 'note' as const };
const onOff = { ...when, toggle: true, min: 0, max: 1, step: 1, unit: '' };
const stepped = { ...when, discrete: true };
const extra = {
  filter: { ...control('Filter type', 0, filterKeys.length - 1), choices: Object.values(filters), discrete: true },
  voices: { ...control('Voices', 1, 32), discrete: true },
  root: { ...control('Root key', 0, 127), choices: Array.from({ length: 128 }, (_, i) => noteName(i)), ...stepped },
  trigger: { ...control('Trigger', 0, triggerKeys.length - 1), choices: Object.values(triggers), ...stepped },
  loop: { ...control('Loop', 0, loopKeys.length - 1), choices: Object.values(loops), ...stepped },
  reverse: { ...onOff, label: 'Reverse' },
};
const pad = {
  gain: control('Gain', -60, 18, 0.1, 'dB'),
  pan: control('Pan', -100, 100, 1, '%'),
  tune: { ...when, ...control('Tune', -24, 24, 0.1, 'st') },
  length: { ...when, ...control('Length', 1, 100, 1, '%') },
  group: { ...stepped, ...control('Choke group', 0, 8) },
  reverse: { ...onOff, label: 'Reverse' },
  correction: { ...when, ...control('Correction', -100, 100, 0.1, 'ct') },
};
const settings = Object.keys(extra) as (keyof typeof extra)[];
const padSettings = Object.keys(pad) as (keyof typeof pad)[];
const ranges = new Map<string, Pick<AutomationParameter, 'min' | 'max' | 'discrete' | 'toggle' | 'choices'>>();
for (const b of boundaries) ranges.set('sampler.' + b, { min: 0, max: maxSampleSeconds });
for (const p of samplerParameters) ranges.set(p.id, p);
for (const k of settings) ranges.set('sampler.' + k, extra[k]);
for (let i = 0; i < sliceLimit; i++) for (const k of padSettings) ranges.set(padControl(i, k), pad[k]);
export const samplerRange = (key: string) => ranges.get(key);

// A preset change or a smaller set of slices can hide a control.
// Keep any existing lane accessible for editing, disabling or removal.
const cache = new WeakMap<SamplerPatch, AutomationParameter[]>();
export function sampleParameters(p: SamplerPatch, existing?: Set<string>) {
  if (!existing && cache.has(p)) return cache.get(p);
  const group = 'Sampler';
  const list: AutomationParameter[] = samplerParameters.map((x) => ({
    ...x,
    key: x.id,
    group,
    value: p[x.key],
    timing: x.key === 'startMod' || x.key === 'scatter' || x.key === 'glide' ? 'note' : undefined,
  }));
  for (const k of settings) {
    const key = 'sampler.' + k;
    if (k === 'root' && p.mode !== 'keys' && !existing?.has(key)) continue;
    const value =
      k === 'filter'
        ? filterKeys.indexOf(p.filter)
        : k === 'loop'
          ? loopKeys.indexOf(p.loop)
          : k === 'trigger'
            ? triggerKeys.indexOf(p.trigger)
            : Number(p[k]);
    list.push({ ...extra[k], key, value, group });
  }
  for (let i = 0; i < (existing ? sliceLimit : p.mode === 'keys' ? 0 : p.slices.length); i++) {
    const s = p.slices[i];
    for (const k of padSettings) {
      const key = padControl(i, k);
      const live = s && p.mode !== 'keys' && (k !== 'correction' || p.mode === 'zones');
      if (!live && !existing?.has(key)) continue;
      const name = 'Pad ' + (i + 1);
      list.push({
        ...pad[k],
        key,
        value: Number((s ?? sliceAt(0))[k] ?? 0),
        label: name + ' · ' + pad[k].label,
        group: name + (s?.label ? ' · ' + s.label : '') + (live ? '' : ' (inactive)'),
      });
    }
  }
  if (!existing) cache.set(p, list);
  return list;
}
const knownKeys = new WeakMap<AutomationParameter[], Set<string>>();
export function samplerCatalog(p: SamplerPatch, keys: string[], source: SampleSource) {
  const list = sampleParameters(p);
  // A fully mapped instrument can expose hundreds of controls. Scan the
  // lane names once when checking for automation on currently hidden pads.
  let visible = knownKeys.get(list);
  if (!visible) knownKeys.set(list, (visible = new Set(list.map((x) => x.key))));
  const extra = keys.filter((k) => k.startsWith('sampler.') && !visible.has(k));
  const hidden = extra.filter((k) => !Object.hasOwn(windowNames, k.slice(8)));
  const base = hidden.length ? sampleParameters(p, new Set(hidden)) : list;
  if (!source) return base;
  const window: AutomationParameter[] = [];
  for (const k of boundaries) {
    const key = 'sampler.' + k;
    if (p.mode !== 'keys' && !extra.includes(key)) continue;
    window.push({
      key,
      label: windowNames[k],
      group: 'Sample window' + (p.mode === 'keys' ? '' : ' (inactive)'),
      timing: 'note',
      unit: 's',
      min: 0,
      max: source.frames / source.rate,
      step: 1 / source.rate,
      value: p[k] / source.rate,
    });
  }
  return window.length ? base.concat(window) : base;
}
