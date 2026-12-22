import { useEffect, useMemo, useRef, useState } from 'react';
import { exportName } from '../lib/exportAudio';
import type { MovieFormat } from '../lib/export/movie';
import { exactPCM, type Dither, type ExportOptions } from '../lib/export/pcm';

const mp3Rates = [32000, 44100, 48000];

export function ExportName({
  name,
  format,
  rename,
}: {
  name: string;
  format: string;
  rename: (value: string) => void;
}) {
  return (
    <label>
      File name
      <span className="export-name">
        <input
          required
          aria-label="File name"
          maxLength={100}
          value={name}
          spellCheck={false}
          onChange={(e) => {
            rename(e.target.value);
          }}
        />
        <span aria-hidden="true">.{format}</span>
      </span>
    </label>
  );
}

export function ExportType({ movie, select }: { movie: boolean; select: (next: boolean) => void }) {
  return (
    <div className="export-type" role="group" aria-label="Export type">
      <button
        type="button"
        aria-pressed={!movie}
        onClick={() => {
          select(false);
        }}
      >
        Audio only
      </button>
      <button
        type="button"
        aria-pressed={movie}
        onClick={() => {
          select(true);
        }}
      >
        Video + audio
      </button>
    </div>
  );
}

type Input = { channels: number } & ({ sampleRate: number } | Parameters<typeof exactPCM>[0]);

