import { z } from 'zod';
import { meterIds } from '../lib/metering/catalog';
import { controls, type Field } from '../lib/metering/settings';
import { obj } from './parameters';

const settings = obj(
  Object.fromEntries(
    meterIds.map((id) => [
      id,
      obj(
        Object.fromEntries(
          Object.entries<Field>(controls[id]).map(([key, field]) => [
            key,
            z.literal(field.choices.map(([v]) => v)).optional(),
          ]),
        ),
      ).optional(),
    ]),
  ),
);

export const meterOptions = {
  meters: z
    .array(z.enum(meterIds))
    .min(1)
    .max(meterIds.length)
    .default(['levels', 'vu', 'loudness', 'pitch', 'correlation', 'balance', 'truePeak', 'dynamics']),
  settings: settings.optional(),
};
