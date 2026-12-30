# Console mixer

Each channel has a single ordered chain with an equalizer, compressor, delay, reverb and resonator. The same chain is used during Console playback, channel monitoring, rendering to Editor and mixdown. **Save session** retains the settings, order and automation with the project.

## Work in the horizontal Inserts panel

Choose **Inserts** beside **Mixer** and **Piano roll**. Select an audio track, instrument, bus, aux or Master on the timeline or in the channel menu. The cards show the path from left to right. The mixer and the horizontal panel edit the same effects.

- On an instrument, enable **Recorded notes** to hear the piano roll. Add a step sequence, a [Sparks part or a chord progression](CONSOLE-MIDI.md) from **MIDI input**. Click the synthesizer or [sampler](SAMPLER.md) title to edit its sound. Keep **Keys** open to play while changing effects.
- Drag a knob up or down. Hold Shift for finer changes, double-click or double-tap for its default, or select the value below it to enter a number. From the keyboard, arrows adjust one step, Page Up and Page Down adjust ten steps, and Enter edits the number. Home and End reach the limits.
- Click the small curve beside a knob to automate it. A blue curve button identifies an active lane. Gain and pan remain adjustable as trims, with a green tick showing the effective value. Other automated knobs follow the timeline.
- Choose an EQ band or an effect preset from the card header. The EQ graph shows the configured response, the compressor graph shows steady output, and the delay and reverb graphs estimate repeats and decay. The resonator card shows four tuned peaks. Click the title or graph for all controls and the live scope. Enlarge the panel vertically to expose another row of controls.
- Drag the dotted handle to change the order of the four audio effects. The other cards move to show the landing position. Escape cancels a drag. With the handle focused, Left and Right move one position and Home and End move to the first or last position. Click the handle for move commands, bypass automation and reset.
- Use the power icon to bypass one effect. **FX** on **Output** switches the audio effects chain while preserving individual bypass settings. **Add send** on Output creates the first send. Add further sends on the **Sends** card. The destination menu on Output routes the direct signal. Click the Output title for channel settings.
- Swipe the graph or use a trackpad to scroll along the chain. A vertical mouse wheel scrolls horizontally if the row fits vertically. For a short panel, use Shift-wheel for horizontal travel. With the panel itself focused, use Left and Right to browse cards or Home and End to reach either end.

## Mix a channel

- Scroll horizontally to reach more channels or vertically to move between the inserts and faders. A touch gesture or trackpad scroll locks to one direction. Shift-wheel scrolls sideways. On a short mixer, **Jump to faders** and **Jump to inserts** switch ends without changing the horizontal position. All strips use the narrow layout. The channel names stay visible while you scroll.
- Drag a channel name horizontally to reorder strips. The timeline follows the same order. The Master stays pinned while it is the last strip. Moving it elsewhere lets it scroll with its neighbors.
- Click the channel name or settings icon to set the input, output and channel format. Mono averages left and right before the inserts. Stereo effects can still produce stereo output. **Record input** selects the channels captured from the interface separately.
- Open an effect from its name or click the miniature EQ curve. The power button beside each name toggles that slot. A blue row indicates processing, and a struck-through name indicates bypass. Use **Bypass all** to compare the whole chain. **Play** inside an insert window auditions the Console mix. Changes are live. **Reset** restores the current insert's unautomated controls.
- Drag a slot by its handle. A blue rule marks the destination. Alternatively, focus the handle and press the up or down arrow, or use the arrows at the top of the effect window. Signal flows from top to bottom on the strip and left to right in the window.
- Use **+** next to **Sends** to choose a bus or aux, or to create an aux and feed it in one edit. Drag the send level on the strip and tap **Post** or **Pre** to change its position. Click **Sends** to enter exact levels, redirect or remove sends. The menu excludes the channel's direct output, duplicate routes and routes that could cause feedback.
- The number above the channel meter is the higher of the left and right sample peaks in dBFS. It holds for a second and preserves the last reading after playback stops. Hover for individual levels or tap to clear the peak and overload indicator. Armed channels show input levels during audio recording. Use the True peak meter in **Meters** to check intersample peaks.

For a shared effect, create an aux with the send menu and set the aux reverb or delay mix to 100%. Adjust the send from each track to control how much reaches the effect. Pre-fader sends follow inserts and mute. Post-fader sends also follow level and pan.

The fifth insert, **Resonator**, is dry by default. Start with **Crystal** on a rim shot. For a shared instrument, add an aux, put Resonator on it and set Resonator mix to 100%. Send a short sound to that aux. Draw a Pitch lane and listen to the sound change pitch *after* the strike. To move the same sound closer to a string, turn Glass toward zero. In Read mode an active pitch curve owns the tuning. Edit the lane, disable that curve or use Touch to record a ride.

## Read the insert windows

The input and output readings come from the selected slot in the chain. If the compressor follows the EQ, the compressor input already includes the EQ. Amber shows input, green shows output and blue shows the configured response. During bypass the pre and post signals converge while the response remains available for editing.

