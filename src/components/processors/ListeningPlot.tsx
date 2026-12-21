import { useState } from 'react';
import { Choice } from './Controls';
import './listening.css';

export const blue = 'var(--ink)',
  teal = '#007768',
  ochre = '#bd491d';
export function Pick<T extends number | string>({
  name,
  value,
  choices,
  neutral,
  onChange,
}: {
  name: string;
  value: T;
  choices: [T, string][];
  neutral: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="listen-pick">
      <span>{name}</span>
      <Choice floating name={name} options={choices} value={value} neutral={neutral} change={onChange} />
    </div>
  );
}

type Curve = { name: string; values: number[]; ink: string; dash?: boolean };
const unit = (f: number) => (f < 1000 ? String(Math.round(f)) : Number((f / 1000).toFixed(1)) + 'k');
export function ListeningPlot({
  label,
  hz,
  curves,
  ticks,
  footer,
}: {
  label: string;
  hz: number[];
  curves: Curve[];
  ticks: number[];
  footer?: string;
}) {
  const [hidden, hide] = useState<string[]>([]);
  const shown = curves.filter((c) => !hidden.includes(c.name));
  const lines = shown.length ? shown : curves;
  const [point, read] = useState<number>(null);
  const low = hz[0],
    high = hz[hz.length - 1];
  const x = (v: number) => 29 + (224 * Math.log(v / low)) / Math.log(high / low);
  const y = (v: number) => 10 + 90 * Math.min(1, Math.max(0, (ticks[0] - v) / (ticks[0] - ticks.at(-1))));
  const at = point !== null ? Math.min(point, hz.length - 1) : null;
  const labels = [low, 100, 1000, 5000, high].filter((v, i) => i === 0 || i === 4 || (v > low * 2 && v < high * 0.56));
  const locate = (px: number) => {
    const f = low * (high / low) ** Math.max(0, Math.min(1, (px - 29) / 224));
    const i = hz.findIndex((a) => a >= f);
    read(i < 0 ? hz.length - 1 : i > 0 && f - hz[i - 1] < hz[i] - f ? i - 1 : i);
  };
  return (
    <figure className="listen-plot">
      <figcaption>
        {curves.map(({ name, ink, dash }) => (
          <button
            key={name}
            type="button"
            style={{ color: ink }}
            aria-pressed={lines.some((c) => c.name === name)}
            onClick={() =>
              hide(hidden.includes(name) ? hidden.filter((k) => k !== name) : lines.length > 1 ? [...hidden, name] : [])
            }
          >
            <i data-dash={dash} />
            {name}
          </button>
        ))}
      </figcaption>
      <svg
        role="img"
        aria-label={label}
        viewBox="0 0 265 119"
        tabIndex={0}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          locate((265 * (e.clientX - r.left)) / r.width);
        }}
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          locate((265 * (e.clientX - r.left)) / r.width);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') read(null);
        }}
        onBlur={() => read(null)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') read(null);
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            read(
              Math.max(
                0,
                Math.min(hz.length - 1, (at ?? Math.floor(hz.length / 2)) + (e.key === 'ArrowLeft' ? -1 : 1)),
              ),
            );
          }
        }}
      >
        {ticks.map((db) => (
          <g key={db}>
            <text x={25} y={y(db) + 3} textAnchor="end">
              {db > 0 ? '+' : ''}
              {db}
            </text>
            <path d={'M29 ' + y(db) + 'H253'} stroke={db === 0 ? '#9d978f' : '#e0dcd5'} />
          </g>
        ))}
        {labels.map((f, i) => (
          <g key={f}>
            <path d={'M' + x(f) + ' 10V100'} stroke="#dedbd5" />
            <text x={x(f)} y={114} textAnchor={i === labels.length - 1 ? 'end' : i ? 'middle' : 'start'}>
              {unit(f)}
              {!i ? ' Hz' : ''}
            </text>
          </g>
        ))}
        {lines
          .slice()
          .sort((a, b) => Number(!!a.dash) - Number(!!b.dash))
          .map(({ name, values, ink, dash }) => (
            <polyline
              key={name}
              points={values.map((value, i) => x(hz[i]).toFixed(2) + ',' + y(value).toFixed(2)).join(' ')}
              fill="none"
              stroke={ink}
              strokeWidth={dash ? 1.6 : 1.85}
              strokeLinejoin="round"
              strokeDasharray={dash ? '4 2' : undefined}
            />
          ))}
        {at !== null && (
          <>
            <path d={'M' + x(hz[at]) + ' 6V100'} stroke="#584b3b" strokeWidth={0.75} />
            {lines.map((c) => (
              <circle key={c.name} cx={x(hz[at])} cy={y(c.values[at])} r={3} fill={c.ink} stroke="white" />
            ))}
          </>
        )}
      </svg>
      <div className="listen-values">
        {at === null ? (
          footer
        ) : (
          <>
            <span>{unit(hz[at])} Hz</span>
            {lines.map((c) => (
              <b key={c.name} style={{ color: c.ink }}>
                {c.values[at].toFixed(1)}
              </b>
            ))}{' '}
            dB
          </>
        )}
      </div>
    </figure>
  );
}
