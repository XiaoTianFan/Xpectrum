import { useMemo } from 'react';
import { clamp, dB } from '../../lib/console/model';
import { bandFor, bandKeys, eqFor, type BandKey, type InsertId, type ResolvedInsert } from '../../lib/console/rack';
import { modeAmplitude, modeHz, modeCount } from '../../lib/console/resonator';
import { transfer } from '../../lib/console/rackDisplay';
import { coefficients, eqMaxHz, magnitude } from '../../lib/processors/eq';

// Compact parameter previews. In particular the room graph shows the
// nominal low-frequency RT60 envelope, not a measured impulse response.
// The detailed editors host the live input / output scopes.
const W = 216,
  H = 80;
const round = (n: number) => +n.toFixed(2);
const path = (fn: (u: number) => number) => {
  let result = '';
  for (let x = 0; x <= W; x++) result += (x ? 'L' : 'M') + x + ' ' + round(fn(x / W));
  return result;
};
const seconds = (ms: number) => (ms < 1000 ? ms + ' ms' : round(ms / 1000) + ' s');

function eqPlot(f: ResolvedInsert, band: BandKey, rate: number) {
  const max = Math.min(20000, eqMaxHz(rate));
  const filters = coefficients(eqFor(f), rate);
  const x = (hz: number) => round(W * clamp(Math.log(hz / 20) / Math.log(max / 20), 0, 1));
  const y = (hz: number) => round((H / 2) * (1 - clamp(dB(magnitude(filters, hz, rate)), -20, 20) / 20));
  const response = path((u) => y(20 * (max / 20) ** u));
  return {
    first: '20 Hz',
    last: round(max / 1000) + ' kHz',
    graph: (
      <>
        <path
          className="plot-guide"
          d={
            'M0 40H' +
            W +
            [100, 1000, 10000]
              .filter((hz) => hz < max)
              .map((hz) => 'M' + x(hz) + ' 0V80')
              .join('')
          }
        />
        <path className="plot-area" d={response + ' V40H0Z'} />
        <path className="plot-line" d={response} />
        {bandKeys.map((key) => {
          const b = bandFor(f, key);
          if (!b.enabled && band !== key) return null;
          const hz = clamp(b.hz, 20, max);
          const X = x(hz);
          const Y = clamp(y(hz), 3, H - 3);
          return (
            <path
              key={key}
              d={'M' + X + ' ' + Y + 'v.01'}
              className={band === key ? 'plot-point active' : 'plot-point'}
            />
          );
        })}
      </>
    ),
  };
}
function compressorPlot(f: ResolvedInsert) {
  const db = (u: number) => u * 72 - 60;
  const y = (input: number) => round(clamp((12 - transfer(input, f)) / 72, 0, 1) * H);
  const x = round(((f.threshold + 60) * W) / 72);
  const curve = path((u) => y(db(u)));
  return {
    first: '−60 dB',
    last: '+12 dB',
    graph: (
      <>
        <path className="plot-guide" d={`M0 80L216 0M${x} 0V80`} />
        <path className="plot-area" d={curve + ' V80H0Z'} />
        <path className="plot-line" d={curve} />
        <path className="plot-point active" d={`M${x} ${y(f.threshold)}v.01`} />
      </>
    ),
  };
}
function delayPlot(f: ResolvedInsert) {
  // First-channel impulse, with each repeat passed through the same
  // stereo feedback matrix as the DSP, before frequency-dependent losses.
  const span = [10, 50, 100, 250, 500, 1000, 2000, 4000, 8000].find((t) => t >= f.delayMs * 5) ?? 8000;
  const mix = f.echo * 0.01,
    cross = f.pingPong * 0.01;
  let left = 1,
    right = 0;
  const taps = [];
  for (let i = 1; i * f.delayMs <= span && left + right > 0.002; i++) {
    const x = round(4 + ((W - 9) * i * f.delayMs) / span);
    const L = round(70 * Math.sqrt(left)),
      R = round(70 * Math.sqrt(right));
    taps.push(
      <g key={i}>
        <path className="plot-tap ghost" d={`M${x} 77v-${L}M${x + 3} 77v-${R}`} />
        <path className="plot-tap" d={`M${x} 77v-${round(L * Math.sqrt(mix))}`} />
        <path className="plot-tap secondary" d={`M${x + 3} 77v-${round(R * Math.sqrt(mix))}`} />
      </g>,
    );
    const feedback = f.feedback * 0.01;
    [left, right] = [(left + (right - left) * cross) * feedback, (right + (left - right) * cross) * feedback];
  }
  return {
    first: '0',
    last: seconds(span),
    graph: (
      <>
        <path className="plot-tap secondary" d={'M4 77v-' + round(70 * Math.sqrt(1 - mix))} />
        {taps}
      </>
    ),
  };
}
function resonatorPlot(f: ResolvedInsert, rate: number) {
  const top = Math.min(20000, eqMaxHz(rate));
  const peaks = [];
  for (let m = 0; m < modeCount; m++) {
    const hz = modeHz(f, m);
    const amp = modeAmplitude(f, m, hz, rate);
    if (amp === 0) continue;
    const u = round((W * Math.log(hz / 20)) / Math.log(top / 20));
    const v = 76 - round(68 * amp);
    peaks.push(
      <g key={m}>
        <path className="plot-area" d={`M${u - 7} 80Q${u - 2} 78 ${u} ${v}Q${u + 2} 78 ${u + 7} 80Z`} />
        <path className="plot-tap" d={`M${u} 80V${v}`} />
        <circle cx={u} cy={v} r={m ? 2.4 : 4} fill="currentColor" />
      </g>,
    );
  }
  return { first: f.tuneHz.toFixed(1) + ' Hz', last: f.ringTime.toFixed(2) + ' s', graph: peaks };
}

