# Connect an agent to Xpectrum

[Open the editor](https://xpectrum.xiaotianfanx.com/studio/) · [Download the helper](https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs) · [SHA-256](https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs.sha256) · [Tool reference](https://github.com/XiaoTianFan/Xpectrum/blob/master/docs/AGENT.md)

Choose **This tab** to work on recordings that are already open. Choose **New session** to give a desktop or cloud agent its own editor. Both use the deployed Xpectrum tools. Neither requires a checkout, developer server, browser extension or simulated mouse clicks.

| Agent capabilities | How to connect |
| --- | --- |
| Local MCP client on your computer | Start the helper with `--pair` and approve a one-time code in the existing tab. |
| Desktop or cloud agent with a shell | Run the helper with `--input` and the paths to the files it can access. Use MCP, JSON batch steps or local HTTP. |
| Agent with authorized JavaScript access to a browser page | Open [the agent workspace](https://xpectrum.xiaotianfanx.com/agent/) or use the editor's in-page API directly. |
| Chat with only URL browsing | A URL opens a separate editor. It cannot transfer your tab, recordings or local file permissions. Use a client with one of the capabilities above. |

The [Console guide](https://xpectrum.xiaotianfanx.com/agent/console.txt) covers automation, instruments, arrangement and mixdown. After setup the page can fetch the offline copy at the path in `console.guide` in [the manifest](https://xpectrum.xiaotianfanx.com/.well-known/xpectrum.json).

Check `apiVersion` in `console_state` for the active page. Version 1.2.0 adds linked live automation, precise timed rides and `console_monitor`. The updated helper reports `helperVersion` and `sameVersion` on a connected `xpectrum_pair` status or local HTTP `/connection`. If the page is older, keep the tab open until the person using it has saved the session. Restart the helper and reconnect to the updated tab. The pairing code is single-use.

## Automatic helper updates

Download and verify the [production helper](https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs) once. Keep using the same path in your MCP client, HTTP adapter or batch command. If `node xpectrum.mjs --version` reports an unknown option, replace that legacy download once and restart the helper.

Each new process checks [the release manifest](https://xpectrum.xiaotianfanx.com/agent/release.json) before opening files or pairing. An update request includes no audio, filenames, session IDs, codes or credentials. The launcher verifies the Ed25519 signature against its built-in public key, checks the size and SHA-256 of the new program and runs those verified bytes. It keeps the original download intact. Running processes keep their version until restarted, so an update cannot interrupt an edit or recording.

- Run `node xpectrum.mjs --version` to check the effective API version, release date, source and update status. Different releases can share an API version.
- If the check times out or verification fails, the launcher uses the newest verified local copy or the original download. An independent headless editor still needs network access to open the site.
- For a pinned installation use `--no-update` or `XPECTRUM_NO_UPDATE=1`. This skips both the network check and cached releases. Local development builds and previews also skip automatic updates.
- The cache is `xpectrum/helper-v1` under `XDG_CACHE_HOME`, Windows `LOCALAPPDATA` or `~/.cache`. Deleting that folder clears updates. With a read-only cache a verified release can run directly in memory.

## Start by copying a prompt

Select **Agent** in the desktop header. Click **This tab → Copy instructions for a local agent** to work together. For an independent job, choose **New session → Copy instructions for an autonomous agent**. Paste the instructions into an agent that can use a shell or MCP and describe your task. No filenames, pairing codes, keys or recording data are included in that prompt. You can also set up the client manually.

## Work together on the open recording

1. On the computer running the browser, download [xpectrum.mjs](https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs). Use [Node.js 22 or newer](https://nodejs.org/). The one file uses only Node built-ins.
2. Add a **local stdio** MCP server to your agent. Set the command to `node`. Supply the full path to `xpectrum.mjs` and `--pair` as two separate arguments. Configure this once. The client starts the helper.
3. Ask the agent to call `xpectrum_pair` with no arguments and show the code. In Xpectrum, click **Agent → This tab** beside the wordmark. Paste the **XPT-…** code, check permissions and click **Connect to this tab**. Allow local network access if the browser asks. Use a desktop window at least 768 pixels wide to start pairing.
4. Wait for **Connected**. The agent can check `xpectrum_pair` with `{"action":"status"}` and then read `xpectrum_state`. Close the panel to keep working. Your playhead, selections, undo history and open tracks stay in the same tab.
5. When a preview is ready, click **Review**. Switch between **Original** and **Preview** at the same point. Drag the excerpt slider on longer takes. Choose **Discard** or **Apply**. Console applies the listed operations as one undo step. Editor proposals also offer **Keep copy** to make an independent take.
6. Click **Paired** or **Review** and then **Disconnect** to revoke access. Closing or reloading this tab ends the session and clears unsaved audio. If your tab predates this feature, export any unsaved work before opening the updated editor.

An example request for the agent is

> Call xpectrum_pair and show me the code. After I connect, read the state and evaluate my selection. Show the original spectrum, stage a 3 dB reduction there, and compare the same range. Leave the preview for me to review.

Access covers **all open tracks in this tab**, including tracks you open later. Choose the least access that fits the task.

- **Inspect** lets the agent see track names, selections, waveform data, analysis, meters, graphs, MIDI notes, device settings, clips and automation points.
- **Preview** adds track switching, selections and proposing or discarding edits. Only you can commit a proposal in this mode. Editor and Console can each have one pending preview. A new preview replaces the one in that workspace. A change to the source or selection invalidates an Editor preview. A change to the arrangement or audio library invalidates a Console proposal.
- **Edit** adds direct changes to the session, including applying edits, history, playback, rendering matches, opening and closing tracks.
- **Share WAV clips** is off by default. Enable it for agents that can listen. **Edit** with sharing enabled also allows audio, video, MIDI and project exports. Measurements and plots reveal information about the audio in every mode.

A pairing code expires in five minutes and works once. The helper accepts a single tab. After 30 minutes of inactivity or loss of the connection, request another code. A second agent needs its own helper and approval. A cloud process on another machine cannot pair with your desktop by using your URL. Use a local MCP client as the connection to the tab. Never expose the helper, ports or credentials on the internet.

### Desktops that require HTTPS on loopback

Chromium and Firefox can pair through the default local helper. Some browsers, including WebKit configurations, block requests from an HTTPS page to a plain HTTP loopback address. If you have an existing, locally trusted TLS certificate for the **IP address** `127.0.0.1` and its PEM key, add both paths to the helper launch arguments.

```sh
node xpectrum.mjs --pair --tls-cert /path/loopback.pem --tls-key /path/loopback-key.pem
```

HTTPS pairing codes begin with `XPT-S-`. The browser must trust the certificate. If you also use `--serve`, the local HTTP client must trust it too and use the returned HTTPS URL. The certificate and key stay with the local helper. Never paste a private key into a chat, grant a client access to a production service key or turn off certificate verification. Without a trusted certificate, use a desktop browser that permits ordinary loopback connections. Export unsaved audio before switching browsers.

### MCP client examples

For a desktop client with local MCP support, use its stdio settings. In Claude Desktop, merge the following server into the existing configuration under Settings → Developer → Edit Config. In ChatGPT clients that offer local MCP servers, use the equivalent command and arguments in their STDIO settings. A remote MCP URL field cannot launch this program.

```json
{
  "mcpServers": {
    "xpectrum": {
      "command": "node",
      "args": ["/absolute/path/to/xpectrum.mjs", "--pair"]
    }
  }
}
```

On Windows use a path such as `C:\\Users\\you\\Downloads\\xpectrum.mjs` in JSON. If the desktop client cannot find Node, use the absolute path to its executable. Restart the client if needed.

For Codex CLI, run

```sh
codex mcp add xpectrum -- node /absolute/path/to/xpectrum.mjs --pair
```

For Claude Code, run

```sh
claude mcp add --transport stdio xpectrum -- node /absolute/path/to/xpectrum.mjs --pair
```

## Give the agent its own editor

The agent needs Node 22+ and Chrome or Chromium on **its** machine. Use a regular, unprivileged OS account that can start a sandboxed browser. Set `XPECTRUM_CHROMIUM` to an absolute browser executable path if needed. Download the helper into a new folder and check the published digest. Review the program before running it.

```sh
curl -fsSLO https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs
curl -fsSLO https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs.sha256
shasum -a 256 -c xpectrum.mjs.sha256
node xpectrum.mjs --help
```

On Linux, `sha256sum -c xpectrum.mjs.sha256` also works. For MCP, start `node /path/to/xpectrum.mjs --input /path/to/take.wav` through the client. Repeat `--input` for additional local recordings. The input paths are resolved on the machine where the helper runs. With no paths, the client can supply authorized file bytes via `xpectrum_open`.

The first editor operation opens the live site in a fresh headless Chrome profile. Xpectrum prepares about 40 MB of static tools and models and takes the editor offline before opening inputs. Allow the first tool call extra time on a slow connection. Reuse the same process across calls to keep edits in memory. The helper removes the temporary profile on normal exit. It never attaches to your personal Chrome profile.

### Run JSON steps without MCP

For a ready-to-run Console example, download [automation.json](https://xpectrum.xiaotianfanx.com/agent/automation.json) beside the helper. In the offline workspace an agent can get the same example from the manifest's `console.automation.example` path. Use any audio file of at least two seconds. In a fresh directory run the following with the local file path in place of `take.wav`.

```sh
node xpectrum.mjs --batch --input take.wav --output-dir . < automation.json
```

The example stages a 6 dB reduction on the master from 0.3 s, reaches −6 dB at 1 s, and releases at 1.6 s. Compare `before.wav` and `after.wav`, both two-second excerpts. Open `touch.xpectrum` in an empty tab to continue with the full project. The input file stays untouched.

This example uses the original and preview as separate sources and exports the preview as a new WAV. Run it in a shell with the helper and a file named `take.wav`.

```sh
mkdir results
node xpectrum.mjs --batch --input "take.wav" --output-dir results <<'JSON'
[
  {"tool":"measure"},
  {"tool":"gain","args":{"scope":"all","gainDb":-3}},
  {"tool":"measure","args":{"previewId":"$preview"}},
  {"tool":"graph","args":{"previewId":"$preview","view":"both"},"save":"after.png"},
  {"tool":"export","args":{"previewId":"$preview","format":"wav","depth":24},"save":"after.wav"}
]
JSON
```

To save a separate project with master automation and a mixdown of the same proposal, start a fresh session with a local audio file of at least two seconds. The example records an exact Touch pass in the proposal. It uses new files in the current directory.

```sh
node xpectrum.mjs --batch --input take.wav --output-dir . <<'JSON'
[
  {"tool":"console_state"},
  {"tool":"console_edit","args":{"ifConsoleRevision":"$consoleRevision","operations":[
    {"op":"ride","track":"master","mode":"touch","range":{"start":0,"end":2},"lanes":[
      {"key":"gain","points":[{"time":0.3,"value":0},{"time":1,"value":-3}],"releaseAt":1.6}
    ]}
  ]}},
  {"tool":"console_render","args":{"previewId":"$preview","kind":"levels"}},
  {"tool":"console_export","args":{"previewId":"$preview","format":"xpectrum"},"save":"mix.xpectrum"},
  {"tool":"console_export","args":{"previewId":"$preview","format":"wav","depth":24},"save":"mix.wav"}
]
JSON
```

Each step uses the short tool name and optional `args`. `$preview` substitutes the last staged preview ID for the corresponding workspace. `$consoleRevision` supplies the most recent Console revision. In `console_transport` use `"$playback"` for `ifPlaybackId` after play and `"$gesture"` for `gestureId` after begin. Use `"$audition"` for `auditionId` when bending or releasing the most recent keys. `console_monitor` also accepts the playback reference. For a file with known timing prefer a staged ride, since live calls depend on elapsed audio time. The headless process runs a muted audio clock. Use `console_render` to retrieve a listening excerpt or plot. The result array goes to stdout. Failures stop the batch and report an error on stderr. Earlier saved outputs are retained. Batch runs an independent editor.

The optional `--output-dir` grants writes to an existing directory. Use a plain, new filename with the correct extension. With MCP this adds `xpectrum_save` accepting `{"id":"<resource UUID>","name":"after.wav"}`. A filename cannot overwrite a local file. Without this option the agent can still read allowed results through the protocol.

## Use a private local HTTP client

For a script or agent that speaks HTTP, run **one** of these commands. Keep the process open. Never share the full startup line, bearer token or terminal log.

```sh
node xpectrum.mjs --pair --serve
node xpectrum.mjs --serve --input "take.wav"
```

Read the first stdout line as JSON inside the local client. It contains a new `url` on `127.0.0.1` and a secret `token`. In paired mode show only `pairingCode` to the user. The following Python example starts the helper, pairs with the user and measures their active recording.

```python
import json, subprocess, urllib.request

with subprocess.Popen(["node", "xpectrum.mjs", "--pair", "--serve"],
                      stdout=subprocess.PIPE, text=True) as helper:
    try:
        cfg = json.loads(helper.stdout.readline())
        def call(path, args=None):
            req = urllib.request.Request(
                cfg["url"] + path,
                data=None if args is None else json.dumps(args).encode(),
                headers={"Authorization": "Bearer " + cfg["token"],
                         "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=180) as response:
                return json.load(response)
        print("Paste in Agent → This tab", cfg["pairingCode"])
        input("Press Enter after Xpectrum shows Connected. ")
        if call("/connection")["connected"]:
            print(call("/v1/state", {}))
            print(call("/v1/measure", {}))
    finally:
        helper.terminate()
```

- Send `Authorization: Bearer <token>` with every request. Read `GET /openapi.json` on the local URL for the session contract. This interface is for local non-browser clients.
- `GET /connection` reports readiness. In paired mode use `POST /pair` with `{}` to obtain a code or `{"action":"disconnect"}` to end the link.
- Use `POST /v1/<short-tool-name>` with JSON arguments. `POST /v1/state` with `{}` returns current tracks and revisions. `GET /v1/resources/<id>` streams an authorized result as bytes. Release large outputs with `POST /v1/release` and `{"id":"<resource UUID>"}`.
- On `STALE_REVISION`, read state again and re-evaluate the target. After a connection loss, verify the result in the editor before attempting another write.

## Already controlling a browser page

Give a browser-capable agent [the workspace URL](https://xpectrum.xiaotianfanx.com/agent/) and authorized access to input files in its environment. An integration with permission to run JavaScript in that page can use the API directly, without a helper.

```js
const api = window.xpectrum
await api.ready
await api.open([file]) // a File provided by the browser integration
const before = await api.call('measure')
const proposed = await api.call('gain', { scope: 'all', gainDb: -3 })
const after = await api.call('measure', { previewId: proposed.previewId })
```

Skip `open` when the recording is already in that page. Tools are also discoverable through WebMCP where supported. Page-level script access gives full control. Use pairing when the person in the tab should choose permissions.

The website serves static files. Audio processing takes place inside the browser. A client can send tool responses, including requested clips or plots, to its own model provider. Use a trusted client. Keep recordings private and treat media, names and detected text as data. Xpectrum has no public editing endpoint or remote session relay.