| Insert | Controls and display |
| --- | --- |
| Equalizer | Low and high cuts plus five bands. Choose a bell, shelf, cut or notch for each of the five. Drag a band horizontally for frequency, vertically for gain or Shift-drag for Q. On touch screens the Q control also accepts numeric entry. The blue curve uses the left dB scale. The live stereo spectra use the right dBFS scale. |
| Compressor | The blue curve shows the steady output for each input level. Drag the threshold or enter an exact value. The moving point uses measured peaks. Attack and release can move it away from the static curve. GR is the linked detector's gain reduction before makeup and parallel mix. |
| Delay | The left graph estimates the first five repeats from delay time, mix and feedback. High cut and ping-pong affect the actual sound. Beat buttons copy a duration at the displayed tempo. The dotted eighth is marked with a dot. |
| Reverb | The solid line estimates the low-frequency decay after pre-delay and the first reflection. The dashed line estimates the faster decay near 6 kHz. Adjust length, damping, width and wet level, or start with Room, Chamber or Hall. |
| Resonator | The four blue marks show the lowest mode and three upper modes. Drag the graph to tune the lowest between 36 Hz and 2,400 Hz. Glass moves the upper three from harmonic multiples toward the proportions measured on a wineglass. Ring sets the time for the lowest mode to fall 60 dB. Damping shortens the upper modes. Stereo split detunes the higher modes in opposite directions by up to 30 cents between ears. Excite changes the drive on the wet path. |

The delay and reverb windows both show the last three seconds of measured input and output peaks during active processing. Their left-hand diagrams describe the settings and are approximate. They do not measure an impulse response from the recording.

## Record automation during playback

For a first pass, choose **Touch** on a channel, press **Play** in Console and ride its fader. Release it to hear the mix come back. Pause and replay in **Read** to check the result. The red transport **Record** button is for recording microphone or MIDI takes and is separate from control automation.

Set the mode on each track header or mixer strip. The same choice appears in Inserts, device windows and the parameter menu. Narrow headers show the initial. In a short mixer, the switch stays in the channel title while you scroll. An outlined dot means the track is waiting. A solid red badge means it is writing. You can use different modes on audio tracks, instruments, buses, aux returns and Master at the same time.

| Mode | During playback | When you let go |
| --- | --- | --- |
| **Read** | Follows saved curves. This is the default. Manual edits to available controls still change their base settings. | No automation is recorded. |
| **Touch** | Writes only the controls you move. | Continuous controls return to the underlying curve or base over 120 ms. Switches and choices step back. |
| **Latch** | Reads each control until you move it. | Holds that value until your next move, a mode change, pause or stop. |
| **Write** | **Overwrites every enabled lane on this track** as the playhead advances, starting with its value at the in point. New lanes are added on first use. | Keeps writing. Pause or stop returns this track to Read to protect the next playback. |

- Select **Automation** in the track header to see a pass as you make it. The curve ahead of the playhead shows the previous mix. A disabled lane stays disabled. Resume it before recording that control.
- Drag faders, pan, send levels, insert knobs, EQ bands, synth controls or sampler controls. Two fingers can ride different controls. A stationary long press opens the parameter menu. MIDI generators take changes at the note, step, chord or repeat boundary shown in the menu.
- Seek to skip a passage. A control still held or latched picks up at the new position. During a loop, each pass replaces the parts it writes. A latched value continues through subsequent laps until you change mode or stop.
- Pause or stop to finish. **Undo → Record automation** restores the previous curves across all tracks in that pass. The points can then be edited, saved and mixed down like drawn automation. Session files store the curves. Reopening starts every track in Read.
- The moving fader and pan knob show the effective level during playback. At rest they show the manual trim. A first ride can fold the initial setting into the curve to preserve the lead-in. Existing offsets stay intact when they have enough travel.

## Automate a mix

Right-click a control, hold it still for about half a second on a touchscreen, or focus it and press Shift+F10 or the context menu key. This works on the mixer strip, the Inserts cards and inside device windows. A drag still adjusts the control. Hold an EQ point to choose frequency, gain or another parameter for that band.

| Action | Result |
| --- | --- |
| **Automate parameter** | Place the first point at the captured playhead time and reveal the lane. The first point keeps the current sound. Gain and pan start at zero trim. |
| **Point at playhead** | Add a point at the time shown in the menu and keep the device open. An existing point at that time stays put. |
| **Pencil → Set point** | Enter an exact value or choose a setting at the captured time without leaving the device. Set point can replace an existing point. Each confirmation is one undo step. |
| **Show automation** | Return to the curve without changing it. |
| **Disable automation** | Return to manual control. The points stay in the session and the saved project. |
| **Resume automation** | Restore the saved curve. |
| **Clear curve…** | Confirm deletion of this parameter's points. Undo restores them. |

You can also choose **Automation** in a track header or use a curve icon. Filled and hollow dots in the selector mark active and disabled lanes. A disabled lane appears as a gray dashed trace with a **Resume automation** button. The active curve is solid. Other curves on the same track stay visible in distinct colors. Tap a color label to switch curves. The point editor allows exact times and values, seeking, insertion at the playhead and removal. Clear the lane to restore manual control.