function roomPlot(f: ResolvedInsert) {
  const span = [250, 500, 1000, 2000, 4000, 8000, 10000].find((ms) => ms >= f.predelay + f.decay * 1000) ?? 10000;
  const x = round((W * f.predelay) / span);
  const curve = (amount: number) =>
    path((u) => {
      const elapsed = u * span - f.predelay;
      if (elapsed < 0) return H;
      // Square root of amplitude keeps the early tail legible.
      return H - 74 * Math.sqrt(amount * 10 ** ((-3 * elapsed) / (1000 * f.decay)));
    });
  const wet = curve(f.room * 0.01);
  return {
    first: '0',
    last: seconds(span),
    graph: (
      <>
        <path className="plot-guide" d={'M' + x + ' 0V80' + curve(1)} />
        <path className="plot-area" d={wet + ' V80H0Z'} />
        <path className="plot-line" d={wet} />
        <path className="plot-tap secondary" d={'M3 80v-' + round(74 * Math.sqrt(1 - f.room * 0.01))} />
      </>
    ),
  };
}
import { graphLanes } from './insertControls';
export function DevicePlot({
  id,
  fx,
  band,
  rate,
  open,
  name,
}: {
  id: InsertId;
  fx: ResolvedInsert;
  band: BandKey;
  rate: number;
  open: () => void;
  name: string;
}) {
  const { first, last, graph } = useMemo(() => {
    switch (id) {
      case 'eq':
        return eqPlot(fx, band, rate);
      case 'compressor':
        return compressorPlot(fx);
      case 'echo':
        return delayPlot(fx);
      case 'resonator':
        return resonatorPlot(fx, rate);
      case 'reverb':
        return roomPlot(fx);
    }
  }, [fx, id, band, rate]);
  return (
    <button
      type="button"
      className="device-plot"
      {...graphLanes(id, band)}
      aria-label={'Open ' + name + ' graph'}
      title={'Open ' + name + ' · Live input and output'}
      onClick={open}
    >
      <svg aria-hidden="true" viewBox="0 0 216 80" preserveAspectRatio="none">
        {graph}
      </svg>
      <span>{first}</span>
      <span>{last}</span>
    </button>
  );
}
