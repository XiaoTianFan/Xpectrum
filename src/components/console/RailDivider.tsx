import { clamp } from '../../lib/console/model';
import { adjust } from './desk';
import { SizeHandle } from './SizeHandle';

export function railLimits(width: number, preference?: number) {
  const min = 148,
    max = Math.max(min, Math.min(480, Math.floor(width * 0.55), width - 152));
  const initial = width < 540 ? 152 : width < 900 ? 182 : Math.min(246, Math.max(192, Math.round(width * 0.136) + 10));
  return { size: clamp(preference ?? initial, min, max), min, max };
}

// A single separator above the sticky headers also covers video and blank
// space. Keep the handle on the header side so clip trims at zero still work.
export function RailDivider(bounds: ReturnType<typeof railLimits>) {
  return (
    <SizeHandle
      {...bounds}
      className="rail-divider"
      label="Resize track headers"
      orientation="vertical"
      set={(railWidth) => adjust({ railWidth })}
    />
  );
}