// Both dialogs use identical encoder constraints, rate memory and dither.
// A Console render is floating-point mix data, never an unmodified PCM file.
export function useExportFile(
  audio: Input,
  options: ExportOptions,
  update: (change: Partial<ExportOptions>) => void,
  movie: boolean,
) {
  const [movieFormat, setMovieFormat] = useState<MovieFormat>('mp4');
  const [movieRate, setMovieRate] = useState<number>();
  const { channel, depth } = options;
  const format = movie ? movieFormat : options.format;
  const compressed = format === 'mp3' || format === 'mp4' || format === 'webm';
  const pcmRate = useRef(audio.sampleRate);
  const rates =
    format === 'webm'
      ? [48000]
      : format === 'mp4'
        ? [44100, 48000]
        : format === 'mp3'
          ? mp3Rates
          : [...new Set([audio.sampleRate, 8000, 16000, 22050, 32000, 44100, 48000, 88200, 96000])].sort(
              (a, b) => a - b,
            );
  const rate = movie
    ? rates.includes(movieRate ?? audio.sampleRate)
      ? (movieRate ?? audio.sampleRate)
      : 48000
    : options.rate;
  const channels = channel === 'source' ? audio.channels : 1;
  // AAC-LC is limited to 6144 bits per 1024 samples for a mono stream.
  const bitrates = format === 'mp4' && channels === 1 ? [128, 160, 192, 256] : [128, 160, 192, 256, 320];
  const bitrate = Math.min(options.bitrate, bitrates.at(-1));
  const [seed] = useState(() => crypto.getRandomValues(new Uint32Array(1))[0]);
  const [mode, setMode] = useState<Dither | 'auto'>('auto');
  const eligible = !compressed && depth !== 32;
  const exact = eligible && 'audioBuffer' in audio && exactPCM(audio, { ...options, rate });
  const dither = !eligible ? 'off' : mode === 'auto' ? (exact ? 'off' : 'triangular') : mode;
  const render = useMemo<ExportOptions>(
    () => ({
      ...options,
      rate,
      bitrate,
      seed,
      dither,
      depth: compressed ? 32 : depth,
      format: movie ? 'wav' : options.format,
    }),
    [options, rate, bitrate, seed, dither, movie, compressed, depth],
  );

  const controls = (
    <div className="export-pair">
      <label>
        Format
        <select
          value={format}
          onChange={(e) => {
            if ('audioBuffer' in audio) setMode('auto');
            if (movie) {
              setMovieFormat(e.target.value as MovieFormat);
              update({});
            } else {
              const next = e.target.value as ExportOptions['format'];
              if (format !== 'mp3') pcmRate.current = rate;
              update({
                format: next,
                rate: next === 'mp3' ? (mp3Rates.includes(rate) ? rate : 48000) : pcmRate.current,
              });
            }
          }}
        >
          {movie ? (
            <>
              <option value="mp4">MP4 · AAC</option>
              <option value="mov">MOV · PCM</option>
              <option value="webm">WebM · Opus</option>
            </>
          ) : (
            <>
              <option value="wav">WAV</option>
              <option value="aiff">AIFF</option>
              <option value="mp3">MP3</option>
            </>
          )}
        </select>
      </label>
      {compressed ? (
        <label>
          Bit rate
          <select value={bitrate} onChange={(e) => update({ bitrate: +e.target.value })}>
            {bitrates.map((v) => (
              <option key={v} value={v}>
                {v} kbps
              </option>
            ))}
          </select>
        </label>
      ) : (
        <label>
          Bit depth
          <select value={depth} onChange={(e) => update({ depth: +e.target.value as ExportOptions['depth'] })}>
            <option value={16}>16-bit</option>
            <option value={24}>24-bit</option>
            <option value={32}>{format === 'aiff' ? '32-bit PCM' : '32-bit float'}</option>
          </select>
        </label>
      )}
      <label>
        Sample rate
        <select
          value={rate}
          disabled={rates.length === 1}
          onChange={(e) => {
            if ('audioBuffer' in audio) setMode('auto');
            if (movie) {
              setMovieRate(+e.target.value);
              update({});
            } else update({ rate: +e.target.value });
          }}
        >
          {rates.map((r) => (
            <option key={r} value={r}>
              {r / 1000} kHz
            </option>
          ))}
        </select>
      </label>
      <label>
        Channels
        <select value={channel} onChange={(e) => update({ channel: e.target.value as ExportOptions['channel'] })}>
          <option value="source">{audio.channels === 1 ? 'Mono' : 'Stereo'}</option>
          {audio.channels === 2 && (
            <>
              <option value="left">Left</option>
              <option value="right">Right</option>
              <option value="mid">{'audioBuffer' in audio ? 'Mid (L + R) / 2' : 'Mono · Mid (L + R) / 2'}</option>
              <option value="side">Side (L − R) / 2</option>
            </>
          )}
        </select>
      </label>
    </div>
  );
  const ditherControls = (
    <>
      {' '}
      {eligible && (
        <>
          <label>
            Dither
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as typeof mode);
                update({});
              }}
            >
              <option value="auto">Auto · {exact ? 'Off' : 'Triangular'}</option>
              <option value="off">Off</option>
              <option value="triangular">Triangular</option>
              <option value="highpass">High-pass triangular</option>
            </select>
          </label>
          <p>
            {mode === 'highpass'
              ? 'Moves noise toward high frequencies. Use care at low sample rates.'
              : exact
                ? dither === 'off'
                  ? 'Source samples already fit this bit depth.'
                  : 'Source samples already fit. This adds noise even in silence.'
                : dither === 'off'
                  ? 'Round to the nearest integer without adding noise.'
                  : 'Triangular dither reduces rounding distortion in quiet passages at ' + depth + ' bits.'}
          </p>
        </>
      )}
    </>
  );
  return {
    movieFormat,
    rate,
    format,
    compressed,
    depth,
    channels,
    bitrate,
    eligible,
    render,
    controls,
    ditherControls,
    resetDither: () => setMode('auto'),
  };
}

// Keep a real, user-activated link when Safari blocks an automatic
// download after a long render. Reclaim old URLs after navigation settles.
export function useDownload() {
  const [download, setDownload] = useState<{ url: string; filename: string; saturated: number }>();
  useEffect(
    () => () => {
      if (download) window.setTimeout(() => URL.revokeObjectURL(download.url), 60000);
    },
    [download],
  );
  function deliver(
    dialog: HTMLDialogElement,
    blob: Blob,
    name: string,
    format: ExportOptions['format'] | MovieFormat,
    saturated: number,
  ) {
    const url = URL.createObjectURL(blob);
    const filename = exportName(name, format);
    setDownload({ url, filename, saturated });
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    dialog.append(link);
    link.click();
    link.remove();
  }
  return { download, deliver, clear: () => setDownload(undefined) };
}
