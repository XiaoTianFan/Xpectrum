# Console mixdown

Open **Mixdown** next to **Open** in the Console header. The dialog combines the mixer, file settings and audition controls. **Render and export** downloads the file in one step. If your browser blocks the download, choose **Download again**. Change the settings to export another version, or choose **Done** to close.

The mix renders locally. Export leaves your clips, automation, faders, Editor documents and undo history unchanged.

## Choose the signal

**Channel** defaults to Master. For a stem, choose an audio channel, instrument, bus or aux return. The file contains that strip’s post-fader signal, including its inserts and incoming routes. Processing farther down the chain stays out of an individual stem. For example, a vocal stem taken before a reverb aux contains the dry vocal. Choose Master to include the return.

- **Read automation** follows the session curves. Turn it off for the current static strip settings.
- **Ignore channel mute and solo** bypasses channel mute and solo switches and their automation for this render. Muted clips stay muted.
- Monitor volume and the metronome stay out of the file. A bus using an edited return in Console keeps that return in the mix.

## Set the time range

| Range | What the file includes |
| --- | --- |
| Entire timeline | The session from zero, including any leading silence |
| Playback range | One pass between the ruler boundaries |
| Edit region | The time boundaries of the region drawn across lanes |
| Selected clips | From the first selected clip’s start to the last selected clip’s end, including gaps |
| Picture span | The chosen movie’s visible interval, with silence if the audio ends early |
| Custom range | Your start and end times in seconds, rounded to the render sample grid |

**Channel** always chooses what you hear. Selecting clips or drawing a region sets the time span. Other audible channels in that span still reach Master. For just one lane, choose it under **Channel**.

Use **Adjust** to convert a fixed span into editable times. A partial range defaults to **Exact range**. The mixer processes earlier material when needed to restore instrument and effect state at the cut. Choose **Automatic** to let sustained notes, delays and reverbs decay, or add a fixed tail of up to 60 seconds. A tail releases the current notes and excludes later notes and clip audio. For stems that should line up at both ends, use the same range and a fixed tail for each export.

## Choose the file

**Render rate** sets the mixer’s processing rate. **Sample rate** sets the file rate. Keep them equal to avoid a second conversion. To deliver several formats from a single mix, leave Render rate fixed and change Sample rate.

| Format | Soundtrack options |
| --- | --- |
| WAV | 16-bit or 24-bit PCM, 32-bit float |
| AIFF | 16-bit, 24-bit or 32-bit integer PCM |
| MP3 | 128–320 kbps at 32, 44.1 or 48 kHz |
| MOV | 16-bit or 24-bit PCM, 32-bit float |
| MP4 | AAC at 44.1 or 48 kHz, up to 320 kbps for stereo or 256 kbps for mono |
| WebM | Opus at 48 kHz, 128–320 kbps |

**Channels** offers stereo, left, right, mono mid `(L + R) / 2` and side `(L − R) / 2`. Choosing a single component writes a mono file. For 16-bit and 24-bit PCM, **Auto** uses triangular dither on the rendered mix. You can also choose high-pass triangular or turn dither off.

**Output level** starts at unity. Apply a fixed gain or normalize to a sample peak in dBFS or a 4× oversampled true peak estimate in dBTP. **Only reduce gain** keeps quiet mixes at their original level. Measurement takes place after channel conversion and resampling. One gain applies to both stereo channels. Normalization preserves dynamics. Dither and lossy encoding can alter the final peaks. Leave headroom when making compressed files. A 32-bit float WAV or MOV preserves samples above 0 dBFS.

## Audition before downloading

**Play audition** loops up to six seconds at the playhead, start or end. If the playhead lies outside the chosen span, the audition starts at the beginning. The first audition renders your mix. The dialog reuses that floating-point audio for further auditions and downloads until you change the mix source or timing.

- **Source** plays the mix after output gain, channel conversion and resampling.
- **Export** plays the rounded PCM or a short encode and decode through the selected lossy codec. Packet boundaries can differ in the full compressed file. Some players include codec padding in the displayed duration. For exact sample counts, choose a PCM format.
- **Difference** isolates PCM rounding and dither. Hold **+40 dB** to monitor the quiet difference with a level limit. Floating-point output needs only one audition signal.

## Include a movie

**Video + audio** uses a linked picture lane and replaces its original soundtrack with your selected mix. Choose **Picture** to switch movies. The default picture span follows the movie’s timeline position and trims. The range and any tail must fit inside that picture. For a saved session, use **Relink original video** on the lane first.

Compatible full pictures can be copied without recompressing the video. Cuts and format changes can require browser video decoding and encoding support. If the browser cannot make the requested movie, choose another container or export the soundtrack as audio.
