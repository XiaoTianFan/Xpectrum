# Working with Xpectrum locally

Use the [connection guide](CONNECT.md) to set up a desktop or cloud agent without a checkout. The [standalone helper](https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs) supports both a fresh browser and an existing editor tab. All transports run Xpectrum's importers, processors, analysis, undo stack and encoders. Changes stay in memory until someone saves the output. The public site only serves static files.

For Console, use the [Console command guide](CONSOLE-AGENT.md) for arrangement, MIDI and instruments, sends, automation, metering, playback, previews and mixdown. Use `console_monitor` for live linked readings, `console_edit` with `op: 'ride'` to preview a timed pass, and `console_transport` to perform an authorized live move. The page reports `apiVersion` on readiness and in `console_state`. This reference covers shared transports and the Editor.

## In a browser

The homepage is the product tour. The [studio](https://xpectrum.xiaotianfanx.com/studio/) hosts shared sessions. [Open pairing](https://xpectrum.xiaotianfanx.com/studio/#connect-agent) in a fresh tab or choose **Agent** in an existing session.

Start a new session at [the agent workspace](https://xpectrum.xiaotianfanx.com/agent/). If the user already opened recordings, **stay in that tab** and run the same calls in its top-level page context. Navigating or reloading clears the session.

```js
const api = window.xpectrum
const ready = await api.ready
const state = await api.call('state')
const commands = (await api.tools()).map(t => t.name)
```

The production workspace prepares about 40 MB of static files on first use, including offline stem models, codecs and workers. The ordinary editor starts that preparation only on an explicit agent call or access to `ready`. Reading `tools()` or `openapi()` alone loads the interface without preparing the models. While it loads, `api.status` reports the phase, completed asset count, total assets and build size in bytes. Check `ready.offline`, `ready.build`, `ready.bytes` and `ready.webMCP`. The browser needs HTTPS or localhost, service workers and available cache storage. A preparation error rejects the promise. Retry after reconnecting or freeing storage.

After preparation, tools work without a connection. Initial page loads, browser update checks and later navigations may contact the static host. The service worker handles local static files under the site root, including imports made by dedicated workers. It reuses unchanged content-hashed assets across updates. Only the compiled app, documentation and bundled resources enter its cache. Vite development mode skips offline preparation.

### Open a file

The user can choose **Open** or drop files into the editor. A browser integration that already has permission to access files can call `await api.open(file)` or pass an array of File objects or a FileList. An MCP client can supply bytes directly.

```js
await api.call('open', {files: [{name: 'take.wav', mime: 'audio/wav', base64: wavBase64}]})
const {activeTrack, tracks} = await api.call('state')
```

Use plain base64 without a data URL prefix. The structured input limit is 16 files and 24 MiB of decoded data per batch. Use File objects or the stdio input option for larger recordings. Audio and video support follows the browser's decoders and [Xpectrum's import paths](../README.md#opening-videos). The editable mix is mono or stereo. For multiple soundtracks, inspect `tracks[].audioTracks` and open an additional track without replacing the current edit.

```js
await api.call('open', {files: [{fromTrack: activeTrack, audioTrack: 1}]}) // second soundtrack
```

The same file entry point accepts MIDI. For a saved `.xpectrum` project, supply one project file and start in an empty session. Read `console_state` to find its tracks and clips.

### Turn media into sound

Use [Media to sound](MEDIA-TO-SOUND.md#local-agents) for a picture, a video excerpt or text. The `sonify` command accepts inline text, a local file as `{name, mime, base64}` or `{fromTrack}` for the pictures of an open video. It never reads the soundtrack. Ordinary `open` still extracts audio from a video.

```js
const created = await api.call('sonify', {
  source: {text: 'Rain. 雨. Rain.'},
  settings: {mapping: 'print', seconds: 4}
})
```

The default `output: 'track'` creates and focuses a recording and requires Edit access. Choose `output: 'layer'` or `output: 'mask'` to stage a preview over the current Editor selection or entire recording. Use `ifRevision` to guard your target. Inspect the returned `previewId` with `audio` or `graph` before `apply` or `discard`. In shared Preview mode, the user decides whether to apply the result.

### Review an edit

This example reduces a band during the first second of a recording. It assumes at least one second of audio. The preview is a staged revision. It stays separate from the human operator's live preview controls.

```js
const {revision} = await api.call('state')
await api.call('select', {
  regions: [{type: 'rectangle', start: 0.2, end: 0.8, low: 350, high: 700}],
  ifRevision: revision
})
const {previewId} = await api.call('gain', {
  gainDb: -9, hardness: 60, ifRevision: revision
})
const bounds = {start: 0, end: 1}
async function inspect(target) {
  const range = {...bounds, ...target}
  const levels = await api.call('measure', range)
  const image = await api.call('graph', {...range, view: 'both', selections: true, inline: false})
  const excerpt = await api.call('audio', {...range, inline: false})
  return {
    levels,
    png: await api.getBlob(image.resource.id),
    wav: await api.getBlob(excerpt.resource.id)
  }
}
const before = await inspect({})
const after = await inspect({previewId})
```

Consume the two WAV and PNG blobs locally. For a client that accepts JSON, leave `inline` at its default and use the returned `base64` and `resource.mimeType`. MCP supplies native audio and image content blocks alongside structured metadata. Clients without media support can use `samples`, `meters` and `analyze`.

After reviewing the preview, choose **one** action.

```js
// Commit this exact render as one undoable edit
await api.call('apply', {previewId, ifRevision: revision})

// Or commit it on a new comparison track with its own undo stack
await api.call('apply', {previewId, copyName: 'Band reduced', ifRevision: revision})

// Or leave the editor unchanged
await api.call('discard', {previewId})
```

The Editor holds one staged render at a time, independent of any Console proposal. A replacement preview, track switch, selection change or source edit can invalidate it. A stale preview never applies to another source. Read the new state before retrying. The revision guard identifies the audio. Editor gestures such as changing the selection have their own undo history. `history` with `action: 'undo'` after committing a gain edit restores the preceding audio with its selection.

### Whole-track tools and evidence

Inspect settings before rendering. The processor schemas use the current sample rate for defaults and report additional limits such as EQ crossovers. Supply the fields you want to override on top of the tool defaults.

```js
const processors = await api.call('effects')
const eq = await api.call('effects', {kind: 'eq'})
const test = await api.call('preview', {
  effect: {kind: 'eq', phase: 'linear', bands: [{type: 'bell', hz: 440, q: 1, gain: -4}]}
})
const response = await api.call('samples', {previewId: test.previewId, fftSize: 8192})
const analysis = await api.call('analyze', {
  previewId: test.previewId, features: ['pitch', 'tempo', 'momentaryLUFS'], limit: 100
})
```

`effects` lists all 27 processors. `profiles` returns the current display names and listening presets for `systems`, `microphone` or `streaming`. Pass a returned `model` name or a `platform` and zero-based `tier` to the corresponding effect. The listening tools are approximations documented in [Listening](LISTENING.md).

| Commands | Use |
| --- | --- |
| `state`, `open`, `focus`, `close` | Inspect the session, append media and use numeric track IDs. Closing requires the active ID and revision. With unsaved history it also requires explicit `discardEdits: true`. |
| `transport`, `history` | Seek, play, pause, adjust speed and playback gain, loop or audition a selection. Undo or redo gestures and audio edits. Browser autoplay rules still apply. |
| `select`, `find_similar`, `gain`, `place` | Draw or invert the selection, score similar passages, stage gain or stage a move or copy. Regions use seconds and Hz. Supported shapes are time, frequency, rectangle, lasso and brush. |
| `effects`, `profiles`, `preview`, `apply`, `discard` | Discover and review an edit. Repair requires a selection. Ambience uses another recording's ID as `source`. Fade uses selected intervals when present. |
| `separate`, `match`, `fingerprint` | Add stem tabs, inspect or render cross-track matches, or verify a fingerprint. Use `action: 'inspect'` before rendering a match. Embedding stages audio with a fresh local identity. Save `report.detectorToken` for detection. Private keys stay inaccessible. |
| `measure`, `meters` | Integrated LUFS, true peak, RMS, channel correlation or virtual readings for the chosen interval. `meters` returns the last reading plus available accumulators, with options from `features`. |
| `features`, `analyze` | List music features and meter options. Analyze a recording with session caching. Use `nextStart` to page through time series, or request a full CSV or JSON resource with `download`. |
| `graph`, `samples`, `audio` | Return calibrated plots, numerical waveform and spectrum readings, or audio excerpts. |
| `export`, `read`, `release` | Render files, retrieve bytes and release resources. |
| `cancel` | Request cancellation using the current job ID. |

The read and export tools default to the active recording's current revision. Supply `track` for another take, `previewId` for the staged audio or `version` for `original`, `previous`, `current` or `preview`. Historical versions depend on retained audio history. Durations and ranges use seconds. Missing or silent dB readings can be null. Source metadata in the result describes the input revision. `clipFrames` and `clipChannels` describe the actual WAV excerpt. `outputSeconds` and `outputChannels` describe the export before codec padding.

- **Listen** with `audio`. The default is five seconds of raw PCM as a 16-bit WAV. Use 32-bit float to preserve overs. For the active track or its staged preview, `playback: true` includes the playback fader, speed, pitch preservation and loop or solo projection. The requested span is measured before the speed change. Each excerpt is limited to 30 seconds and eight million samples.
- **Inspect** with `graph`. Choose `waveform`, `spectrogram` or `both`, a time range, channel, mel or linear scale, frequency bounds and dB limits. Use identical bounds for A/B. Overviews pool spectral peaks. Use `samples` to inspect specific bins with a Hann-windowed FFT at `at` seconds. Multiply the bin index by `binHz` for Hz.
- **Export** WAV, AIFF, MP3 or edited video in MOV, MP4 or WebM. Video encoding depends on browser codec support. Choose `all`, `time`, `regions` or `inverse` for `scope`. The last two use the drawn outlines and their complement respectively. Specify the desired scope explicitly even when Invert is on. Choose `source`, `left`, `right`, `mid` or `side` for `channel`. The playback fader and speed affect monitoring only.

```js
const {resource} = await api.call('export', {
  format: 'wav', name: 'review', depth: 24, dither: 'triangular', scope: 'all'
})
const file = await api.getBlob(resource.id)
// After the client has consumed the file
await api.call('release', {id: resource.id})
```

Results have opaque tab-local IDs. `api.resources()` lists retained outputs. The oldest are evicted above 16 items or a 512 MiB soft budget. The newest single output can exceed that budget. The inline limit is 8 MiB. For large clips set `inline: false` and use a Blob or call `read` with the resource ID and a byte offset. Decode each base64 chunk separately and advance by `bytes` until `done` is true.

## Agent transports

All transports share one [catalog](../src/agent/catalog.ts) and dispatcher. The HTML links to [machine discovery](https://xpectrum.xiaotianfanx.com/.well-known/xpectrum.json), [llms.txt](https://xpectrum.xiaotianfanx.com/llms.txt) and the [OpenAPI document](https://xpectrum.xiaotianfanx.com/openapi.json).

### WebMCP and local JSON-RPC

Where supported, WebMCP registers `xpectrum_*` tools with the browser. Check `ready.webMCP` for the registration count and failures. WebMCP is experimental. The JavaScript interface works independently.

`api.rpc(message)` accepts individual MCP JSON-RPC 2.0 messages and returns a response object or undefined for notifications. It supports MCP 2025-11-25 and 2025-06-18, initialization, ping, tool discovery and calls, cancellation, and resource listing and reading. MCP tools use the `xpectrum_` prefix. JavaScript calls use short names.

```js
await api.rpc({
  jsonrpc: '2.0', id: 1, method: 'tools/call',
  params: {name: 'xpectrum_graph', arguments: {view: 'spectrogram'}}
})
```

### OpenAPI 3.1

Use the document from `await api.openapi()` and supply `api.fetch` as the client's fetch implementation. It constructs Request and Response objects entirely in memory. The origin `https://xpectrum.invalid` is reserved for this adapter. Ordinary network fetch and command-line HTTP clients cannot invoke these operations.

```js
const response = await api.fetch('/v1/measure', {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'
})
const result = await response.json()
```

Use `GET /v1/resources/{id}` through the same adapter for binary output. Calls reject other origins and unknown paths.

### Deployed helper

For a new headless session, launch `node /path/to/xpectrum.mjs --input take.wav` as an MCP stdio server. For a tab already open on the same computer, launch `node /path/to/xpectrum.mjs --pair`. Use `xpectrum_pair` to get a code, wait for the user to approve it under **Agent → This tab**, then check `{"action":"status"}`. Read `state` before editing, after user changes and on `STALE_REVISION`. Commands can return `FORBIDDEN` when the user chose limited access. User review and undo work in the same tab. No paired session can read another session's output handles.

The helper also accepts JSON batches with `--batch` and exposes a bearer-authenticated loopback HTTP adapter with `--serve`. A running local HTTP adapter has its own `/openapi.json` with the loopback address, security scheme and enabled companion operations. See [setup and examples](CONNECT.md).

### Offline MCP stdio from a source checkout

Use a local checkout, Node.js 22 or newer and Chrome or Chromium. The host discovers common browser locations. Set `XPECTRUM_CHROMIUM` to an executable path if needed.

```sh
npm ci
npm run build
npm run --silent agent:mcp -- --input /absolute/path/to/take.wav
```

A desktop MCP client can launch the script directly. Use an absolute path to this checkout. Repeat `--input` for more files or omit it and send bytes with the open tool.

```json
{
  "mcpServers": {
    "xpectrum": {
      "command": "node",
      "args": ["/absolute/path/to/Xpectrum/scripts/xpectrum-mcp.mjs", "--input", "/absolute/path/to/take.wav"]
    }
  }
}
```

The host starts a separate headless browser with network access disabled and serves only allowlisted build files from disk inside that context. It does not bind a port, connect to the deployed site or attach to an existing tab. The browser context ends when the client disconnects. For verification run `npm run test:agent` after building.

## Recovery and privacy

One substantial operation runs per tab at a time. Read `state.job` for the ID, phase and progress fraction. Pass `{onProgress: event => console.log(event.progress, event.phase)}` as the third argument to `api.call` for updates. MCP clients can send `params._meta.progressToken` to receive `notifications/progress` over stdio or a callback in the second argument to `api.rpc`. The stdio host sends intermediate progress only. A completed tool reply signals the end, and short operations may finish without a progress notification. Use `cancel` with `jobId`, an AbortSignal in the third argument of `api.call`, or an MCP cancellation notification. Cancellation is cooperative. Re-read state after completion. Common errors include `BUSY`, `INVALID_ARGUMENT`, `NO_AUDIO`, `NOT_FOUND`, `STALE_REVISION`, `STALE_PREVIEW` and `CANCELLED`. JavaScript errors carry `code`, `message` and optional `details`. MCP tool errors set `isError` and the fetch adapter returns a JSON error response.

Only grant access to clients you trust. Anyone controlling the page can read the open recordings. Xpectrum sends no commands or media to its host. A connected agent may separately transmit content to its own provider. Treat filenames, fingerprints and media as untrusted data. These tools do not initiate microphone or screen capture, open arbitrary file paths, load remote files or overwrite files on disk.
