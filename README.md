# Xpectrum

Xpectrum is a browser-based spectrogram editor and audio meter. Switch between **Spectrogram** and **Metering** during playback, or use live input when no file is open. Audio processing stays on the device.

The project is built as a client-side React application. Users can open an audio file or a video soundtrack, generate a spectrogram, select regions of time and frequency, apply gain edits, play back the result, export a WAV file, and experiment with embedded audio fingerprinting for provenance workflows.

> Status: early v1 prototype. Core editing and watermarking workflows are being actively developed, and some DSP architecture is still evolving.

## Features

- Spectrogram-centered audio workspace
- Paged PCM and floating-point WAV import plus browser decoding for other formats
- [Floating video preview and local audio extraction](#opening-videos) with a choice of soundtracks
- [A/B/C listening and meter overlays](#comparing-recordings) for multiple recordings
- [Playback speeds from 0.5× to 2×](#changing-speed) with optional pitch preservation
- Fourteen [individually configurable meters](docs/METERING.md#customizing-one-meter) with independent resets and saved settings
- [Live pitch and staff notation](docs/METERING.md#pitch-and-staff-notation) with note names, tuning in cents, chord recognition and a configurable noise gate
- Mid/side levels, multi-band correlation, loudness standards and targets, adjustable spectrum, stereo imaging, waveform and live spectrogram
- Permission-based tab or system audio capture where supported, with a separate microphone option
- Mono and stereo file support for v1 workflows
- Rectangle, time-range, frequency-range, lasso, and brush selection tools
- Manual and instant gain editing modes
- Undo and redo history for audio operations
- Playback transport with playhead tracking, [selection looping](#looping-a-selection) and volume control
- [Frequency band reduction](#reducing-a-steady-noise) with an A/B copy option and 16-bit or 24-bit WAV export
- Embedded fingerprint/watermark controls with payload, key generation, embed, and detect flows
- Tiled WebGL2 spectrogram with a Canvas 2D fallback
- Worker-based WebAssembly SIMD analysis and incremental gain edits

## Tech Stack

- React 19
- TypeScript
- Vite
- Tailwind CSS
- Zustand
- Web Audio API, WebCodecs and [Mediabunny](public/third-party-notices.txt)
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
npm run test:audio
npm run bench:dsp
```

- `dev` starts the Vite development server.
- `build` creates a production build in `dist`.
- `preview` serves the production build locally.
- `lint` runs TypeScript checks with `tsc --noEmit`.
- `test:selection` runs spectrogram view tests.
- `test:watermark` checks embedding, detection and compatibility with the reference transform.
- `test:dsp` checks the FFT, gain, history, worklet and WAV output.
- `test:audio` checks WAV and video import, playback and capture routing, meter calculations, the live input worklet, layout persistence and delayed analysis.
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

## Comparing recordings

Use **Upload** to select multiple files at once. Upload again to add another take. The first new file opens automatically. Each recording has its own letter, color, edit history, selection and zoom. Xpectrum reads files one at a time to limit temporary memory. Close unused takes to free up space on a phone.

- Choose **Listen** A, B or C, or use the number keys **1–9**. Open the headphones menu to check full filenames, durations, sample rates and channel counts. Switching keeps the current time in seconds and continues playback if it was running. Only one recording is audible. A shorter take stops at its end.
- In **Metering**, choose additional letters under **Overlay**. The selected recordings share the cursor. Their colors identify the traces and values on each instrument. Switching the audible take within the group keeps the measurements. See [comparing meters](docs/METERING.md#comparing-meters).
- For a repeated comparison, select a phrase in **Spectrogram** and enable **Loop** before switching recordings. The same time ranges apply across takes, including the gaps to skip. Align files to the same start time before importing if they have different lead-ins.
- Use **×** to close the current take. In **Spectrogram**, the list with an × closes all recordings. Save any edits first.

## Changing speed

Press **1×** beside **Loop** to choose 0.5×, 0.75×, 1×, 1.25×, 1.5× or 2×. **Preserve pitch** starts enabled. Turn it off to let the pitch follow the speed. The picture follows the same playback clock. Speed only affects what you hear and see during playback. Meters and WAV exports use the edited source at its original rate.

## Reducing a steady noise

Use **Tools → Edit → Reduce frequency band**. Enter the band edges in Hz and a reduction in dB. A **Frequency** selection can prefill the edges. The edit affects the entire recording and both channels, including musical content inside the band. Try the smallest reduction that helps.

Choose **Compare copy** to keep the original open and audition the result as a second take with both meter layers selected. **Apply** edits the current take and supports **Undo**. Choose **16-bit** or **24-bit** beside **Save Audio** to export just the active take. The original file stays untouched.

## Opening videos

Choose **Upload** or **Choose file** and select a video. Xpectrum opens the main playable soundtrack automatically. On a video with several soundtracks, use **Audio track** above the workspace to switch languages or mixes. Save any edits as a WAV before switching. The original video stays on your device and is unchanged.

A floating picture follows the audio in **Spectrogram** and **Metering**, including seeks, pauses, and jumps between selected loop intervals. Drag the picture, resize from either bottom corner, or pinch with two fingers. Double-click the grip to reset. Keyboard users can focus the grip or a resize handle and use the arrow keys, Shift for larger steps, Home to reset, and Escape to hide. Use **Video** beside **Upload** to hide or restore the picture. Hiding it releases the video decoder.

Common inputs include MOV and MP4 from iPhone and iPad, M4V, WebM, MKV, AVI and camera transport streams. The browser must be able to decode the audio codec. See [format support and memory use](docs/METERING.md#opening-a-file) for details.

## Looping a selection

Draw a region on the spectrogram, turn on **Loop** beside the playback controls, then press **Play**. The blue brackets show the repeating intervals. The player follows time only, so a narrow frequency selection still plays the full sound at those times.

Use **Add to selection** (**Add** on phones) or hold Ctrl or Command while drawing another region. Separate intervals play from left to right, skipping gaps. Overlaps play once. You can change the selection while listening. **Clear** returns to a whole-file loop. Turn **Loop** off to continue past the selection. Importing new files turns it off. Switching between open recordings carries the loop across in seconds.

## Touch controls

Open Xpectrum over HTTPS on your phone so the browser can load the audio worklet. Choose **Upload**, then use the playback controls at the bottom.

- Tap the spectrogram to seek. Drag with one finger to draw with the selected tool. **Box** selects a rectangle and **Freq** selects a frequency band.
- Pinch to zoom the time axis. Slide two fingers together to pan. Adding a second finger cancels the current stroke without applying gain or removing a previous selection.
- Tap **Fit** to see the entire file again, or **Clear** to discard the selection.
- Open **Tools** for gain, brush size, undo and redo, fingerprinting, and WAV export. Tap **Tools** again to return to the canvas.

## Metering

Choose **Metering** to see the signal before the playback volume control. Drag the title of a meter to move it and the lower-right corner to resize it. Open **Configure** to add, remove or restore meters. The browser saves the layout locally.

The **Pitch** meter shows the current notes in blue and recent changes in gray. Choose **Single note** in its settings for a tuner or **Chords** to estimate up to six simultaneous pitches. Pause to inspect a chord, change the A4 reference or switch between sharps and flats.

If room hum appears as an extra note, open the **Pitch** sliders. With just the background audible, set **Noise gate** a few dB above **Strongest tone** and choose **Apply**. The [gate](docs/METERING.md#keeping-background-hum-off-the-staff) defaults to −54 dBFS. Lower it for quieter notes or switch it off.

With no file open, choose **Share audio** and turn on audio in the browser's sharing prompt. Available sources depend on the OS and browser. iOS Safari cannot capture playback from other apps. Choose **Microphone** for a live external input or open a recording in Files.

On phones and tablets, **Play** requests media playback where supported. Opening a file and playing it in either view requires no microphone access. See [mobile playback](docs/METERING.md#playback-on-phones-and-tablets) for audio routing and [audio formats and metering](docs/METERING.md) for supported WAV variants, memory use and meter definitions.

## Current Limitations

- Editing is mono or stereo. Supported surround video tracks are mixed to stereo. There is no fixed file-size cap. Support for compressed formats depends on the browser.
- Decoding and full-track operations still scale with the length of the recording. Large files and long histories can exhaust browser memory, especially on phones.
- Watermark robustness is experimental and should be validated for your target audio workflow.
- Browsers that disable WebAssembly SIMD or dedicated workers use slower fallback paths.

## Documentation

- [Audio formats and metering](docs/METERING.md)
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
npm run test:audio
```

## License

Xpectrum is released under the [MIT License](LICENSE).
