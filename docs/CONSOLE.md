# Recording and Console

[Open Xpectrum](https://xpectrum.xiaotianfanx.com/) over HTTPS or run it on localhost. The same tab holds the recording library, arrangement and mixer. Files and recordings stay on your device. **Save session** before leaving the page.

## Record a take

1. Choose **Open → Record audio**. **Open another** and the empty Editor's **Open or record** offer the same menu. Use **Open files** for one or more existing recordings.
2. Leave both devices on **System default** or choose your interface. **Check input** requests microphone permission and shows the input level and negotiated format. Some browsers reveal device names only after permission. Use **Test output** at low listening volume to check left and right.
3. For one microphone, select its mono channel. For a stereo pair, select both channels. Auto uses the first one or two channels. Set levels at the interface, leaving headroom for the loudest passage. If the interface provides direct monitoring, leave **Input monitoring** off. For software monitoring, use headphones.
4. Choose **Start recording**, then **Stop and keep**. The recording opens in Editor and appears in Console. **Discard** requires confirmation. If analysis fails after capture, use the recovery download to keep a WAV.

**Open → Audio I/O** changes the tab's settings without starting a take. Interactive requests low latency. Try Balanced or Playback if the device cannot keep up. The browser controls the actual buffer size, channel count, rate and driver processing. Xpectrum asks for unprocessed input with echo cancellation, noise suppression and automatic gain disabled. It reports processing when the browser exposes it. Audio is held as 32-bit float PCM. This cannot recover clipping at the preamp or converter.

The Console uses one interface input stream and one stereo output pair. The device can expose several input channels. A browser may restrict them to mono or stereo. After testing an output, choose a pair under **Routing and timing** if available. Where output selection is unavailable, use the OS sound settings. Regular playback never requests microphone permission. The Editor plays files at their own sample rate. The Console converts sources to its shared mix rate.

### Check latency and dropouts

After playback or a take, choose **Open → Audio I/O → Routing and timing**. Where the browser supports it, **Last Console playback** or **Last Console recording** shows the average output latency and counts times the device ran out of playback audio. The figures cover that device session, including quick restarts. They describe the speaker or headphone feed. Input interruptions are reported separately when the take ends.

For live playing, start with Interactive, wired headphones and the interface's native sample rate. If you hear gaps, check the underrun count, try Balanced and share effects on an aux. Use direct hardware monitoring with software monitoring off when possible. Changing the overdub correction moves the saved take on the timeline. It cannot reduce the delay in your headphones.

## Overdub and punch

- In **Console**, open a track's settings, choose **Record input** and arm the track with the red dot. Arm several tracks for simultaneous inputs from the same device. Choose the red Record button or press R. **Record to** selects those tracks or a new lane.
- Set the playhead or drag a range on the ruler and enable **Punch range**. **Count-in** follows the session tempo. **Play mix** plays the backing tracks. The click, backing mix and headphone cue stay out of the captured samples.
- **Layer** keeps both clips audible. **Replace recorded interval** cuts only the recorded interval on armed lanes, with adjustable crossfades. Stopping early preserves the rest. Undo restores the old arrangement and keeps the takes in Editor. Use **Add track → Place at playhead** to place one again.
- With monitoring enabled, choose a dry input or monitor armed inputs through their mixer channels when playing the mix. Channel effects, mutes, solos and edited returns affect the latter. The headphone button mutes the input cue mid-take. **Meters** can inspect each raw input without monitoring.
- Keep the page active. A browser or OS can suspend the audio device in the background. The editor, capture and session save use memory proportional to the open audio. Save between takes, especially on small devices.

### Align an interface

**Compensate overdub latency** uses reported latencies when playing the mix. Missing latency values and wireless routes can make that estimate inaccurate. Positive manual offsets advance a take. Negative offsets delay it.

For a measured correction, mute your speakers and disable direct and software monitoring. With phantom power off, connect the indicated line output to a compatible line input. Use line levels. Choose **Check input → Routing and timing → Calibrate with a loopback cable → Measure round trip**. Two quiet probes measure the delay in samples. Unclear or inconsistent returns are rejected. Disconnect the cable before recording. Recheck after changing cables, hardware, driver settings or sample rate. Device choices and calibration stay in this tab.

Calibration follows the reported device, output pair, rate and buffer settings. When the browser reports a different route, overdubs revert to the latency estimate. If you use **System default**, measure again after changing the OS device. Some browsers keep reporting the same default identifier.

## Arrange and mix

Each new file gets a clip at zero. Drop a file on a lane to place it there, or drop several files to start separate tracks at the same time. Drag clips between lanes, drag their edges to trim, or double-click or double-tap for exact timing, source offset, gain and fades. Trim and split leave the Editor audio intact. An untrimmed end follows the source when an Editor operation changes its length.

Use **Select multiple clips** on touch screens, or Ctrl/Cmd-click. Drag a group to preserve its spacing. Click the ruler to seek, drag to set a range, and drag an edge to refine it. Toggle Time/Bars, set tempo, adjust Snap and hold Shift to bypass snapping during a drag. Loop repeats the range or the full mix. Drag the divider or expand either pane. Small screens put additional actions in the overflow menu.

| Action | Console shortcut |
| --- | --- |
| Play or pause | Space |
| Record setup, add marker, toggle loop | R, M, L |
| Split at playhead | S or Ctrl/Cmd + E |
| Edit selected clip, clear selection | Enter, Escape |
| Select all, cut, copy, paste, duplicate | Ctrl/Cmd + A, X, C, V, D |
| Delete clips | Delete or Backspace |
| Undo, redo | Ctrl/Cmd + Z, Ctrl/Cmd + Shift + Z |
| Seek to start or end, step | Home, End, Left/Right |
| Zoom, save session | + or −, Ctrl/Cmd + S |

- **Bus** groups tracks. Choose the bus under each channel's Output. **Aux** receives a parallel feed. Add a send and set its level. Both kinds can feed other returns. The router prevents cycles.
- **Pre-fader** sends follow inserts and mute. **Post-fader** also follows gain and pan. Use a wet-only reverb or delay on an aux for shared effects. Use the sliders icon to adjust the low cut, three EQ bands, stereo-linked compressor, delay and reverb.
- Drag the pan dial or fader. Click the dB value for numeric entry. You can also enter values for inserts, fades and sends. Double-click or double-tap a slider to reset it. M mutes, S solos. Click the meter to clear its overload indicator. The Master fader changes the mix. The footer volume changes listening level only.
- Open channel settings and **Automation** to draw gain or pan changes. Drag points, Alt-click to delete one, or edit the list in settings. The static controls trim these curves. Use **Show output lanes** for bus, aux and Master automation.
- Switch from Console to **Meters** during playback to check Master or another strip. Select an armed input during recording. Coming from Editor retains the single-file and comparison workflow.
- With Console open, enabled loudness, history, true peak, dynamics and cumulative meters continue measuring in the background. Switching to Meters reveals the accumulated readings. Changing the source starts a new measurement. Use Reset to measure a single pass.

## Edit a bus, aux or Master

Choose the output tab in Editor or the strip's pencil in Console. Xpectrum renders the post-fader signal into an Editor document on demand. An untouched snapshot refreshes when its mix changes. Use any Editor tool, audition it and apply the edit.

The first applied edit feeds that document into the channel in place of the live sum. It starts with a unity strip so the old gain and effects are heard once. The channel keeps its downstream routing. **Use live mix** reconnects the original inputs and settings. **Use edit** recalls the edited audio. Undoing to the original snapshot also restores live routing. **Refresh** replaces a snapshot with the current live mix and asks before discarding edits. Save first if you need both versions. A printed Master plays its own audio until live routing is restored.

## Save and export

**Open → Save session** downloads a local `.xpectrum` project. It includes current audio, edits, output documents, clips, timing, automation and mixer settings. **Open session** reopens it. The file excludes video pictures, undo history, permission grants and device IDs. It is a snapshot of the current audio, so keep your original media. There is no automatic cloud save.

For a repeating setup, check **Mixer template only**. This saves the named channels, input assignments, armed lanes, live inserts, sends, faders and tempo in a separate `.xpectrum` file. It leaves out recordings, edited returns, clips, automation, solos, markers and loop ranges. Open it with **Open session** and check Audio I/O before the next take. A template never requests microphone access. Save the full session separately to keep the audio.

Closing a recording removes its clips. Armed tracks, manually created lanes, buses, aux channels and the Master setup remain available even after closing the last source. Choose **Open → New session** or **Close all** to clear the arrangement and mixer together.

Use **Mixdown** to render Master or an individual channel. Select the timeline or ruler range, render rate and effect tail. Current mutes and solos apply. A selected range includes the prior processing history up to its start and ends at its boundary. The export dialog controls format, bit depth and dither. A 32-bit float WAV preserves overs. Reduce level before fixed-point export if necessary.

## Implementation and verification

The [session](../src/lib/console/session.ts) references immutable Editor audio. A [routing plan](../src/lib/console/graph.ts) orders strips and converts time to absolute sample frames. The [same mixer](../src/lib/console/render.ts) sums with double precision in an AudioWorklet and an offline worker. The render thread owns punch, count-in and loop boundaries. The [rate converter](../src/lib/console/source.ts) reads the original PCM as needed. Large mixed-rate projects can use a helper worker. The audio thread always has a direct conversion path if the worker falls behind.

Recording reserves a bounded supply of writable pages. The worklet publishes completed frames and the Editor builds spectrogram tiles during the take. Isolated contexts share immutable PCM between Editor, Console and analysis. Other contexts transfer private copies so undo retains its source audio. Stop releases inputs immediately. The playback-only graph can stay suspended for 15 seconds to speed replay, including after fader adjustments.

The [project reader](../src/lib/console/project.ts) validates a versioned header, channel references, routing and the exact PCM length before replacing the session. Run `npm run test:console` for deterministic sample tests. After `npm run build`, run `npm run test:console:browser` with Chromium available. `npm run bench:console` measures DSP time per block on the current CPU. Hardware round-trip latency needs a separate physical measurement.

See the [performance audit](CONSOLE-PERFORMANCE.md) for the comparison with the first Console release, test fixtures and measurement limits.

Design references include the W3C specifications for [capture and tracks](https://www.w3.org/TR/mediacapture-streams/), [Web Audio](https://www.w3.org/TR/webaudio-1.1/) and [output selection](https://www.w3.org/TR/audio-output/), [AudioWorklet design patterns](https://developer.chrome.com/blog/audio-worklet-design-pattern), [render quantum sizing](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process), [Ardour's signal routing](https://manual.ardour.org/signal-routing/) and [Audacity's loopback procedure](https://support.audacityteam.org/troubleshooting/solving-recording-problems/latency-compensation).
