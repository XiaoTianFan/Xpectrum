// Keep validation out of the audio bundles. Every extra control is optional
// so the original XPECTR01 documents retain identical settings on import.
import { z } from 'zod';
import { controls, insertIds, toneKeys, toneShapes } from './rack';
import { newStrip } from './model';

const legacy = newStrip().fx;
export const rackOrder = z
  .array(z.enum(insertIds))
  .min(4)
  .max(insertIds.length)
  .refine((ids) => new Set(ids).size === ids.length && (ids.length === insertIds.length || !ids.includes('resonator')));
export const rackShape = {
  order: rackOrder.optional(),
  ...Object.fromEntries(toneKeys.map((key) => [key + 'Shape', z.enum(toneShapes).optional()])),
  ...Object.fromEntries(
    Object.entries(controls)
      .filter(([key]) => !Object.hasOwn(legacy, key))
      .map(([key, field]) => [
        key,
        ('toggle' in field ? z.boolean() : z.number().min(field.min).max(field.max)).optional(),
      ]),
  ),
};
