import { useAppStore } from '../../store';
import { guideRows, levelGuide } from '../../lib/analysis/levelOverlay';

// Read the controls directly so the guide follows a slider even while the
// previous preview is playing or no samples cross the new threshold.
export function LevelGuides({ channels, height, range }: { channels: number; height: number; range: number }) {
  const effect = useAppStore((s) =>
    s.processorPanel && (s.processorPanel !== 'gate' || s.gatePreview) ? s.trackTools[s.processorPanel] : null,
  );
  const guide = levelGuide(effect);
  if (!guide || !height) return null;
  const rows = guideRows(guide.db, range, height / channels);
  const value = guide.db + ' ' + guide.unit;
  const label = guide.name + ' ' + value;
  return (
    <div className="plot-layer level-guides" role="img" aria-label={label}>
      {Array.from({ length: channels }, (_, c) => (
        <div key={c} style={{ top: (100 * c) / channels + '%', height: 100 / channels + '%' }}>
          {rows.map((y, i) => (
            <i key={i} style={{ top: 100 * y + '%' }} />
          ))}
          {c === 0 && (
            <span style={{ top: 'clamp(10px, ' + 100 * rows.at(-1) + '%, 100% - 10px)' }}>
              {effect.kind === 'deess' ? 'Band RMS ' : ''}
              {value}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
