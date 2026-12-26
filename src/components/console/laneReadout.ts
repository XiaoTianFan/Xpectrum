import { toggleAt } from '../../lib/console/curveEdit';
import { valueAt, type Point } from '../../lib/console/model';
import { useTransport } from '../../lib/console/transport';

// The audio clock is independent of React. Subscribe to the value,
// not the cursor, so a stationary switch doesn't redraw its editor.
export function useLaneReading(points: Point[] | undefined, fallback: number, stepped = true) {
  return useTransport((s) =>
    points?.length
      ? stepped
        ? toggleAt(points, s.seconds, fallback)
        : valueAt(points, Math.floor(s.seconds * 24) / 24, fallback)
      : fallback,
  );
}
