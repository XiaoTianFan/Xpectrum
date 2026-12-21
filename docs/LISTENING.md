# Listening and emulation

Open an audio or video file, then go to **Editor → Edit → Whole track**. Each
tool renders locally. **Preview** toggles the processed sound against the
original. **Apply edit** writes the full processed mix into the focused track
and keeps an undo point. The transport's per-track listening gain is separate.
For reliable comparisons first reset it to 0 dB. Nothing is submitted to a
streaming service.

## Streaming Preview

Start from a service and quality tier or choose Custom. All values can be
changed independently within the codec's valid range. The spectrum compares
the original, decoded audio and their difference before playback
normalization. Tap a legend entry to isolate lines and drag across the plot
to read a band. **Listen to codec difference only** monitors original minus
decoded, including any sample-rate and bit-depth conversion. This audition
does not change the file written by Apply. A difference can be caused by
phase, timing and noise redistribution, so its level alone is a poor measure
of perceived quality.

The visible LUFS and reconstructed peak figures are measured on this
recording. Measure the input with the editor's gated [BS.1770 meter](https://www.itu.int/rec/R-REC-BS.1770),
use the input as the playback metadata reference, apply the gain to the
decoded audio, then measure the actual output. A quiet or sub-gate recording
without a finite integrated reading gets 0 dB gain. The modes are

* **Off** preserves the decoded playback level.
* **Turn down only** caps positive gain at 0 dB.
* **Match with headroom** limits a boost to the available input true-peak
  headroom. For example a −20 LUFS track peaking at −5 dBTP gains 4 dB for
  Spotify Normal. An already-hot master is still eligible for attenuation.
  The boost ceiling constrains metadata gain. Codec overs can exceed it.
* **Match with limiter** uses the full level request then a stereo-linked
  sample limiter with 5 ms lookahead and 100 ms exponential decay. A
  sample ceiling can still have intersample peaks. Use the true-peak clipper
  or Loudness tool for a verified dBTP delivery ceiling.

### What the presets represent

This is a dated set of *listening scenarios*, reviewed December 2026. A
service can switch stream quality, use album metadata or change its app.
Where a published setting ends, the descriptions below identify the
assumption. The list covers stereo music, video and podcasts. Spatial
formats, adaptive switching, client EQ, Bluetooth recompression, account
preferences and venue-specific processing are outside these scenarios.
Unknown normalization defaults to Off. A publishing or source preset
simulates only the indicated stage of the chain.

