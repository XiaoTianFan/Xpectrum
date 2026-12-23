import { parts, bassStyles, drumStyles, cymbalChoices, ghostLevels, contours } from './sparksTypes';
import { traditions, endings, colours, patterns } from './progression';
import { z } from 'zod';
import { chordIntervals, scales, starterNames } from './midiDevices';
import { maxTime } from './model';

const integer = (min: number, max: number) => z.int().min(min).max(max);
const amount = integer(0, 100).optional();
const enabled = z.boolean();
const clock = {
  enabled,
  start: z.number().min(0).max(maxTime),
  division: integer(1, 8).refine((n) => [1, 2, 3, 4, 6, 8].includes(n)),
  repeats: integer(1, 32),
  gate: integer(5, 150),
  swing: integer(0, 75),
  transpose: integer(-36, 36),
  velocity: integer(1, 150),
  seed: integer(0, 0xffffffff),
};
const scale = z.enum(Object.keys(scales) as (keyof typeof scales)[]);
const step = z.object({
  pitch: integer(0, 127),
  velocity: integer(1, 127),
  chance: integer(0, 100),
  length: integer(1, 16),
});
const steps = z
  .array(
    z
      .array(step)
      .max(8)
      .refine((group) => group.length === new Set(group.map((note) => note.pitch)).size),
  )
  .max(64);
export const midiDevicesSchema = z.object({
  recorded: z.boolean(),
  sequence: z
    .object({
      ...clock,
      count: integer(1, 64),
      muted: z.array(integer(0, 63)).max(64).optional(),
      mode: z.enum(['forward', 'reverse', 'alternate', 'shuffle']),
      steps,
      preset: z.enum(Object.keys(starterNames) as (keyof typeof starterNames)[]).optional(),
      variation: integer(0, 100).optional(),
      origin: z.object({ steps, seed: clock.seed }).optional(),
    })
    .optional(),
  melody: z
    .object({
      ...clock,
      root: integer(24, 96),
      part: z.enum(Object.keys(parts) as (keyof typeof parts)[]).optional(),
      contour: z.enum(Object.keys(contours) as (keyof typeof contours)[]).optional(),
      span: integer(2, 13).optional(),
      motif: amount,
      pull: amount,
      guide: z
        .object({
          name: z.string().max(140),
          degrees: z.array(integer(0, 6)).min(2).max(16),
          beats: z.number().min(0.5).max(8),
          start: clock.start,
        })
        .optional(),
      drumStyle: z.enum(Object.keys(drumStyles) as (keyof typeof drumStyles)[]).optional(),
      bassStyle: z.enum(Object.keys(bassStyles) as (keyof typeof bassStyles)[]).optional(),
      passing: amount,
      leaps: amount,
      syncopation: amount,
      anchor: amount,
      fill: amount,
      feel: amount,
      groove: z
        .array(
          z
            .array(
              z.object({ voice: integer(0, 7), velocity: integer(1, 127), delay: z.number().min(-0.35).max(0.35) }),
            )
            .max(4)
            .refine((g) => new Set(g.map((h) => h.voice)).size === g.length),
        )
        .max(64)
        .optional(),
      cymbal: z.enum(Object.keys(cymbalChoices) as (keyof typeof cymbalChoices)[]).optional(),
      ghosts: z.enum(Object.keys(ghostLevels) as (keyof typeof ghostLevels)[]).optional(),
      accents: z.array(integer(1, 127)).max(64).optional(),
      scale,
      temperature: integer(25, 170),
      density: integer(0, 4),
      prompt: z.enum(['fresh', 'recorded', 'sequence']),
      tokens: z
        .array(integer(0, 22))
        .min(4)
        .max(64)
        .refine((tokens) => tokens.every((t, i) => t !== 1 || !!tokens[i - 1])),
    })
    .refine(
      (m) =>
        (m.division <= 4 || m.part === 'percussion') &&
        (!m.accents || m.accents.length === m.tokens.length) &&
        (!m.groove || m.groove.length === m.tokens.length),
    )
    .optional(),
  chords: z
    .object({
      enabled,
      mode: z.enum(['manual', 'progression']).optional(),
      progression: z
        .object({
          style: z.enum(Object.keys(traditions) as (keyof typeof traditions)[]),
          ending: z.enum(Object.keys(endings) as (keyof typeof endings)[]),
          colour: z.enum(Object.keys(colours) as (keyof typeof colours)[]),
          rhythm: z.enum(Object.keys(patterns) as (keyof typeof patterns)[]),
          degrees: z.array(integer(0, 6)).min(2).max(16),
          locks: z.array(integer(0, 15)).max(16),
          start: clock.start,
          seed: clock.seed,
          gate: clock.gate,
          repeats: clock.repeats,
          beats: z.number().refine((n) => [0.5, 1, 2, 3, 4, 5, 6, 7, 8].includes(n)),
          tension: integer(0, 100),
          centre: integer(43, 81),
          leading: integer(0, 100),
          spread: integer(0, 2),
          strum: integer(-100, 100),
          velocity: integer(1, 127),
        })
        .refine((p) => p.locks.every((i) => i < p.degrees.length) && new Set(p.locks).size === p.locks.length)
        .optional(),
      shape: z.enum(Object.keys(chordIntervals) as (keyof typeof chordIntervals)[]),
      key: integer(0, 11),
      scale,
      inversion: integer(-3, 3),
      spread: integer(0, 2),
      level: integer(1, 125),
    })
    .refine((c) => c.mode !== 'progression' || !!c.progression)
    .optional(),
});
