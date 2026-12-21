# Whole-track processing

Xpectrum has 27 editor tools including EQ. This note covers their signal paths,
quality checks and trade-offs. [Browser performance](PERFORMANCE.md) covers
spectrogram tiles and local spectral edits. [Stem separation](STEM-SEPARATION.md)
covers the models and their distribution.

## Audition and Apply

- A preview reads the original samples of the current edit revision. Adjusting a
  control never feeds the previous preview back into the next pass. This matters
  for limiting, clipping, pitch shifts and repeated changes of wet mix.
- A live EQ, a seekable time transform or a ready set of stems can play while
  the full render runs. Coloration also has a direct path for changing Mix and
  Output after the effects have rendered. The wet layer belongs to the current
  monitor. Above 32 MiB a weak reference lets the browser reclaim it. A cache
  miss runs the processor again.
- Preview and Apply can share both an in-flight render and its spectral
  analysis. Each listener can cancel independently. Only Apply commits audio.
  Listening to the removed signal still saves the **processed** signal.
- A successful worker can be reused for 15 seconds. A failed or abandoned
  render retires its worker. Source revisions identify immutable audio, even
  across A/B switches and undo. Caches store selected measurements, filter
  states or local peak estimates under explicit byte limits. A different
  source or an incompatible setting forces a new calculation.
- Fade and Spectral Repair can send bounded windows with context to the worker.
  De-click, De-clip, De-ess, De-breath, De-plosive, De-wind and the gate can also return
  sparse edits. The renderer tracks sample writes independently of the visual
  overlay. It shares unchanged pages with history and refreshes every
  overlapping analysis frame. Long or fragmented changes use a full render.
- The working format is floating point. An over can survive an edit and be
  corrected later. For a hard delivery limit, run the level pass last, after
  changing sample rate if applicable. Recheck any encoded deliverable.
  Resampling, lossy encoding, playback gain and device processing can all change
  reconstructed peaks.

## Levels and dynamics

**Loudness** measures K-weighted, gated integrated loudness. It tries constant
gain first. If that would exceed the peak limit, it evaluates five linked
timing profiles, searches for suitable drive and penalizes rapid gain changes.
A soft knee and monotone cubic interpolation avoid abrupt gain steps. The
processor measures the rendered samples again and allows a small final
adjustment. The ceiling takes priority. Short, silent or extremely transient
recordings may have no integrated reading or may miss an ambitious target.
The report shows the measured result.

**Normalize** applies a single gain to every channel and preserves the dynamics.
It can use sample peaks or reconstructed peaks. A near-silent input is left
alone to avoid amplifying arithmetic residue.

**Clipper** shapes peaks with a hard or soft knee. With oversampling on, it
processes the nonlinear change at 16× and filters it before adding it back to
the dry signal. This leaves quiet passages intact. The sample-peak mode limits
samples. True-peak mode also checks between them.

Loudness, true-peak Normalize and true-peak Clipper use the same conservative
verification on the final PCM. It includes the example BS.1770 Annex 2
interpolator, the meter filters and five additional 16× grids up to 144 taps.
The implementation checks edges as well as the middle of the recording.
Bounds on local sample magnitude and curvature allow it to skip interpolation
where no phase can exceed the current limit. The result can sit below the
ceiling on a meter using a different reconstruction filter.

**Noise gate** indexes linked peaks, then resolves passage boundaries down to
the sample. Hold, opening and closing ramps, minimum gaps and Trim use these
same boundaries. A quick retrigger keeps the more open of the two ramps.

**Fade** applies the selected curve over each selected time span. Inverting
the selection uses the time complement. A short fade does not require
transferring an entire recording.

**Mixing** in Track mode computes one channel correction per audio revision.
The Left and Right sliders show that correction plus the current trims.
Adaptive mode estimates a slow level imbalance from robust local RMS trends.
It updates every 25 ms, rejects isolated one-sided hits and interpolates gain
smoothly. A sustained one-sided input does not cause runaway compensation.
Channel trims, polarity and mid/side controls share a pass. Delay appends the
tail and keeps the original time origin.

## Cleanup and repair

Use **Listen to removed signal only** to hear what a reduction costs. If
consonants, the body of a note or a transient show up there, ease back on
sensitivity or reduction. Restoration is an estimate. No algorithm can
recover information uniquely once it has been clipped or overwritten.

