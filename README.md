# Xpectrum

Xpectrum is a browser-based audio spectrogram editor for inspecting, editing, exporting, and watermarking audio directly from a visual frequency-time workspace.

The project is built as a client-side React application. Users can upload a mono or stereo audio file, generate a spectrogram, select regions of time and frequency, apply gain edits, play back the result, export a WAV file, and experiment with embedded audio fingerprinting for provenance workflows.

> Status: early v1 prototype. Core editing and watermarking workflows are being actively developed, and some DSP architecture is still evolving.

## Features

- Spectrogram-centered audio workspace
- Audio upload through the browser using the Web Audio API
- Mono and stereo file support for v1 workflows
- Rectangle, time-range, frequency-range, lasso, and brush selection tools
- Manual and instant gain editing modes
- Undo and redo history for audio operations
- Playback transport with playhead tracking and volume control
- WAV export of the current edited audio
- Embedded fingerprint/watermark controls with payload, key generation, embed, and detect flows
- Tiled WebGL2 spectrogram with a Canvas 2D fallback
- Worker-based WebAssembly SIMD analysis and incremental gain edits

## Tech Stack

- React 19
- TypeScript
- Vite
- Tailwind CSS
- Zustand
- Web Audio API
- AudioWorklet
- WebGL2 and Canvas 2D
- Web Workers and WebAssembly SIMD with a JavaScript fallback

## Getting Started

### Prerequisites

- Node.js 20 or newer
- npm

### Installation

```bash
npm install
```

### Run Locally

```bash
npm run dev
```

The development server runs on:

```text
http://localhost:3000
```

### Build

```bash
npm run build
```

### Preview Production Build

```bash
npm run preview
```

## Available Scripts

```bash
npm run dev
npm run build
npm run preview
npm run lint
npm run test:selection
npm run test:watermark
npm run test:dsp
npm run bench:dsp
```

- `dev` starts the Vite development server.
- `build` creates a production build in `dist`.
- `preview` serves the production build locally.
- `lint` runs TypeScript checks with `tsc --noEmit`.
- `test:selection` runs spectrogram view tests.
- `test:watermark` checks embedding, detection and compatibility with the reference transform.
- `test:dsp` checks the FFT, gain, history, worklet and WAV output.
- `bench:dsp` builds and serves a separate [browser benchmark](docs/PERFORMANCE.md).
- `build:dsp` rebuilds the checked-in module after changes to [the Rust kernel](dsp/README.md). Normal builds require only Node.js and npm.

## Project Structure

```text
src/
  components/          React UI components
  lib/                 Audio, spectrogram, playback, export, and watermark logic
    dsp/               WebAssembly module, worker pool, PCM pages and tests
  App.tsx              Application shell
  store.ts             Zustand application state

public/
  xpectrum-audio-worklet.js

bench/                 Standalone browser benchmark
dsp/                   Rust source and kernel documentation

docs/
  PERFORMANCE.md
  DESIGN.md
  IMPLEMENTATION_PLAN.md
```

## How It Works

Xpectrum decodes uploaded audio in the browser, analyzes it into short-time Fourier transform data, renders a spectrogram, and lets users create visual selections over the time/frequency plane. Gain edits update the selected time spans and their overlapping windows. Undo history shares the unaffected audio pages and spectrogram tiles.

The fingerprint workflow is designed around embedded audio watermarking rather than database-backed acoustic matching. A payload and key configuration are used to imprint a detectable mark into the audio itself, then detection operates against the uploaded audio and detector token.

## Touch controls

Open Xpectrum over HTTPS on your phone so the browser can load the audio worklet. Choose **Upload**, then use the playback controls at the bottom.

- Tap the spectrogram to seek. Drag with one finger to draw with the selected tool. **Box** selects a rectangle and **Freq** selects a frequency band.
- Pinch to zoom the time axis. Slide two fingers together to pan. Adding a second finger cancels the current stroke without applying gain or removing a previous selection.
- Tap **Fit** to see the entire file again, or **Clear** to discard the selection.
- Open **Tools** for gain, brush size, undo and redo, fingerprinting, and WAV export. Tap **Tools** again to return to the canvas.

## Current Limitations

- Xpectrum v1 is focused on mono and stereo audio files.
- Decoding and full-track operations still scale with the length of the recording. Large files and long histories can exhaust browser memory, especially on phones.
- Watermark robustness is experimental and should be validated for your target audio workflow.
- Browsers that disable WebAssembly SIMD or dedicated workers use slower fallback paths.

## Documentation

- [Browser performance and benchmarks](docs/PERFORMANCE.md)
- [Audio engine and reproducible kernel build](dsp/README.md)
- [Design System](docs/DESIGN.md)
- [Implementation Plan](docs/IMPLEMENTATION_PLAN.md)

## Contributing

Contributions are welcome. For larger changes, open an issue or discussion first so the approach can be aligned with the project direction.

Before submitting a pull request, please run:

```bash
npm run lint
npm run build
npm run test:selection
npm run test:watermark
npm run test:dsp
```

## License

Xpectrum is released under the [MIT License](LICENSE).
