import { useAppStore } from '../../store';
import { platforms, streamPreset } from '../../lib/listening/services';
import {
  codecSettings,
  lossy,
  rates,
  bitrates,
  type DeliveryCodec,
  type Policy,
  type Streaming,
} from '../../lib/listening/stream';
import type { Rendered } from '../../lib/processors/model';
import { Slider } from './Controls';
import { levelLimits } from '../../lib/analysis/levelOverlay';
import { ListeningPlot, blue, teal, ochre, Pick } from './ListeningPlot';

const codecs: [DeliveryCodec, string][] = [
  ['aac', 'AAC-LC'],
  ['vorbis', 'Ogg Vorbis'],
  ['opus', 'Opus'],
  ['mp3', 'MP3'],
  ['flac', 'FLAC'],
  ['alac', 'ALAC'],
  ['pcm', 'PCM'],
];
const policies: [Policy, string][] = [
  ['off', 'Off'],
  ['down', 'Turn down only'],
  ['match', 'Match with headroom'],
  ['limit', 'Match with limiter'],
];
const display = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '—');
const hz = (n: number) => n / 1000 + ' kHz';
export default function StreamingControls({
  value: v,
  rate,
  preview,
  percent,
  pending,
}: {
  value: Streaming;
  rate: number;
  preview?: Rendered;
  percent: number;
  pending: boolean;
}) {
  const apply = useAppStore.getState().setEffect;
  const update = (change: Partial<Streaming>) => apply({ ...v, ...change });
  const platform = platforms.find((p) => p.name === v.platform);
  const base = streamPreset(v.platform, v.tier);
  const current = platform.tiers[v.tier];
  const preset = codecSettings(base, v.codec);
  const data = preview?.delivery,
    report = preview?.playback;
  const spectrum = data?.spectrum;
  const custom =
    v.codec !== base.codec ||
    v.rate !== base.rate ||
    (lossy(v.codec) ? v.bitrate !== base.bitrate : v.depth !== base.depth) ||
    v.policy !== base.policy ||
    (v.policy !== 'off' && v.target !== base.target) ||
    (['match', 'limit'].includes(v.policy) && v.ceiling !== base.ceiling);
  return (
    <>
      <Pick
        name="Platform"
        value={v.platform}
        choices={platforms.map((p) => [p.name, p.name])}
        neutral="Spotify"
        onChange={(name) => apply(streamPreset(name))}
      />
      <Pick
        name="Quality"
        value={v.tier}
        choices={platform.tiers.map((q, i) => [i, q.label])}
        neutral={0}
        onChange={(i) => apply(streamPreset(v.platform, i))}
      />
      <div className="listen-note">
        {custom ? (
          <button type="button" onClick={() => apply(base)}>
            Custom · Restore {platform.name} preset
          </button>
        ) : (
          <p>{current.note || platform.note}</p>
        )}
      </div>
      <div className="listen-stats" role="group" aria-label="Streaming levels">
        <span>
          Input LUFS<b>{display(data?.before.lufs)}</b>
        </span>
        <span>
          Gain<b>{report ? (report.gain > 0 ? '+' : '') + display(report.gain) + ' dB' : '—'}</b>
        </span>
        <span>
          Output LUFS<b>{display(report?.after.lufs)}</b>
        </span>
      </div>
      {spectrum && report ? (
        <ListeningPlot
          label="Spectrum before playback gain"
          hz={spectrum.frequencies}
          ticks={[0, -25, -50, -75, -100]}
          curves={[
            { name: 'Source', ink: blue, values: spectrum.source, dash: true },
            { name: 'Decoded', ink: teal, values: spectrum.decoded },
            { name: 'Difference', ink: ochre, values: spectrum.difference },
          ]}
          footer="Band power · dBFS before playback gain"
        />
      ) : (
        <div className="listen-plot listen-wait">
          <div className="listen-progress" role="status">
            {pending ? (
              <>
                {preview?.buffer.streaming
                  ? 'Decoded preview ready'
                  : percent >= 87
                    ? 'Checking output levels'
                    : percent
                      ? 'Converting audio'
                      : 'Preparing audio'}{' '}
                · {percent}%
                <progress aria-label="Streaming preview" value={percent} max={100} />
              </>
            ) : (
              'Enable Preview to compare the spectra.'
            )}
          </div>
        </div>
      )}
      <div className="listen-readout">
        {data && report && (
          <p>
            True peak {display(data.before.peak)} → {display(report.after.peak)} dBTP
            {data.kbps !== undefined && <> · {Math.round(data.kbps)} kb/s measured</>}
            {report.reduction > 0 && <> · {display(report.reduction)} dB limiting</>}
            {data.dual && <> · Dual mono</>}
          </p>
        )}
      </div>
      <div className="fx-label">Delivery</div>
      <Pick
        name="Codec"
        value={v.codec}
        choices={codecs}
        neutral={base.codec}
        onChange={(codec) => update(codec === base.codec ? codecSettings(base, codec) : codecSettings(v, codec))}
      />
      <Pick
        name="Sample rate"
        value={v.rate}
        choices={rates(v.codec).map((n) => [n, n ? hz(n) : 'Source · ' + hz(rate)])}
        neutral={preset.rate}
        onChange={(rate) => update({ rate })}
      />
      {lossy(v.codec) ? (
        <Pick
          name="Bitrate"
          value={v.bitrate}
          choices={bitrates(v.codec).map((n) => [n, n + ' kb/s'])}
          neutral={preset.bitrate}
          onChange={(bitrate) => update({ bitrate })}
        />
      ) : (
        <Pick
          name="Bit depth"
          value={v.depth}
          choices={
            v.codec === 'pcm'
              ? [
                  [16, '16-bit'],
                  [24, '24-bit'],
                  [32, '32-bit float'],
                ]
              : [
                  [16, '16-bit'],
                  [24, '24-bit'],
                ]
          }
          neutral={preset.depth}
          onChange={(depth) => update({ depth })}
        />
      )}
      <div className="fx-label">Playback loudness</div>
      <Pick
        name="Mode"
        value={v.policy}
        choices={policies}
        neutral={base.policy}
        onChange={(policy) => update({ policy })}
      />
      {v.policy !== 'off' && (
        <Slider
          name="Target loudness"
          min={-36}
          max={-5}
          step={0.1}
          unit="LUFS"
          value={v.target}
          neutral={base.target}
          change={(target) => update({ target })}
        />
      )}
      {(v.policy === 'match' || v.policy === 'limit') && (
        <Slider
          name={v.policy === 'match' ? 'Boost ceiling' : 'Limiter ceiling'}
          {...levelLimits.streaming}
          unit={v.policy === 'match' ? 'dBTP' : 'dBFS'}
          value={v.ceiling}
          neutral={-1}
          change={(ceiling) => update({ ceiling })}
        />
      )}
      {data && !Number.isFinite(data.before.lufs) && v.policy !== 'off' && (
        <p>Too short or quiet for integrated loudness. Playback gain stays at 0 dB.</p>
      )}
      {data?.clipped > 0 && (
        <p className="fx-caution">
          {data.clipped.toLocaleString()} samples exceeded the integer range before playback gain.
        </p>
      )}
      <details className="listen-reference">
        <summary>About this simulation</summary>
        {custom && (
          <p>
            Custom settings based on {platform.name}. {current.note || platform.note}
          </p>
        )}
        <p>
          {lossy(v.codec)
            ? 'Local encoding and decoding. The measured rate includes packet padding. Encoders and playback settings vary by device.'
            : 'Lossless playback uses the exact PCM precision of the selected format, with rounding to integer codes when needed.'}
        </p>
        <p>
          Apply saves the decoded sound and playback gain as an edit at {hz(rate)}. Use a float WAV to keep it without
          another lossy encode.
        </p>
      </details>
    </>
  );
}