| Tool | Detection and reconstruction | What can fool it |
| --- | --- | --- |
| De-noise | Estimates a noise floor from low percentiles or a selected profile. Only the chosen samples contribute to learning. A decision-directed spectral gain uses prior clean energy, protects attacks and coordinates stereo reduction. | Sustained music in the learned profile can be attenuated. Start with a short, representative noise-only section. |
| De-hum | Tracks a coherent fundamental and harmonics, refits drifting lines and subtracts the estimated complex tones. Anti-alias filtering keeps high-frequency content from driving the tracker. | A steady musical note exactly on a mains harmonic can be indistinguishable from interference. |
| De-click | Compares local waveform curvature on both sides of a short disturbance. An offset estimate can remove a rectangular pop while retaining audio underneath. Irregular defects use two-sided prediction. | Very sharp percussion can look like damage. Listen to the difference at high sensitivities. |
| De-clip | Locates plateaus and tolerates small dither. Only detected samples are eligible. See the reconstruction details below. | Soft limiting or codec distortion may leave no flat top. A peak that reaches a file edge can lack enough context. |
| De-ess | Uses a zero-phase bandpass, local RMS and persistence across adjacent windows to distinguish sustained sibilance from a brief attack. The linked reduction follows the target in dB with a 0–50 ms attack time constant and separate release. Zero retains the original response. | Cymbals and breath noise can occupy the same band. |
| De-plosive | Measures short low-frequency bursts in a decimated detector, checks for repeating hits, then processes the affected windows. | A single kick drum may resemble a mic bump. |
| De-breath | A [local temporal classifier](../dsp/breath/README.md) identifies likely breaths in context. A cached analysis drives linked fades and edits only inside accepted events. | Quiet singing and fricatives can trigger false detections. Monitor the removed signal before gating. |
| De-wind | Separates infrasonic pressure from broader gusts. Local periodicity and phase coherence protect steady notes while a time-varying low-frequency gain suppresses the rumble. | Wind can overload the microphone. Removing rumble cannot undo the resulting nonlinear distortion. |
| De-reverb | Learns octave decay times and checks a candidate discrete reflection across eight passages and the available channels before attempting a bounded inverse. A regularized delayed complex predictor and linked spectral tail suppression handle the diffuse field. | This works best with a consistent room. A changing space or dense sustained chord can defeat the prediction. |
| Ambience Match | Learns a linked noise spectrum and steady tones from quiet windows in another open recording. Static estimates a stationary background. Dynamic resynthesizes a sequence of local spectra. | It adds a bed to the entire destination. A source with loud interruptions or faint speech can color the generated texture. |
| Spectral Repair | Uses local time bounds, the selected spectral mask and directional context. A short full-band gap can use two-sided prediction. Longer gaps can use nearby cycles, waveform matches or spectral continuation. | Long, unique transients have no reliable substitute. Compare the directions before committing. |

### Learning the room

Opening De-reverb starts a worker scan over up to four eight-second
passages of the current audio revision. A short file is scanned in full.
Selection learns from the time spans the user marks. No fit crosses a gap.
The editor keeps the most recent selection profile and the track profile
with that audio revision. Switching Auto back on restores the track estimate.
Both Auto and Selection process the entire recording.

With an isolated attack, Xpectrum checks for a quiet lead-in, isolates its
tail from later attacks and fits the slope of noise-compensated reverse
integrated energy over a 20 dB drop. Gray strokes show peaks actually
observed around that attack. Otherwise, the learner looks for straight
declines in log energy across overlapping windows of 54–2,300 ms. It
combines the strongest cluster of slopes across octave bands and a
broadband channel. Weak or missing bands fall back toward the common
estimate. There is no attempt to infer the exact room phase from speech.
The teal line shows a relative, modeled decay envelope. A verified echo
gets a separate marker with its delay and level.

The global estimate sets the decay and a protected early interval. A
Gaussian smoother blends the individual estimates on a log-frequency
axis. The same smoothed values feed the plot and the linked tail filter.
An independent check measures predictable delayed energy, discounts
sustained tones and scales both detector sensitivity and tail hold. This
helps prevent a dry voice from driving strong attenuation. Manual uses
one decay time and the previous detector settings. The UI warns about
weak support and can fall back to manual values when a fit fails.

#### Room evaluation

