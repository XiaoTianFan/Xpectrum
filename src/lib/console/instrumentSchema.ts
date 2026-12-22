import { z } from 'zod';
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
const note = z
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
const instrumentData = z.object({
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
});

export const instrumentSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || !('patch' in value)) return value;
  const { patch } = value;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return value;
  return { ...value, patch: { ...synthDefaults, ...patch } };
}, instrumentData);
