# Recording and Console

[Open Xpectrum](https://xpectrum.xiaotianfanx.com/studio/) over HTTPS or run it on localhost. The same tab holds the recording library, arrangement and mixer. Files and recordings stay on your device. **Save session** before leaving the page.

## Start from a template

Choose **Open → New from template**. Select a setup to inspect its inputs, instruments, buses and returns. Name your session, set the tempo for a musical project and choose **Create session**. If the Console already contains work, save it first. You can cancel the replacement without losing your session.

| Template | Starting point |
| --- | --- |
| Vocal production | Lead, panned doubles and harmonies feed a vocal bus alongside a stereo backing track. Use the plate and dotted echo sends for depth. |
| Podcast | Host and guest start on inputs 1 and 2. The remote guest joins them on the dialogue bus. Music and stings have their own fader group. |
| Band tracking | Stereo drums, bass, two guitars, a vocal and stereo keys use inputs 1–8. Rhythm and guitars have separate buses, with a shared room return. |
| Beat lab | Open the drum and bass step sequencers in Inserts. Add electric keys, a lead and your own audio on Chops. |
| Film score | Two chord generators play matching piano and string parts. Cello, brass and the hall return join the score bus. Place a video on Picture guide and mix dialogue separately. |
| Sound design | The glass sampler has a moving pan curve. Try an image or text file on the empty lanes and blend the results with synth, field audio, delay and reverb. |

The last three templates include a loop. Clear **Include editable loop** for an empty arrangement with the same instruments and routing. Templates run locally and leave all recording inputs unarmed. Check your interface and input assignments before recording.

On an empty audio lane, **Open file** places a file at the playhead and keeps that channel’s routing. You can also drag a file onto the lane. **Open → Save session** saves a normal editable project. To reuse your own mixer setup, select **Mixer template only** when saving and use **Open → Open session** to load that file.

## Record a take

1. Choose **Open → Record audio**. **Open another** and the empty Editor's **Open or record** offer the same menu. Use **Open files** for one or more existing recordings.
2. Leave both devices on **System default** or choose your interface. **Check input** requests microphone permission and shows the input level and negotiated format. Some browsers reveal device names only after permission. Use **Test output** at low listening volume to check left and right.
3. For one microphone, select its mono channel. For a stereo pair, select both channels. Auto uses the first one or two channels. Set levels at the interface, leaving headroom for the loudest passage. If the interface provides direct monitoring, leave **Input monitoring** off. For software monitoring, use headphones.
4. Choose **Start recording**, then **Stop and keep**. The recording opens in Editor and appears in Console. **Discard** requires confirmation. If analysis fails after capture, use the recovery download to keep a WAV.

After the first **Start recording** or **Apply settings**, Record starts the next take immediately. Use **Open → Audio I/O** to change the defaults. The settings belong to this tab. If available, session storage keeps them across a page reload. Monitoring comes back off after a reload. Recheck latency when you change hardware. Your browser still controls permission and can ask again.

**Open → Audio I/O** changes the tab's settings without starting a take. Interactive requests low latency. Try Balanced or Playback if the device cannot keep up. The browser controls the actual buffer size, channel count, rate and driver processing. Xpectrum asks for unprocessed input with echo cancellation, noise suppression and automatic gain disabled. It reports processing when the browser exposes it. Audio is held as 32-bit float PCM. This cannot recover clipping at the preamp or converter.

The Console uses one interface input stream and one stereo output pair. The device can expose several input channels. A browser may restrict them to mono or stereo. After testing an output, choose a pair under **Routing and timing** if available. Where output selection is unavailable, use the OS sound settings. Regular playback never requests microphone permission. The Editor plays files at their own sample rate. The Console converts sources to its shared mix rate.

### Check latency and dropouts

After playback or a take, choose **Open → Audio I/O → Routing and timing**. Where the browser supports it, **Last Console playback** or **Last Console recording** shows the average output latency and counts times the device ran out of playback audio. The figures cover that device session, including quick restarts. They describe the speaker or headphone feed. Input interruptions are reported separately when the take ends.

For live playing, start with Interactive, wired headphones and the interface's native sample rate. If you hear gaps, check the underrun count, try Balanced and share effects on an aux. Use direct hardware monitoring with software monitoring off when possible. Changing the overdub correction moves the saved take on the timeline. It cannot reduce the delay in your headphones.

## Overdub and punch

- In **Console**, open a track's settings, choose **Record input** and arm the track with the red dot. Arm several tracks for simultaneous inputs from the same device. In **Audio I/O**, set **Record to** to use armed tracks or a new lane. Choose the red Record button or press R. Each take checks which lanes are armed now.
- Set the playhead or drag a range on the ruler and enable **Punch range** in **Audio I/O**. Keep this on to punch into the current ruler range with Record. **Count-in** follows the session tempo. **Play mix** plays the backing tracks. The click, backing mix and headphone cue stay out of the captured samples.
- **Layer** keeps both clips audible. **Replace recorded interval** cuts only the recorded interval on armed lanes, with adjustable crossfades. Stopping early preserves the rest. Undo restores the old arrangement and keeps the takes in Editor. Use **Add track → Place at playhead** to place one again.
- With monitoring enabled, choose a dry input or monitor armed inputs through their mixer channels when playing the mix. Channel effects, mutes, solos and edited returns affect the latter. The headphone button mutes the input cue mid-take. **Meters** can inspect each raw input without monitoring.
- Keep the page active. A browser or OS can suspend the audio device in the background. The editor, capture and session save use memory proportional to the open audio. Save between takes, especially on small devices.

### Align an interface

**Compensate overdub latency** uses reported latencies when playing the mix. Missing latency values and wireless routes can make that estimate inaccurate. Positive manual offsets advance a take. Negative offsets delay it.

For a measured correction, mute your speakers and disable direct and software monitoring. With phantom power off, connect the indicated line output to a compatible line input. Use line levels. Choose **Check input → Routing and timing → Calibrate with a loopback cable → Measure round trip**. Two quiet probes measure the delay in samples. Unclear or inconsistent returns are rejected. Disconnect the cable before recording. Recheck after changing cables, hardware, driver settings or sample rate. Device choices and calibration stay in this tab.

Calibration follows the reported device, output pair, rate and buffer settings. When the browser reports a different route, overdubs revert to the latency estimate. If you use **System default**, measure again after changing the OS device. Some browsers keep reporting the same default identifier.

## Start an arrangement

Choose **+** at the top of the track list or in the mixer to open **Add tracks**. Pick Audio, Instrument, Bus or Aux to create 1 to 64 channels with an optional name and mono or stereo inputs. You can also [draw the tempo](#draw-the-tempo) or [group existing channels](#organize-tracks). A batch has independent channels and one undo step. An empty audio track is ready to record or receive a clip. You can also start with an empty session and play an instrument without opening a file.

- **Instrument** opens the [piano roll](CONSOLE-INSTRUMENTS.md) with the keys visible. Choose **Synthesizer** or [**Sampler**](SAMPLER.md) when adding tracks. Play the on-screen keyboard or pads, type notes, connect a supported MIDI device or import a MIDI file. Record stores editable MIDI notes. The instrument feeds the same channel strip, effects, sends and mixdown as audio. Choose [**Inserts**](CONSOLE-MIDI.md) to add step sequences, Sparks parts and chord progressions before the instrument. Leave **Keys** on to play while editing inserts or mixing. Switch among **Mixer**, **Piano roll** and **Inserts** from any channel. The roll targets a named instrument when you select an audio channel.
- **Bus** groups channels. Set each source's Output to the bus. **Aux** receives a parallel signal from a send. Both have tracks in the timeline, as does Master. The router excludes feedback paths.
- **Video** opens as a picture lane and a separate extracted audio track. Click the picture lane or its name to show or hide the floating picture. Choosing another video switches the one enabled preview. The picture follows Console playback, seeks and loops, including while checking the mix in Meters. Drag the picture clip or its edges to line up or trim video independently of the sound. Drag the floating viewer to move it and resize it from a corner. The viewer is muted.

## Arrange, select and navigate

Each track has its own view switches. Audio and instruments start in **Arrange**. Choose the curve for **Automation** or the timer for **Time stretch**. To return to Arrange, tap the active switch again or choose the waveform. In a narrow header the track number doubles as the Arrange button. Bus, Aux and Master start with their automation visible. These views stay independent as you switch tracks or move between Editor, Console and Meters.

Drag a **track name** up or down to reorder the timeline. Drag a **channel name** sideways in the mixer for the same result. Follow the blue insertion line and hold near the edge to scroll. With the name focused, use Alt + Up/Down on the timeline or Alt + Left/Right in the mixer. The picture lane moves independently of its soundtrack and has no channel strip. The order affects the display only. Routing, summation order, clip times and recording inputs stay fixed.

Stereo clips show the left waveform above the right. Live stereo recordings follow the same layout. The waveform follows the source channels, so a mono source has a single waveform even when routed to a stereo output.

Each newly opened file gets a clip at zero. Drop a file on a lane to place it there, or drop several files to start separate tracks at the same time. Drag clips between audio lanes, drag their edges to trim, or double-click or double-tap for exact timing, source offset, gain and fades. Trim and split leave the Editor audio intact. An untrimmed end follows the source when an Editor operation changes its length.

| Gesture | Effect |
| --- | --- |
| Pinch along time, height or both axes | Zoom around the fingers and adjust track height |
| Ctrl or Cmd + wheel | Zoom time at the pointer |
| Shift + wheel, including Ctrl + Shift | Adjust track height |
| Drag the vertical divider beside the track names | Resize all headers together. Double-click, double-tap or press Enter on the divider to reset. |
| Drag the bottom edge of a track header | Resize that track. The global height control and vertical zoom scale it in proportion. Double-click, double-tap or press Enter on the edge to return to global height. |
| Focus the bottom edge and use Up/Down | Resize in 8 px steps, or 32 px with Shift. Home and End go to the minimum and maximum. |
| Track height → Reset individual heights | Return all tracks to the current global height. |
| Track height → Fit both axes | Reset zoom and automatic track sizing. Open automation and stretch controls keep enough room to edit. |
| Drag on the ruler | Set the playback range. Drag its edges to refine it. Click to seek. |
| Drag a clip immediately | Reposition the clip. Use **Select multiple clips** or Ctrl/Cmd-click to move a group. |
| Hold still for two seconds on touch, then drag | Select a time region across one or more tracks |
| **Select region** or Alt-drag in Arrange | Draw the same edit region with a mouse |

### Draw the tempo

Choose **Add tracks → Tempo** or **Tempo and metronome → Show tempo track**. Each session has one tempo lane. Hiding it keeps the changes audible. Tap the line to add a point, drag a point to adjust its time and BPM or use the pencil for a continuous curve. The point at zero sets the initial tempo. **Ramp** moves gradually to the next point. **Step** holds the current value until the next point. Use the BPM menu to reset to the initial tempo. Undo restores the previous map.

Switch the ruler to bars to see the beat spacing. Recorded notes, expression, instrument automation, MIDI stretch pins, generated parts, the piano roll, the click and MIDI export follow this map. Clock times for video, markers and the ruler range stay fixed.

The **Delay** note buttons measure the full interval from the playhead, even across a ramp or step. A tap sets the delay in milliseconds. It stays at that value until you adjust it again or automate it.

**Track settings → Tempo follow** controls each audio track. Leave speech, picture sound or free performances on **Off** to preserve seconds. Choose **Music** for sustained sounds, **Rhythm** to protect attacks, or **Tape** to change pitch with speed. Then enter the recording’s **Source BPM**. Clips on that track follow the beat at their starting position. Moving a clip into a new tempo recalculates the warp on drop. Tempo edits use the original audio. Turn follow off to restore the clip’s underlying timing.

When you record on a following track, the new take remembers the tempo you played to, including ramps within the punch range. Playback starts with the take as recorded. Changing the tempo later keeps the performance on those beats. Changing **Source BPM** scales the recorded tempo by the same proportion.

### Organize tracks

Choose **Add tracks → Folder** to group selected tracks while keeping their outputs. **Bus folder** also routes them to a new summing channel. Use that channel for shared processing, inserts and automation. If all members already feed the same destination, the new bus feeds it too. Track sends remain independent.

Use the arrow to fold or unfold the tracks. The folder shows an overview of its parts and the mixer keeps every strip accessible. Drag the folder name to move the group or reorder tracks within it. A track belongs to one folder. Change membership in **Track settings → Folder** or the folder’s **…** menu. Removing a member from a bus folder restores its previous output where available. **Ungroup** keeps the bus and its processing unless you also choose **Remove the summing bus**. Both choices keep the tracks and clips.

### Timeline editing

Individual height ratios and track order are saved in the session. Undo and redo work on both. The size shown beside Track height is the global baseline. Content such as overlapping takes or an open automation lane can require more room.

The edit region and ruler range are independent. **A region contained in one automation lane selects points on its active curve.** Use Arrange for a clip edit on that lane, or drag across several tracks for a multi-track region. Drag the region edges or open its duration to enter exact times. Split at both edges, copy, cut, duplicate or delete the covered audio and MIDI. Paste at the playhead. A single-lane copy can go to another compatible lane. Use **Set playback loop to region** to copy the selection to the ruler explicitly.

Toggle Time/Bars, set tempo, adjust Snap and hold Shift to bypass snapping during a drag. Loop repeats the ruler range or the full mix. Drag the divider or expand either pane. In landscape, clip and region actions, marker, Snap, tempo, zoom and audio I/O share one row from 660 CSS pixels wide. Smaller screens and narrow portrait views retain **More tools**.

Use **Playhead on pause** in the footer to choose **Stay at paused position** (default) or **Return to play start**. Editor and Console share this listening preference in the current browser. The latter returns to the point where the pass began, including after looping. Stop in Console still rewinds.

| Action | Console shortcut |
| --- | --- |
| Play or pause | Space |
| Record, add marker, toggle loop | R, M, L |
| Split at playhead | S or Ctrl/Cmd + E |
| Edit selected clip, clear selection | Enter, Escape |
| Select all, cut, copy, paste, duplicate | Ctrl/Cmd + A, X, C, V, D |
| Delete clips | Delete or Backspace |
| Undo, redo | Ctrl/Cmd + Z, Ctrl/Cmd + Shift + Z |
| Seek to start or end, step | Home, End, Left/Right |
| Zoom, save session | + or −, Ctrl/Cmd + S |

## Mix and automate

To [record automation](CONSOLE-MIXER.md#record-automation-during-playback), choose **Touch**, **Latch** or **Write** on a track, start **Play** and adjust its controls. Pause to finish. Start with **Touch** for a momentary change. **Write** replaces all enabled lanes on the track as playback advances.

Open the [mixer guide](CONSOLE-MIXER.md) for the channel strip, insert windows, meters and sends. Scroll across channels or down to the faders. A gesture locks to one axis. Tap the miniature EQ or an insert name for that processor's controls and live display. Drag a handle to rearrange the processing order. The number over each meter holds its sample peak. The Master fader changes the mix. Footer volume changes the listening level only.

Right-click a control, hold it still on touch, or press Shift+F10 on a focused control. Choose **Automate parameter** to open its curve, or **Point at playhead** to keep working in the device. Use **Disable automation** to hear the manual setting and **Resume automation** to bring the points back. You can also choose **Automation** on the track header. The active parameter has a solid line and editable points. Other automated parameters appear as dashed lines in different colors. Tap a colored label or use the parameter selector to switch the active curve. A dot in the list marks each parameter with data. An empty output lane shows the neutral gain line until you draw a curve.

Use the small tool picker next to the parameter for points, range selection, freehand, straight lines or erase. Each track remembers its own drawing tool during the session. The [automation guide](CONSOLE-MIXER.md#automate-a-mix) covers group moves, selection and shortcuts.

- Gain and pan curves add to the strip settings. Other lanes set absolute values, including mute, solo where available, polarity, send levels and pre/post positions, insert controls, [synth parameters](CONSOLE-INSTRUMENTS.md), [sampler controls](SAMPLER.md) and [MIDI devices](CONSOLE-MIDI.md#automate-a-device). Switches and choices step at the point. Routing destinations, insert order, input assignment and arming are session settings.
- Drag across a lane with **Select points in range**. Drag the shaded band or the count handle vertically to move the group. Drag a selected dot to change time as well. Tap a single dot to isolate it. The trash button deletes just the selected points. The ellipsis by the parameter opens the numeric editor. One continuous gesture is one undo step.
- Switch from Console to **Meters** during playback to check Master or another strip. Select an armed input during recording. Coming from Editor retains the single-file and comparison workflow.
- With Console open, enabled loudness, history, true peak, dynamics and cumulative meters continue measuring in the background. Switching to Meters reveals the accumulated readings. Changing the source starts a new measurement. Use Reset to measure a single pass.

## Match clips and change timing

With two or more audio clips, choose **Match** in Console. Selecting multiple clips first narrows the starting list. Pick a reference, include the clips you want and choose **Time alignment** or **Loudness**.

- **Find matches** searches the audible source intervals. Choose a fixed offset or allow local stretching. Adjust the search limits and choose an alternate match if available. The waveforms show matched passages and stretch pins. Switch **Before** and **After**, listen together or choose one clip. **Align clips** moves matched clips and stores any new pins as a single undoable edit. When a lead-in would precede zero, the matched group moves later to preserve it. Unmatched clips retain their positions.
- **Measure levels** compares integrated LUFS including clip gain, before fades, strip processing and automation. **Match clip gain** changes the selected clip gains. Both workflows keep the source recordings intact.

Choose **Time stretch** on a track and select a clip on that lane. Zoom in for close markers. In **Pins**, tap to add a marker, drag it to retime its surroundings, or drag the last handle to change duration. Double-tap an interior pin to remove it. In **Curve**, use the drawing tools to lengthen passages above the center line or shorten them below it. Open the percentage to choose **Music** for pitch preservation, **Rhythm** for attacks, or **Tape** to change pitch with speed. **Reset stretch** in that same menu removes the timing edit.

Audio clips render from their sources in a worker. MIDI tracks retime the notes and their expression. On a bus, aux or Master choose **Capture mix to stretch** to work from a snapshot of its routed sound. **Return to live routing** reconnects its inputs. The stretched snapshot remains available. The timing maps are saved with the session.

## Edit a bus, aux or Master

Choose the output tab in Editor or the strip's pencil in Console. Xpectrum renders the post-fader signal into an Editor document on demand. An untouched snapshot refreshes when its mix changes. Use any Editor tool, audition it and apply the edit.

The first applied edit feeds that document into the channel in place of the live sum. It starts with a unity strip so the old gain and effects are heard once. The channel keeps its downstream routing. **Use live mix** reconnects the original inputs and settings. **Use edit** recalls the edited audio. Undoing to the original snapshot also restores live routing. **Refresh** replaces a snapshot with the current live mix and asks before discarding edits. Save first if you need both versions. A printed Master plays its own audio until live routing is restored.

## Save and export

**Open → Save session** downloads a local `.xpectrum` project. It includes current audio, edits, output documents, clips, timing, automation and mixer settings. **Open session** reopens it. MIDI notes, sequencer steps, Sparks parts, chord progressions, synthesizer patches, embedded sampler audio and slice maps, picture placement and trim are included. The file excludes video pictures, undo history, permission grants and device IDs. Choose **Relink** on a video lane and select the original movie to restore its picture. It is a snapshot of the current audio, so keep your original media. There is no automatic cloud save.

For a repeating setup, check **Mixer template only**. This saves the named channels, input assignments, armed lanes, live inserts, sends, faders and tempo in a separate `.xpectrum` file. It leaves out recordings, edited returns, clips, MIDI notes, automation, solos, markers and loop ranges. The synthesizer, sampler controls and manual chord settings remain. Sampler audio and slices, progression events and borrowed chord guides are omitted. Sequencer and Sparks devices retain their settings with empty patterns and playback disabled. Open it with **Open session** and check Audio I/O before the next take. A template never requests microphone access. Save the full session separately to keep the audio.

Closing a recording removes its clips. Armed tracks, manually created lanes, buses, aux channels and the Master setup remain available even after closing the last source. Choose **Open → New session** or **Close all** to clear the arrangement and mixer together.

Open [**Mixdown**](CONSOLE-MIXDOWN.md) next to **Open** in the app header to render Master or an individual channel. Choose the time range, processing, channel format, level, sample rate, file format and, where appropriate, bit depth, dither or bit rate. Check the audition before rendering. You can include the enabled video in a single file. A 32-bit float WAV preserves overs. Reduce level before fixed-point export if necessary.

## Implementation and verification

The [session](../src/lib/console/session.ts) references immutable Editor audio. A [routing plan](../src/lib/console/graph.ts) orders strips and converts time to absolute sample frames. The [same mixer](../src/lib/console/render.ts) sums with double precision in an AudioWorklet and an offline worker. The render thread owns punch, count-in and loop boundaries. The [rate converter](../src/lib/console/source.ts) reads the original PCM as needed. Large mixed-rate projects can use a helper worker. The audio thread always has a direct conversion path if the worker falls behind.

Recording reserves a bounded supply of writable pages. The worklet publishes completed frames and the Editor builds spectrogram tiles during the take. Isolated contexts share immutable PCM between Editor, Console and analysis. Other contexts transfer private copies so undo retains its source audio. Stop releases inputs immediately. The playback-only graph can stay suspended for 15 seconds to speed replay, including after fader adjustments.

The [project reader](../src/lib/console/project.ts) validates a versioned header, channel references, routing and the exact PCM length before replacing the session. Run `npm run test:console` for deterministic sample tests. After `npm run build`, run `npm run test:console:browser` with Chromium available. `npm run bench:console` measures DSP time per block on the current CPU. Use `npm run bench:console -- --studio` for 8, 16 and 32 channels with the full insert chain, five simultaneous automation lanes per channel, a bus and a shared reverb send. It times 128-frame blocks at 48 kHz after a warm-up pass. Hardware round-trip latency needs a separate physical measurement.

See the [performance audit](CONSOLE-PERFORMANCE.md) for the comparison with the first Console release, test fixtures and measurement limits.

Design references include the W3C specifications for [capture and tracks](https://www.w3.org/TR/mediacapture-streams/), [Web Audio](https://www.w3.org/TR/webaudio-1.1/) and [output selection](https://www.w3.org/TR/audio-output/), [AudioWorklet design patterns](https://developer.chrome.com/blog/audio-worklet-design-pattern), [render quantum sizing](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process), [Ardour's signal routing](https://manual.ardour.org/signal-routing/) and [Audacity's loopback procedure](https://support.audacityteam.org/troubleshooting/solving-recording-problems/latency-compensation).

The timeline interaction design also draws on [Pointer Events](https://www.w3.org/TR/pointerevents3/) and the Live manual's descriptions of [automation envelopes](https://www.ableton.com/en/live-manual/12/automation-and-editing-envelopes/) and [warp markers](https://www.ableton.com/en/live-manual/12/audio-clips-tempo-and-warping/).