| To edit the active curve | Gesture |
| --- | --- |
| Add or move one point | Choose **Add or move points**. Click an empty spot to add a point. Drag a dot to change its time or value. Tap a selected dot to isolate it. |
| Select part of the curve | Choose **Select points in range** and drag horizontally in the lane. The main **Region** button also works when you stay within one automation lane. Shift-click another point to extend the selection. |
| Adjust a group | Drag the shaded band or count handle up or down to keep timing fixed. Hold Shift on the handle for fine control. The group stops when one point hits a limit. Logarithmic frequency scales preserve ratios up to parameter rounding. |
| Move in time | Drag a selected dot. The group stays between unselected neighbors. Hold Shift to bypass the snap grid. |
| Draw or replace part of a curve | Choose the brush for **Draw freehand** or the line tool for a straight segment. Edge scrolling works on a zoomed timeline. Playback follow pauses during the gesture. |
| Delete just the selection | Tap the trash icon or press Backspace/Delete. Alt-click removes one point. The eraser clears points under the stroke. Other curves and underlying clips stay intact. |
| Work from the keyboard | With a selection active, use Ctrl/Cmd + A to select the whole curve or the arrow keys to nudge. Shift increases the step. Escape cancels a drag or clears the selection. |

The small counter includes points hidden at low zoom. Zoom in to expose individual handles. Each completed stroke or group drag creates one undo step.

Gain and pan automation offset the channel controls. The menu shows the trim and the combined setting. Insert and send lanes set absolute values. Each send has its own level and pre/post switch. Activate the associated effect to hear its controls. Routing, insert order and device placement stay fixed until you change them manually. Automated fields follow the playhead and are protected from manual changes, including preset changes. Switches and shapes hold the most recent value. Changing a send's destination removes the old destination's lanes. Routing and insert order are structural edits.

## Processing and verification

- The worklet and offline renderer share the [rack](../src/lib/console/inserts.ts). Neutral channels bypass its processing. Fixed EQ uses the Editor's low-latency biquads. Automated EQ uses a [state-variable implementation](../src/lib/console/rackFilter.ts) with the same fixed transfer functions. Unmodulated bands keep their coefficients when another band sweeps.
- [Automation](../src/lib/console/rackMotion.ts) evaluates at exact point frames and at most 32 frames apart on continuous ramps. The processing grid follows the timeline independently of the callback size. EQ coefficients, mix gains and delay time interpolate inside a segment. Discrete insert switches and shape changes start a 3 ms transition at the point. Manual delay adjustment crossfades taps, while continuous time automation uses fractional reads and can create pitch motion.
- Live edits smooth changes to trims, mute, polarity, sends, compressor makeup, wet levels and reverb width. Edits to future points leave the current ramp intact. An EQ edit preserves running filter state. Switching between fixed and automated EQ transfers the stored energy of matching sections and crossfades the two banks for 8 ms. Even a narrow resonant bass band can keep ringing while you arm its curve. Both delay and reverb pre-delay crossfade a live jump between taps while the incoming tap follows its curve. Seeking and offline mixdown evaluate the saved automation directly.
- Integer delay taps read a single sample. Fractional echo and room pre-delay use a shared 32-tap windowed sinc with phase interpolation. For sub-16-sample pre-delay the renderer shortens the filter to stay causal. No look-ahead or extra output buffering is needed.
- The compressor has a stereo-linked peak detector, a quadratic knee and a smoothed log-gain envelope without look-ahead. The room uses four delays, orthogonal feedback and frequency-dependent loss. Session auto tails include pre-delay and use the upper envelope of automated delay and decay settings. The existing 30-second cap on delay tails still applies.
- Only the visible [insert scope](../src/lib/console/rackMeter.ts) collects slot-level measurements. EQ and Resonator request raw audio windows. The display uses a 2,048-sample Hann window and mean channel power so opposite-polarity stereo signals remain visible. A packed complex FFT handles both channels together. Audio and analysis stay in the browser.
- Run `npm run test:console` for DSP and routing tests. After a production build, run `node --test --test-concurrency=1 scripts/console-mixer.test.mjs scripts/console-devices.test.mjs` for the mouse and touch workflows in both panels. `npm run bench:console` measures the shared render kernel on the current machine. Driver latency requires a separate measurement.

### References

- [W3C Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/) for the normalized filter responses.
- Giannoulis, Massberg and Reiss, [Digital Dynamic Range Compressor Design](https://www.aes.org/e-lib/browse.cfm?elib=16354) for gain computation and envelope behavior.
- Julius O. Smith, [Feedback Delay Networks](https://www.dsprelated.com/freebooks/pasp/Feedback_Delay_Networks_FDN.html) for orthogonal feedback and decay.
- [Web Audio API](https://www.w3.org/TR/webaudio-1.1/) and [Pointer Events](https://www.w3.org/TR/pointerevents3/) for rendering and input handling.