Run `python bench/room-profile.py /path/to/real_rirs_isotropic_noises /path/to/test`
with NumPy, SciPy and the usual Node dependencies. Use the measured
responses from [OpenSLR 28](https://www.openslr.org/28/) and the 455
[LibriTTS-R speech test clips](../dsp/breath/README.md#rebuilding-the-weights).
The script convolves clean speech with the first channel of each response
at 16 kHz. Only the reverberant audio goes to the estimator and renderer.
The independent reference uses a noise-compensated T20 fit in at least
two of the 500, 1,000 and 2,000 Hz octaves. The median absolute error
excludes cases missing either a reference or an estimate.

| Responses | Valid pairs | Median RT60 error | Manual | Auto | Auto improved over manual |
| --- | ---: | ---: | ---: | ---: | ---: |
| AIR, used for development | 105 / 107 | 112 ms | 1.82 dB | 2.33 dB | 100 / 107 |
| RVB2014 and RWCP, additional validation | 139 / 218 | 34 ms | 1.20 dB | 1.36 dB | 162 / 218 |

Manual and Auto show mean reduction of squared error in dB over **all**
cases relative to the untreated input. The target keeps the first 44 ms
of the response, including the direct sound. The score depends on this
choice and does not measure listening preference. Short, dry responses
can have too little late energy for a reliable fit. Faint tails in large
rooms can be underestimated. Manual may perform better on such files.

For CPU timing use `ONLY=De-reverb npm run bench:whole-track -- 20 7`.
One Node 24 run on the development Linux host with stereo 48 kHz audio
took 34 ms to learn the profile, 272 ms for the full Auto path and 96 ms
for a subsequent render, medians of seven runs. These timings exclude
worker startup, copies and drawing. While the worker is warm, a repeat
render can reuse the echo filter and the delayed predictor. Changes to the
source revision, analysis lag or prefilter invalidate the fit. A new
gain envelope, history and output are created for each render.

### Ambience Match

The source scan uses the time extents of selected regions, including disjoint
intervals. It treats each interval as full bandwidth. Use a continuous excerpt
of at least 60 ms, preferably several seconds. A sparse scan over the available
time finds candidates. At most 96 windows and 786,432 samples per channel
reach the worker. It rejects loud subwindows using both channel levels.
A robust estimate from the quieter windows limits isolated spectral outliers.
Stable narrow lines get continuous phase oscillators. The residual uses
new phases with the measured stereo cross spectrum. Frequency-bin power is
integrated onto the destination grid and frequencies beyond Nyquist drop out.

Static uses one common spectrum across all synthesized grains. Dynamic
follows local spectra and blends them with the stationary bed in power.
Randomness changes the probability of jumping between textures. Absolute
sample position and the variation seed fix the sequence through seeks, loops
and Apply. The preview and the final render use the same page reader. The
app uses its editor mix for multichannel input. Only the source and destination
IDs and settings go into parameter history.

To reproduce a field check, run
`node --import tsx bench/ambience.mjs /path/to/ESC-50/audio/*-16.wav`.
The test uses all 40 five-second [ESC-50 wind recordings](https://github.com/karolpiczak/ESC-50).
Each source is scaled to 0.002 RMS, with a −25 dBFS learning threshold,
unity gain and, for Dynamic, 100% movement and 0% randomness. Values below
are medians across recordings. Spectral error is the mean absolute difference
in normalized band levels for 18 log-spaced bands from 35 Hz to 17 kHz,
excluding bands more than 40 dB below the strongest. Variation measures the
standard deviation of 100 ms levels. This check describes background texture
and says little about how well foreground dialogue is excluded.

| Signal | Spectral error | Level change | Variation |
| --- | ---: | ---: | ---: |
| Reference | — | — | 2.06 dB |
| Static | 0.89 dB | −1.92 dB | 0.74 dB |
| Dynamic | 0.32 dB | −0.09 dB | 1.85 dB |

### How peaks and gaps are reconstructed

The short-gap predictor estimates a Burg filter on **separate** stretches
before and after the damaged samples. It solves for the unknowns by
minimizing prediction error with the observed samples held fixed. A
Levinson recursion solves the symmetric Toeplitz system without a dense
matrix. For a clipped peak a small penalty on first differences limits
roughness without pulling a large crest toward zero.

De-clip can instead use a verified, quieter copy from the other channel or
a sinusoidal fit. For bass it measures curvature over a wider sample spacing
and checks that the inferred oscillation continues into the intact audio
on both sides. This rejects a deceptively smooth fragment of a complex note.
The general path starts from the shoulders, then refines short gaps with
two offset sets of overlapping spectral windows. The inverse local power
penalty discourages adding frequencies absent from the surrounding audio.
The output respects the observed polarity and bounds peak growth. Raising
the restoration strength can take peaks over 0 dBFS.

Only the active worker keeps a bounded index and full-strength peak estimates.
Changing strength can replay these estimates. A change of threshold or maximum
width reuses a block only if the detected intervals and stereo guide gains
still match, including the surrounding context.

Two adjacent peaks with complete observations and the same predictor
order can share one SIMD pass. Each lane keeps its own observations and
sums in the same order as the portable code. Partial contexts, a very quiet
prediction residual and unpaired peaks fall back to single fits.

For full-band time selections, **Spectral Repair** can also reconstruct
a steady background. On each side it checks 3,584 samples for changes in
level and spectral shape, narrow tones and recurring patterns. All active
channels must agree that the sound is noise-like. Four measured spectra
supply the texture. The same sequence of phase rotations on each channel
preserves the stereo relationship. A short prediction at either end limits
steps at the joins. This produces repeatable ambience for preview and
Apply. It cannot reproduce the exact random samples that were lost.

## Equalization

**EQ** has a low-latency biquad path and an offline linear-phase FIR path.
The live filters keep state across playback blocks and transition between
settings. The linear-phase path designs a response at a resolution appropriate
to the poles and zeros. Very narrow bass filters can use a second, lower-rate
grid. Double-precision FFT convolution applies the correction. This is
especially useful when Q is high and the filter center is between ordinary
FFT bins. A narrow linear-phase filter can ring before and after a transient.

**Match EQ** combines the editor spectrum with additional low-frequency
measurements from PCM. It compares level-normalized shapes, gives more weight
to reliable frequencies, fits bands one by one and refines them together.
Open files can differ in key, arrangement or instrumentation. Check the
proposed curve before applying it. Spectral matching cannot distinguish
arrangement differences from a change of microphone or EQ.

## Pitch, time and coloration

**Pitch shift** separates the clocks of pitch conversion and time stretching.
For a moving pitch, linear interpolation of semitones gives an exponential
frequency ratio. Integrating that ratio maps samples to the source without
adding timing errors at automation knots. Fixed upward transposition can
move a common part of the conversion before stretching. Larger transforms
can use multiple stages. These cost more than modest changes.

**Time stretch** uses the same map for seeking, preview and the final edit.
The three paths suit different signals.

- **Music** uses a phase vocoder. A second input window one synthesis hop
  earlier estimates the temporal phase advance directly by cross spectrum.
  The estimator integrates phase corrections over time and adjacent supported
  frequencies. It sums channel cross powers, so opposite polarities do not
  cancel the decision. One rotation per frequency preserves the relationship
  between channels. Near DC, a signed quadrature estimate separates the
  overlapping positive and negative lobes. A spectral check followed by a
  waveform check allows phase locking on strongly periodic notes. This
  restraint helps avoid locking an unrelated background voice to the bass.
- **Rhythm** uses waveform-similarity overlap and add (WSOLA). Detected
  transients anchor the output clock. Between anchors, all channels share a
  fractional alignment lag. This reduces doubled attacks. Extreme compression
  still leaves less room for closely spaced hits.
- **Pitch preservation off** uses variable-rate, band-limited sinc
  interpolation. The filter narrows as playback through the source gets
  faster to reject frequencies above the new Nyquist limit. Pitch follows
  speed in this mode.

The preview reader and full renderer share the processing code. A seek
primes overlapping windows on a fixed grid. Sections at unity can pass
through the original samples, with correlated crossfades at joins. Playback
speed remains a separate transport control.

**Coloration** processes the nonlinear change with oversampling chosen for
the curve and drive. Wavefold can reach 64×. Antialias filtering precedes
decimation. A DC blocker acts on the generated change. The formant shifter
moves a smoothed spectral envelope on a nonuniform frequency grid and
compensates frame energy. This can change perceived vowel color while
keeping the same fundamental. The result is still a spectral approximation,
especially on polyphonic material.

## Stereo and stems

**Stereo Image** applies pan before width in both the single-band and
multiband paths. A uniform multiband setting therefore agrees with the basic
control. Complementary splits use forward and reverse filtering with
predicted margins to reduce edge transients. Check mono compatibility after
raising Side, particularly in bass bands.

**Phase** computes a Hilbert quadrature signal with double-precision
convolution and separate boundary treatment at each end. Automatic rotation
compares positive and negative peaks on a 0.1° grid using a support hull.
It checks headroom and energy. Linking channels keeps one rotation across
the stereo pair. Independent settings can change the stereo image.

**Stem separation** retains the existing model weights. Lite samples the
physical band grid at fractional bin positions, smooths spectral evidence
and refines the mid/side estimates. Fast uses confidence-weighted stereo
Wiener filtering. Detail varies the analysis position across overlaps and
uses batched transforms. Common checks keep hard pans and silence intact.
The residual stem completes the mixture. Rebalancing accumulates in double
precision and rounds once to float PCM. The [model notes](STEM-SEPARATION.md)
cover limitations, downloads and resources.

## Listening and emulation

**Streaming Preview** runs a continuous codec round trip in a worker,
then applies the selected playback policy to the decoded audio. The
encoding can be reused when adjusting the loudness controls. **Sound Systems**
and **Mic Emulator** share a second, on-demand worker path for causal
filters, device response, optional nonlinear behavior and loudness matching.
The [listening guide](LISTENING.md) includes the models, implementation,
presets, sources and limits.

## Checking accuracy and preservation

All before/after comparisons use [aa664a3](https://github.com/XiaoTianFan/Xpectrum/commit/aa664a3)
as the baseline. The examples helped guide development. These are engineering
regression checks, with no claim of blind listening scores or performance
on arbitrary masters. A dry excerpt can contain real noise or room sound.
Here "clean" means the exact samples before adding a known defect.

### Repeatable repair checks

Run `npm run bench:restore` for a synthetic signal or supply local audio
files with FFmpeg installed. For example, `npm run bench:restore -- voice.wav
music.wav` tests the first eight seconds of both recordings in mono at
48 kHz. The script adds each type of damage independently and uses the
default settings. Nothing is written back to the recordings.

The first pair of columns measures repair. For each excerpt the score is
10 log₁₀ of the error energy before processing divided by the error energy
after processing. Errors are relative to the original samples over the full
test segment, including undamaged intervals. A gain of 3 dB means about half
the error energy remains. A negative score means the result is farther from
the original than the damaged input.

The second pair measures preservation when the same processor runs on the
clean recording. It compares source energy to the energy of the change.
Higher is better for both checks. The script caps each score at 120 dB so
exactly unchanged audio can be included. The table gives arithmetic means
in dB. Because a selection in Spectral Repair explicitly instructs the
editor to replace that sound, there is no clean detection test for it.

| Processor and injected defect | Repair before | Repair now | Clean before | Clean now |
| --- | ---: | ---: | ---: | ---: |
| De-noise, white hiss | 1.06 | 7.53 | 34.85 | 70.20 |
| De-hum, drifting 50 Hz and harmonics | 8.51 | 10.39 | 21.38 | 72.60 |
| De-click, ticks, steps, short bursts and damped oscillations | 11.40 | 18.21 | 50.76 | 111.59 |
| De-clip, hard clip at the 98th percentile of absolute level | 4.28 | 9.01 | 112.00 | 119.56 |
| De-ess, short noise bursts around 6.5 kHz | 7.13 | 7.80 | 58.31 | 82.38 |
| De-plosive, brief bass bursts | 4.98 | 7.02 | 58.06 | 69.32 |
| De-wind, modulated low-frequency noise | 4.89 | 6.16 | 37.05 | 59.74 |
| De-reverb, one reflection after 3,611 samples | 1.29 | 10.59 | 22.76 | 45.11 |
| Spectral Repair, missing intervals of 2, 8 and 25 ms | 0.25 | 5.29 | — | — |

These results use the standard Ogg examples from the
[librosa example collection](https://github.com/librosa/librosa/blob/main/librosa/util/example_data/index.json).
The nine keys are `libri1`, `libri2`, `libri3`, `vibeace`, `trumpet`, `snare`,
`choice`, `fishin` and `brahms`. The script uses the same random seed per
file. Inputs are scaled to 0.08 RMS, with an additional scale for the
clipping test. Codec and resampling versions can affect the results.

Listen to repairs in context. For instance, on the accelerating snare
example, Spectral Repair scored −1.69 dB. The onset and the precise phase
of the noise missing from a hit are difficult to infer. Filling a gap with
similar noise can increase sample error even when it makes the interruption
less noticeable.

### Further stress tests

- **De-clip** was also tested on 216 variants with known missing peaks.
  The first 63 used three different levels on nine mono recordings and
  12 stereo mixes. Clamping the top 0.5%, 2% and 10% of absolute sample
  levels gave mean improvements of 2.66 dB before and 7.18 dB now. A second
  group of 153 included 22.05, 48 and 96 kHz material and isolated instrument
  parts. The mean went from 4.75 to 9.84 dB. Across both groups 215 results
  improved and one tied.
- **De-reverb** is less effective on diffuse tails than on a discrete echo.
  On the nine examples convolved with a [measured VOiCES room response](https://docs.pytorch.org/audio/stable/tutorials/audio_data_augmentation_tutorial.html),
  mean error reduction went from 0.79 to 1.44 dB. This used room 1, mic 1,
  a 95 Hz high-pass, a tapered 310 ms response and the first 44 ms as
  the target. In a simulated 1.7 s hall the change was 0.72 to 1.02 dB.
- **De-wind** was checked with 17 five-second [ESC-50](https://github.com/karolpiczak/ESC-50)
  wind recordings with appreciable rumble (over 35% of power below 60 Hz).
  We mixed each with all nine examples at equal RMS and again with wind
  12 dB lower. Average error reduction went from 4.38 to 5.68 dB at
  equal RMS and from −2.36 to 4.16 dB with quieter wind. Other sounds
  captured outdoors count as part of the interference too.
- **De-plosive** also checks whether a sharp upper-band attack coincides
  with a similar low-frequency waveform on repeated hits. This helps
  distinguish kicks whose pitch changes from an isolated pressure burst.
  A separate test mixes a mic bump between those hits and checks both
  removal and preservation.
- **De-hum** was set for 30 dB reduction. On 64 synthetic cases covering
  8–192 kHz, opposite channel polarities, a missing fundamental and drift,
  measured attenuation at the interference was 28.19–30.79 dB.

### Background sound

A separate test compared the new ambience path with the same repair
engine with that path disabled. It covered 48 five-second ESC-50 clips
(four per category, including rain, sea waves, vacuum cleaners and
birds), plus the nine examples above. Each gap lasted 20, 75 or 200 ms.
The comparison excluded intervals below −90 dBFS RMS.

The detector used the new path on 83 of 1,413 field-recording gaps and
none of 1,380 music or speech gaps. On those **83** gaps the mean absolute
level error fell from 5.03 to 0.66 dB. Mean absolute one-third-octave
band error fell from 5.20 to 2.13 dB, comparing average power in short
Hann windows with a 45 dB measurement range. Mean absolute sample error
increased from 0.077 to 0.096 on a full-scale range of ±1. The goal in
noise is to retain the perceived background level and spectrum. A quiet
gap can score better than an independent noise realization on a sample
error metric alone.

Additional regression tests check the level, correlation and relative
delay of noise in a multichannel recording. They also verify that a
silent channel stays silent, a steady note under noise and a repeating
buzz bypass noise synthesis, and a compact worker preview gives exactly
the same samples as a full render.

### Level, tone and timing

| Check | Before | Now |
| --- | ---: | ---: |
| Loudness, outputs above −1 dBTP in 48 attempts | 34 | 0 |
| Loudness, largest target error at −14 / −12 / −9 / −7 LUFS, in LU | 0.010 / 0.012 / 0.027 / 0.229 | 0.001 / 0.006 / 0.011 / 0.075 |
| Clipper, non-harmonic energy at 8,030 Hz, relative to harmonics | −17.1 dB | −72.4 dB |
| Saturation, same check at 10,025 Hz | −26.8 dB | −112.9 dB |
| Match EQ, average RMS response shape error | 1.159 dB | 0.203 dB |
| Phase, test signals brought within 1% positive/negative peak balance | 143 of 180 | 162 of 180 |
| Music stretch, largest peak increase at 44.1 / 48 / 96 kHz | 13.27 / 11.88 / 11.53 dB | 0.49 / 0.20 / 0.02 dB |
| Music stretch, mean correlation of 10 ms RMS envelopes at double duration | 0.938 | 0.975 |

- The loudness comparison used 12 stereo music excerpts of 8.5 seconds
  each and four different targets. Both versions were checked with the same
  expanded reconstruction filter bank. The largest measured peaks were
  −0.858 and −1.010 dBTP. This is a check against a set of filters, with
  no guarantee about every possible playback converter. An isolated snare
  at a −9 LUFS target missed by over 3 LU in a separate test.
- On the same 48 renders, FFmpeg 7.1.5's `ebur128=peak=true` meter
  at 44.1 kHz agreed with Xpectrum to within 0.04 LU at its displayed
  precision of 0.1 LU. The largest target error displayed was 0.1 LU.
  It reported no peak above −1 dBTP. A different filter in that version,
  `loudnorm`, reported input loudness up to 0.47 LU away from Xpectrum.
  Its [final buffered frame](https://github.com/FFmpeg/FFmpeg/blob/n7.1.5/libavfilter/af_loudnorm.c#L638-L675)
  goes back through the input meter. Counting the last 2.9 seconds a
  second time in a diagnostic reproduced those readings within 0.05 LU.
  The editor counts each gating block once.
- The alias checks used 48 kHz sine waves, with steady-state measurements
  away from the edges. Hard clipping used a 0.97 amplitude input and
  −6 dBFS ceiling. Soft saturation used a 0.72 amplitude and 18 dB drive.
  These are stressful high notes. They can reveal foldback that a broadband
  music test can mask. The numbers describe these two cases only.
- Match EQ recovered nine known curves from each of eight recordings and
  white noise. Shape error removes constant gain and measures 400 logarithmic
  points from 45 Hz to 16 kHz. The worst of the 81 errors was 2.34 dB.
  Different performances and arrangements are a harder matching problem.
- Phase used synthetic harmonic stacks. Mean absolute RMS change fell
  from 0.061 to 0.004 dB. The stretch peak test used harmonic signals
  from 21 Hz to 3.4 kHz at 50% and 200% duration. The envelope check used
  the nine example recordings. The Rhythm test placed 15 isolated impulses
  at ten ratios from 25% to 400%. All 150 arrived at their intended samples.
  Audio with overlapping attacks can still smear or repeat.

## Processor timings

Run `npm run bench:whole-track -- 20 5` in the project root. The two
arguments specify seconds of input and repetitions. Set `RATE=96000` for a
higher sample rate or use a regular expression like `ONLY='^Stretch'` to
limit the cases. The script checks lengths and finite samples outside the
timer. To compare with the original revision, copy the two benchmark files
to a separate checkout and use that checkout's dependencies.

```sh
old=$(mktemp -d)
git archive aa664a3 | tar -xC "$old"
cp bench/whole-track.mjs bench/restore.mjs "$old/bench/"
(
  cd "$old"
  npm ci
  node --import tsx bench/whole-track.mjs 20 5
  node --import tsx bench/restore.mjs
)
```

This run used Node 24.22.3 on Linux with an AMD EPYC 9V74 and four CPUs
available. The input was 20 seconds of deterministic stereo audio at
48 kHz, with changing tones, percussion, quiet passages, added
hum and noise bursts. De-clip received the same sequence driven into
hard clipping. Both Spectral Repair cases covered 8% of the time axis.
Coloration used all four effects, with multiband saturation.

Times are medians of 15 measurements per case from three fresh processes
per revision. Each process ran the operation once before its five timed
repetitions. Times include the processor's own allocations and computation
with the SIMD kernels available. They exclude reading the file, creating
worker threads, copying input into them, drawing overlays and model
inference. No previous preview result was supplied. The speed ratio is
old time divided by new time. A value below one indicates a slower render.

| Operation | Before (ms) | Now (ms) | Speed ratio |
| --- | ---: | ---: | ---: |
| EQ low latency | 34.8 | 26.1 | 1.33× |
| EQ linear phase | 125.9 | 36.2 | 3.48× |
| Loudness | 222.5 | 105.8 | 2.10× |
| Normalize sample | 3.5 | 3.5 | 1.00× |
| Normalize true | 26.4 | 29.3 | 0.90× |
| Clipper sample | 166.7 | 83.9 | 1.99× |
| Clipper true | 149.8 | 158.7 | 0.94× |
| Noise gate | 5.9 | 5.8 | 1.02× |
| Fade | 31.6 | 15.8 | 2.00× |
| Mixing | 4.1 | 5.7 | 0.72× |
| De-noise | 898.4 | 287.3 | 3.13× |
| De-hum | 186.8 | 128.8 | 1.45× |
| De-click | 73.9 | 18.5 | 3.99× |
| De-clip | 8.9 | 117.3 | 0.08× |
| De-ess | 30.3 | 22.0 | 1.38× |
| De-plosive | 38.0 | 37.5 | 1.01× |
| De-wind | 121.4 | 67.5 | 1.80× |
| De-reverb | 705.3 | 227.9 | 3.09× |
| Spectral Repair | 236.1 | 13.5 | 17.49× |
| Spectral patch | 162.3 | 25.0 | 6.49× |
| Pitch shift | 475.8 | 310.0 | 1.53× |
| Stretch music | 566.0 | 227.2 | 2.49× |
| Stretch rhythm | 67.9 | 63.4 | 1.07× |
| Stretch varispeed | 635.3 | 50.1 | 12.68× |
| Saturation | 157.6 | 99.7 | 1.58× |
| Coloration | 1658.3 | 839.1 | 1.98× |
| Stereo image | 34.0 | 19.9 | 1.71× |
| Phase | 649.1 | 201.7 | 3.22× |
| Stem remix | 44.5 | 16.5 | 2.70× |

These figures describe this material and processor. In particular, the
cost of a detector or a reconstruction can depend heavily on the number
and length of events. Small timing differences can reverse between runs.
For example, the medians of the three processes for true-peak Clipper
ranged from 134 to 264 ms before and from 128 to 163 ms now. Do not
extrapolate these ratios to a mobile device or to the whole application.

- True-peak Normalize and Clipper spend time checking more interpolation
  filters. Sample-only Normalize remains a simple pass. Adaptive Mixing
  spends an extra 1.6 ms here to reject short, one-sided hits.
- De-clip now fits and verifies missing samples. This takes substantially
  longer than the old peak extrapolation on densely clipped material. In a
  separate preview check, a 20-second stereo excerpt of music with the top
  2% of samples clipped took 45 ms for a first repair and 1.2 ms to update
  strength with the peak fits available. The same recording without clipping
  took about 4 ms. These figures exclude copying PCM to a worker.
- Stem remix times refer to changing faders on existing estimates. See
  [stem measurements](STEM-SEPARATION.md) for the independent cost and
  accuracy of the three separation modes. Lite spends extra time refining
  the image. Fast and Detail both finished sooner on average.

### Hearing an edit before the full render

`node --import tsx bench/time-preview.mjs 180` measures an initial read
of 4,096 stereo frames near the middle of three minutes of audio. The
first-read figures are medians of nine new readers. The full renders
are single trials. Pitch used +3 semitones and Music used a 120% duration
with a pin mapping 47% to 54% of the timeline.

| Edit | First read before | First read now | Full before | Full now |
| --- | ---: | ---: | ---: | ---: |
| Pitch shift | 7.23 ms | 7.44 ms | 4.24 s | 2.43 s |
| Music stretch | 8.53 ms | 7.77 ms | 4.56 s | 2.08 s |

The initial read does not measure audible latency. Device buffering, worker
startup, preparing the view and browser scheduling are additional costs.

## Further reading

These sources informed the design and the tests. Xpectrum uses its own
implementations and browser-oriented approximations. The checks above do
not establish certification or equivalence to any other product.

- [ITU-R BS.1770-5](https://www.itu.int/rec/R-REC-BS.1770-5-202311-I/en)
  and [EBU Tech 3341](https://tech.ebu.ch/docs/tech/tech3341.pdf) define
  programme loudness, metering conditions and reconstructed peak measurement.
  [Signalsmith's limiter discussion](https://signalsmith-audio.co.uk/writing/2022/limiter/)
  covers the relationship between peak detection, lookahead and smooth gain.
- The [Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/) gives
  biquad coefficients. Julius O. Smith covers
  [windowed-sinc interpolation](https://www.dsprelated.com/freebooks/pasp/Windowed_Sinc_Interpolation.html),
  [cepstral processing](https://www.dsprelated.com/freebooks/sasp/Minimum_Phase_Causal_Cepstra.html)
  and [modeling tones and noise](https://www.dsprelated.com/freebooks/sasp/Spectral_Modeling_Synthesis.html).
- [Záviška et al.](https://arxiv.org/abs/2007.07663) compare declipping
  methods and discuss autoregressive reconstruction and evaluation.
  [RFC 6716 §4.4](https://www.rfc-editor.org/rfc/rfc6716#section-4.4)
  discusses packet loss concealment. The
  [NARA-WPE paper](https://groups.uni-paderborn.de/nt/pubs/2018/ITG_2018_Drude_Paper.pdf)
  describes weighted prediction error for dereverberation.
  [Erkelens and Heusdens](https://www.isca-archive.org/interspeech_2011/erkelens11_interspeech.html)
  discuss frequency-dependent late decay. [Xiao et al.](https://www.isca-archive.org/interspeech_2015/xiao15c_interspeech.html)
  discuss estimating reverberation from distributions of decay rates.
- [Driedger and Müller](https://www.audiolabs-erlangen.de/content/resources/MIR/TSMtoolbox/2014_DriedgerMueller_TSM-Toolbox_DAFX.pdf)
  explain time-scale modification, including WSOLA.
  [Průša and Holighaus](https://arxiv.org/abs/2202.07382) discuss
  phase propagation in phase vocoders. The earlier Xpectrum implementation
  used [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch).
- [Open-Unmix](https://github.com/sigsep/open-unmix-pytorch/blob/master/openunmix/filtering.py)
  illustrates multichannel Wiener filtering.
  [Wisdom et al.](https://arxiv.org/abs/1811.08521) explain mixture
  consistency in source separation.
