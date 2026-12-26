import { z } from 'zod';
import {
  samplerParameters,
  samplerPresets,
  modes,
  triggers,
  loops,
  mappings,
  layering,
  filters,
  maxSampleSeconds,
  sliceLimit,
  type SamplerKey,
} from './sampler';
import {
  instrumentAutomation,
  waveforms,
  filterModes,
  kits,
  noteLimit,
  expressionLimit,
  maxVoices,
  bodyModels,
  lfoShapes,
  modSources,
  modTargets,
  synthDefaults,
  type SynthParameter,
} from './instrument';

// Restrict size, ranges and note identity at the file boundary. No port
// identifiers, executable patch data or device permission in a session.
const seconds = 24 * 3600;
const numbers = Object.fromEntries(
  instrumentAutomation.map(({ key, min, max }) => [key, z.number().min(min).max(max)]),
) as Record<SynthParameter, z.ZodNumber>;
export const note = z
  .object({
    id: z.uuid(),
    start: z.number().min(0).max(seconds),
    duration: z.number().positive().max(seconds),
    pitch: z.int().min(0).max(127),
    velocity: z.int().min(1).max(127),
    expression: z
      .array(
        z.object({
          at: z.number().min(0).max(1),
          bend: z.number().min(-2).max(2),
          modulation: z.int().min(0).max(127),
        }),
      )
      .max(expressionLimit)
      .refine((ps) => ps.every((p, i) => !i || p.at > ps[i - 1].at))
      .optional(),
  })
  .refine((n) => n.start + n.duration <= seconds + 1e-8);
const samplerValues = Object.fromEntries(
  samplerParameters.map(({ key, min, max }) => [key, z.number().min(min).max(max)]),
) as Record<SamplerKey, z.ZodNumber>;
const keys = <T extends Record<string, string>>(choices: T) => z.enum(Object.keys(choices) as (keyof T & string)[]);
const frame = z
  .int()
  .min(0)
  .max(96000 * maxSampleSeconds);
export const sampler = z
  .object({
    ...samplerValues,
    preset: keys(samplerPresets),
    mode: keys(modes),
    trigger: keys(triggers),
    loop: keys(loops),
    mapping: keys(mappings),
    layers: keys(layering).optional(),
    filter: keys(filters),
    reverse: z.boolean(),
    voices: z.int().min(1).max(32),
    root: z.int().min(0).max(127),
    base: z
      .int()
      .min(0)
      .max(128 - sliceLimit),
    start: frame,
    end: frame,
    loopIn: frame,
    loopOut: frame,
    slices: z
      .array(
        z.object({
          frame,
          label: z.string().max(120).optional(),
          root: z.int().min(0).max(127).optional(),
          correction: z.number().min(-100).max(100).optional(),
          tune: z.number().min(-24).max(24),
          gain: z.number().min(-60).max(18),
          pan: z.number().min(-100).max(100),
          reverse: z.boolean(),
          group: z.int().min(0).max(8),
          length: z.number().min(1).max(100),
        }),
      )
      .min(1)
      .max(sliceLimit),
  })
  .refine(
    (p) =>
      p.start <= p.loopIn &&
      p.loopIn < p.loopOut &&
      p.loopOut <= p.end &&
      p.slices[0].frame === p.start &&
      p.slices.every((s, i) => s.frame < p.end && (!i || p.slices[i - 1].frame < s.frame)),
  );
// Only scalar metadata goes in the JSON header. Audio follows the
// ordinary documents in the binary section. Zod drops all other fields.
const sample = z
  .object({
    id: z.uuid(),
    name: z.string().min(1).max(512),
    rate: z.int().min(8000).max(96000),
    frames: frame,
    channels: z.int().min(1).max(2),
  })
  .refine((s) => s.frames >= 1 && s.frames <= s.rate * maxSampleSeconds);
const instrumentData = z
  .object({
    sampler: sampler.optional(),
    sample: sample.optional(),
    patch: z.object({
      preset: z.string().min(1).max(64),
      a: z.enum(waveforms),
      b: z.enum(waveforms),
      frameWave: z.enum(waveforms),
      bodyModel: z.enum(bodyModels),
      motionA: z.enum(lfoShapes),
      motionB: z.enum(lfoShapes),
      source1: z.enum(modSources),
      source2: z.enum(modSources),
      source3: z.enum(modSources),
      source4: z.enum(modSources),
      dest1: z.enum(modTargets),
      dest2: z.enum(modTargets),
      dest3: z.enum(modTargets),
      dest4: z.enum(modTargets),
      filter: z.enum(filterModes),
      kit: z.enum(kits),
      polyphony: z.int().min(1).max(maxVoices),
      ...numbers,
    }),
    notes: z
      .array(note)
      .max(noteLimit)
      .refine(
        (ns) =>
          new Set(ns.map((n) => n.id)).size === ns.length &&
          ns.reduce((count, n) => count + (n.expression?.length ?? 0), 0) <= expressionLimit,
      ),
  })
  .refine((i) => !i.sample || (!!i.sampler && i.sampler.end <= i.sample.frames));

export const instrumentSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || !('patch' in value)) return value;
  const { patch } = value;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return value;
  return { ...value, patch: { ...synthDefaults, ...patch } };
}, instrumentData);