The primary sources for the individual services are below. Where a service
does not publish a fixed loudness value, the playback estimates follow the
[MeterPlugs comparison](https://www.meterplugs.com/blog/streaming-loudness.html).
See also [iZotope's streaming notes](https://www.izotope.com/en/learn/mastering-for-streaming-platforms.html).
These figures are not mastering requirements. The reference level for
YouTube Music is especially client-dependent. Treat −7 as a test setting.
Change the level or disable normalization to check other clients.

| Service | Listening scenarios and evidence |
| --- | --- |
| Spotify | [Normal −14, Quiet −19, Loud −11, web normalization off](https://support.spotify.com/us/artists/article/loudness-normalization/). [App tiers ~96/160/320, web AAC 128/256 and lossless up to 24-bit 44.1 kHz](https://support.spotify.com/us/article/audio-quality/). Vorbis at 44.1 kHz is a representative [client implementation](https://github.com/librespot-org/librespot/blob/dev/playback/src/player.rs). Loud approximates the published sample limiter. |
| Apple Music | [Digital Masters](https://www.apple.com/apple-music/apple-digital-masters/docs/apple-digital-masters.pdf) and [lossless tiers](https://support.apple.com/en-us/118295). AAC-LC 256 at 44.1 kHz or ALAC precision from CD to 24/192. [Sound Check](https://support.apple.com/en-us/109331) uses an estimated stereo −16 with guarded boosts, or Off. The encoder is independent of Apple's proprietary implementation. |
| YouTube | Estimated down-only −14. [Observed video formats](https://github.com/fent/node-ytdl-core/blob/master/lib/formats.js) include Opus and AAC. 160, 128 and a low-bandwidth 64 kb/s scenario are nominal. [Stable Volume](https://support.google.com/youtube/answer/14106294?hl=en) is separate. [Stereo live publishing](https://support.google.com/youtube/answer/2853702?hl=en) uses 128 kb/s, 44.1 kHz. |
| TikTok | [Media transfer](https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide) and [in-feed specifications](https://ads.tiktok.com/help/article/tiktok-auction-in-feed-ads?lang=en) cover submission. AAC 128/48 or 64/44.1 are illustrative stress tests. A fixed delivery codec, bitrate and playback target were not verified. |
| NetEase Cloud Music | [Observed quality identifiers](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/neteasemusic.py) support representative 128 MP3/AAC, 192/320 MP3 and lossless scenarios. Availability depends on track and account. |
| Bilibili | [DASH audio tier identifiers](https://pypi.org/project/bilibili-api-python/17.3.0/) in video.py include 30216, 30232 and 30280 (64, 132 and 192 kb/s) and Hi-Res. See also [FLAC stream handling](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/bilibili.py). AAC at 48 kHz and 24/96 lossless are examples. |
| QQ Music | [Service](https://apps.apple.com/cn/app/id414603431) and [observed stereo format mappings](https://github.com/jsososo/QQMusicApi/blob/master/routes/song.js). MP3 128/320 and a CD-resolution lossless case. |
| KuGou Music | [Service](https://apps.apple.com/cn/app/id472208016) and [documented client quality choices](https://github.com/MakcRe/KuGouMusicApi/blob/main/docs/README.md). MP3 128/320 and representative CD-resolution FLAC. |
| YouTube Music | [Published AAC/Opus bitrate upper bounds](https://support.google.com/youtubemusic/answer/9076559?hl=en) of 48, 128 and 256 kb/s. Down-only estimate described above. |
| SoundCloud | [Standard 160 and HQ 256 AAC](https://help.soundcloud.com/hc/en-us/articles/360051838074-High-Quality-streaming), example rate 44.1 kHz. |
| TIDAL | [CD and HiRes FLAC up to 24/192](https://tidal.com/sound-quality) and a low-tier AAC example. Down-only −14 approximates an album containing just this track. |
| Amazon Music | [HD and Ultra HD](https://press.aboutamazon.com/2019/9/amazon-music-introduces-highest-quality-audio-for-streaming-with-amazon-music-hd) CD and upper-limit Hi-Res cases. Down-only −14 estimate. |
| Deezer | [HiFi limits](https://apps.apple.com/us/app/id292738169), CD and MP3 320 examples. Down-only −15 estimate. |
| Qobuz | [Quality tiers](https://www.qobuz.com/us-en/audio-quality) including 320 MP3, CD and Hi-Res. |
| Apple Podcasts | [Stereo AAC guidance and Sound Check metadata](https://podcasters.apple.com/support/893-audio-requirements). 128 at 44.1 and 256 at 48 kHz, −16 reference, −1 peak headroom. |
| Pandora | [High mobile MP3 192](https://www.pcmag.com/reviews/pandora), [legacy MP3 128](https://github.com/pithos/pithos/blob/master/pithos/pandora/pandora.py). Estimated −14. Lower AAC+ tiers use another profile and are excluded. |
| Bandcamp | MP3 128 in the public web preview metadata of [two](https://relapsealumni.bandcamp.com/track/hail-to-fire) [examples](https://diskotopia.bandcamp.com/track/safehouse). Purchased downloads are separate. |
| Instagram Reels | [Meta publishing specification](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media/) for Reel audio. AAC 128 with rate up to 48 kHz. |
| Twitch | Live AAC 160 at 48 kHz is an example source stream. The second case uses the [OBS service configuration](https://github.com/obsproject/obs-studio/blob/master/plugins/rtmp-services/data/services.json) ceiling of 320. |
| Vimeo | [Vimeo upload recommendation](https://help.vimeo.com/hc/en-us/articles/12426043233169-Video-and-audio-compression-guidelines) for 320 AAC-LC at 48 kHz. |

### How the render works

The worker converts to the delivery rate with a normalized, symmetric
Blackman-Harris windowed sinc bank. It preserves rational positions across
page boundaries. For unusual rate ratios the bank interpolates filter
coefficients to bound memory. The return trip restores the editor rate,
channel count and exact sample count, including odd tails. This keeps edits,
selections and video aligned. Higher delivery sample rates cannot add detail
to an existing source.

* AAC-LC, Vorbis, Opus and MP3 use actual continuous encoder/decoder
  pairs, with priming removed and final packets drained. A high stereo
  bitrate can require dual mono on mono input. Bitrates are requests.
  The report measures audio payload including frame padding, without
  network, metadata or container overhead. See the [codec build](../dsp/listening/README.md).
* Integer FLAC and ALAC reproduce their integer PCM codes exactly. Round
  and saturate to the selected codes without introducing dither or creating
  an unnecessary lossless container. Float PCM can carry overs. If the
  source precision already fits and its rate is unchanged, the difference
  should null. The graph shows power from up to 96 representative Hann
  windows, summed over log bands and averaged across channels. LUFS and
  peak metering scan the entire file.
* The encoding cache is keyed by the source audio revision and encoding
  parameters. The preview and Apply can share in-flight work. Changing
  playback gain reuses the codec result. On long files at 1×, a transport
  with at least two seconds of completed decoded audio ahead can start
  monitoring while the remainder renders. A loop, time alignment, changed
  speed or lookahead limiter waits for the complete result.
* Apply writes decoded PCM plus simulated playback gain. Export a
  32-bit float WAV to keep it without another lossy generation. Exporting
  a lossy format afterwards deliberately adds a second encode.

## Sound Systems

Pick a family and a system. **Listening through** is optional compensation for
the headphones on your ears. Use **Flat reference** to audition on neutral
monitors or print the effect for other people. **Apply edit** includes any
monitor correction you select. Enable binaural speakers for headphones and
turn them off when listening over actual speakers. For a level-controlled
comparison use **Match input loudness**, then adjust the final trim if needed.
The output can exceed digital full scale and remains floating point.

### What is measured

* 36 headphone profiles use [AutoEq](https://github.com/jaakkopasanen/AutoEq/tree/7ae0f56d53074872b028649617a22bbb4232feb7/results)
  measurement-minus-target data. The sign matters. A positive deviation
  adds that coloration. Each profile is centered across 400–1,400 Hz,
  smoothed on a log scale and tapered above 10 kHz where placement
  uncertainty is large. The [profile manifest and generator](../dsp/listening/headphones.py)
  gives the reference behind each listening name, including the original
  lab and fixture. Different fixtures, ear shapes, seals, adaptive DSP and
  wireless modes limit the accuracy of a comparison.
* [Bill Gardner and Keith Martin's KEMAR measurements](https://sound.media.mit.edu/resources/KEMAR.html)
  from the MIT Media Lab provide interaural timing and level differences
  for the horizontal plane from 5° to 60°. The
  [generator](../dsp/listening/spatial.py) reads the diffuse-field responses.
  Only the differences between ears contribute to the model. A symmetric
  two-speaker matrix, a fractional delay and frequency-dependent head
  shadow give crossfeed on stereo material. The matrix diagonalizes in
  mid/side, so it takes two convolutions. This is one listener geometry.
* Pocket stereo, Orbit Ultra and Prism P use broad tonal landmarks from
  the [DXOMARK phone playback comparison](https://www.dxomark.com/apple-iphone-15-pro-max-audio-test/).
  Nordic 3 and 5 use the low-frequency limits in the
  [8010A](https://www.genelec.com/8010a) and
  [8030C](https://www.genelec.com/8030c) specifications.
  The [NS-10 measurements](https://www.soundonsound.com/reviews/yamaha-ns10-story)
  informed the sealed two-way response. The rest of these curves, their
  dynamics, cars, toy and other enclosures are design approximations.

### What is synthesized

* The tone graph shows the filter in dB, before room reflections, speaker
  geometry and output trim. A smooth bounded inverse corrects for the
  listening headphones, and **Restore limit** restricts boosts where
  they have little response. Identical source and target curves cancel.
  Log-frequency shape-preserving interpolation and a minimum-phase FIR
  implement the correction at the file's sample rate. A causal
  overlap-add convolution avoids symmetric pre-ringing.
* Pressure on small drivers is modeled with linked level detection and
  extra weight on bass excursion. The character stage processes the
  nonlinear residual with oversampling. The direct path retains its
  original bandwidth. The level plot shows a steady-state approximation.
  The green timeline trace shows the actual dynamic gain reduction.
* Reflections start with discrete early paths, followed by an eight-line
  orthogonal [feedback delay network](https://www.dsprelated.com/freebooks/pasp/Feedback_Delay_Networks_FDN.html).
  Its damping shortens high-frequency decay. RT60 describes mid-band
  decay. Presets from cabins to the hall are synthetic spaces. The track
  keeps its original channel count and length, including at the end of
  a reverb tail.
* Wired telephone applies an 8 kHz [G.711 μ-law](https://www.itu.int/rec/T-REC-G.711/en)
  round trip and a [narrow speech band](https://www.itu.int/rec/T-REC-P.310).
  FM uses the audio-band limit in [BS.450](https://www.itu.int/rec/R-REC-BS.450).
  The [tape effects](https://www.soundonsound.com/techniques/analogue-warmth)
  combine a head bump, saturation and a shared, repeatable capstan time
  variation rendered with a band-limited interpolator. Radio and tape
  models are creative simulations.

Rebuild the two measured data tables with Python 3 by running
`python dsp/listening/headphones.py` and `python dsp/listening/spatial.py`
from the repository root. The production app uses the bundled data offline.
See [attributions](../public/third-party-notices.txt).
