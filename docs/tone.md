# Matching the riff

The supplied DI has identical left and right channels. Its two passes start at about 1.20 and 5.26 seconds. The reference has shorter holds in places and very different waveforms on the left and right. Neither DI pass is the source performance of the record. A sample-by-sample transfer function would mix up performance, amplifier and production choices.

## What the amp does

The reference was recorded through a MESA/Boogie Studio Preamp, with the scoop made on its graphic equaliser. Centish follows that preamp's circuit: the valve stages, tone controls, mode switching and equaliser are taken part by part from a hand-drawn schematic, and the controls are the preamp's own. The [manual](https://mesa-boogie.imgix.net/media/User%20Manuals/StudioPre.pdf) describes how they interact, and the model shows the same interactions: Treble feeds the drive, too much Bass muddies the lead sound, and the equaliser shapes the result after the valves.

I had no preamp to measure, only the recording. A setting is meant to do what it does on the preamp, but the two have not been compared side by side. [What is estimated](#what-is-estimated) lists the guesses.

1. **Input, Gate and Boost.** The input trim feeds an adjustable noise gate before both amp voices, while the input meter keeps reading the signal before attenuation. A full-scale sample stands for 1.5 V at the input jack, about the peak of a hot humbucker played hard. Gate sets the full-open threshold in dBFS after Input (−90 to −20 dB, default −40 dB, with −90 shown as Off); the knee runs from 3/11 of the linear threshold (11.3 dB below it) up to the threshold. Its detector holds peaks across eight 2.5 ms slots (20 ms window) with an 8 ms envelope decay, 0.25 ms gain rise and 6 ms gain fall, all derived from the session rate. Off eases the linear threshold to exact zero through the 6 ms control smoother so moving to or from Off does not step, and the gain and envelope floors still let the amp settle to exact zeros after input stops. Sessions saved before Gate load at −40 dB and use this detector, so dying notes close without low-string wobble and loud stops close sooner while passages above threshold are unchanged. See [the gate design reference](gate.md). Immediately after the shared gate, the signal splits into two independently controlled linear **Input Boost** paths (Off/On, default Off), one per voice at the session rate, without moving the gate threshold or input meter. The Right boost feeds Spread before the delayed second amp. Each side has its own switch, voicing and level. Each offers five voicings (**Neutral**, **T808**, **Super OD**, **AC Boost** and **Treble Boost**, default Neutral) derived from nodal analysis of each circuit at minimum drive with its peak scaled to 0 dB, followed by **Boost Level** (0 to 24 dB in 0.1 dB steps, default 12 dB). Nothing inside the boost clips — the valves after it supply the distortion, and each boost rests with zero cascade work once its off fade finishes. See [the input boost reference](input-boost.md).
2. **Input EQ.** Inside each voice's oversampled loop, after that voice's session-rate boost, the Right path's Spread delay where applicable, and the image filter, before V1A's grid, sits a linear double-precision **Input EQ** (Off/On, default Off). Because it precedes the first valve, it shapes which frequencies drive the distortion and how the amp responds to picking, unlike the five-band graphic equaliser after all valve stages. It combines four sections in series: one trapezoidal state-variable band (**Peaking**, **Low Shelf** or **High Shelf**, 20–20000 Hz, Q 0.1–4, ±12 dB), first-order 6 dB/octave **Low Cut** (20–1000 Hz, 20 Hz Off) and **High Cut** (1000–20000 Hz, 20000 Hz Off), and a first-order **Definition** tilt pivoted at 1 kHz (−10 to +10 in 0.1 steps at 0.6 dB per unit, ±6 dB at the ends). Nothing inside the EQ clips. Running per voice at 4, 8 or 16 times the session rate (from 128 kHz up) keeps the digital filters close to their analog formulas, so the editor's response graph draws the analog curves directly (measured worst-case prewarping error at 128 kHz is about 0.11 dB at 10 kHz and 0.38 dB at 16 kHz for a 5 kHz High Cut, and about 0.40 dB at 16 kHz for a 15 kHz Q 4 peaking boost). Each side has independent settings smoothing and a wet/dry fade over the 6 ms control smoother; at rest each voice clears its EQ history once and runs no filter ticks or coefficient redesigns. While enabled, neutral band, Low Cut and Definition sections skip processing and clear their individual histories on entering neutral, while High Cut keeps its pole warm at Off to avoid a cold-start click, though leaving Off still changes the top end slightly; an all-neutral enabled EQ also passes the signal unchanged. Changing Type eases band Gain to zero before swapping shapes. See [the input EQ reference](input-eq.md).
3. **Valves.** Six triodes: V1A, the Treble, Bass and Middle network, Volume and V1B; in Lead mode Lead Drive, V3A and V3B; then V2A, Lead Master, Master and V2B. In Rhythm mode V1B reaches V2A through 3.32 MΩ instead, as on the schematic. Each triode follows [Koren's 12AX7 fit](https://www.normankoren.com/Audio/Tubemodspice_article.html) with its smoothing simplified. On every sample it is solved against the resistors and capacitors between its plate and the next grid, which are advanced by nodal analysis with the trapezoidal rule, the approach of [Yeh, Abel and Smith](https://ccrma.stanford.edu/~dtyeh/papers/yeh10_taslp.pdf). The tone controls therefore sit before the overdrive. A grid driven positive draws current, which clamps the stage before it and charges its coupling capacitor, so the bias shifts under hard drive and recovers afterwards. The first grid is driven through 20 kΩ, standing for the guitar's pickup.
4. **Graphic equaliser.** The preamp's five resonant bands at 80, 240, 750, 2200 and 6600 Hz, solved together because the sliders share one amplifier and load each other. A slider at the end of its travel gives 10 to 15 dB, depending on the band. The input EQ, valves and equaliser run at 4, 8 or 16 times the session's rate.
5. **Masters.** Lead Master and Master are in the circuit where the preamp has them, between V2A and V2B. Everything after the preamp is kept at the level it was voiced at, and what the two masters say is applied at the end, so they work as volume controls.
6. **Cabinet.** Minimum-phase EQ sections and a steep high-frequency roll-off. The biquad formulas are from the [Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/). The scoop is no longer in here: the amp's own controls make it. See [how the match was made](#how-the-match-was-made). This step, with the leveller and the resonance in the next one, is the built-in cabinet. A [loaded impulse response](impulse-responses.md) takes the place of all of them.
7. **After the cabinet.** Above about 1.2 kHz a leveller evens out the upper harmonics as the chords change. It compresses by a fixed 4:3, so harder drive is not squashed harder, and it lets go over 60 ms, so the picking still shows. A brief low resonance follows the attack. Mild compression and the output trim come last, and a soft ceiling guards the processed signal. Bypass returns the dry signal.
8. **Double** uses a second preamp and cabinet path. Its input has a continuously interpolated offset that drifts between 0.69 and 1.31 times Spread (3–20 ms, 6 ms by default): 9–17 ms at a Spread of 13 ms, the timing the Double measurements below were made with. A new Spread is reached at no more than 20 ms of delay per second, so turning it bends the pitch by at most 2 percent. The input also has small changes in pitch and level, and frequency-dependent phase shifts. A few of its capacitors are 5 or 6 percent off nominal, as two amps would be, and its cabinet is a little leaner in the low mids and brighter. This approach draws on [Sound On Sound’s account of artificial guitar doubling](https://www.soundonsound.com/reviews/tc-electronic-mimiq-doubler) and the [fractional delay description by Julius O. Smith](https://www.dsprelated.com/freebooks/pasp/Delay_Line_Interpolation.html). The timing sequence is deterministic after reset. While Double is off, only the Left amp is heard. The second amp and its EQ sleep, but the independent Right boost continues feeding the delay so its history is ready when Double returns. No sampled guitars, recorded impulse responses or reference playback are inside the amp.

### High-gain sustain

At high Lead Drive the valves can keep generating bright harmonics long after the pick has faded. The bass can also swell as the valves come out of saturation, even with the gate fully open.

Above Lead Drive 5 each voice tracks how much treble remains in the guitar feeding the valves. As the energy above 1.8 kHz falls from 40 to 46 dB below the full signal, two shelving filters gradually soften the output. Below about −36 dBFS RMS, the output also follows some of the guitar's falling level. This can make a long, dark note quieter even with Gate off. The effect increases gradually up to Lead Drive 10 and applies with or without the cabinet. A fresh bright attack brings the full tone back in a few milliseconds.

## How the match was made

The knobs, the equaliser's sliders and the cabinet can all move the same part of the spectrum, so I fitted them in turn. For each of several knob settings, among them the manual's sample settings, I fitted the five sliders and the cabinet's fourteen bell filters together against the average channel power of the reference, using real renders of the supplied DI. Every knob setting could be brought within about 0.4 dB. The tone alone cannot choose between them, so the knobs were chosen by how the sound moves: how far each octave's level swings while the riff is played, how sharply it rises at the pick, and how noise-like the upper harmonics are. Release 0.7.0 used the manual's sample setting for crunch chords, with Bass at 5.5 and a leveller that held the pick band at a constant level. Against the reference its low strings swelled instead of punching, which sounded woolly, and its highs stopped following the picking once the drive went up. A search over Lead Drive, Bass, Volume, Treble, Middle and the leveller's strength showed Bass mattered most: with less bass going into the valves, the low end moves as the reference's does. More Lead Drive only added fizz. I kept the setting that came closest on those measures with the fewest changes, fitted the sliders and the cabinet to it, rounded the sliders to half steps and fitted the cabinet once more on its own.

The defaults are the manual's crunch setting with Bass at 2 and Lead Drive at 5. The sliders make the V shape the recording was known to have: +9.5, −0.5, −8.0, −5.5 and +7.0. What was left for the cabinet is a 75 Hz high-pass, dips near 190 and 350 Hz, a lift of 6 dB near 140 Hz, a crest from 2.3 to 2.9 kHz and the roll-off near 4.7 kHz. The low lift puts back the bottom end that Bass keeps out of the valves. If a bass player fills that range, lower the 80 Hz slider.

This is the best of the settings I tried, not a proven optimum, and it rests on one recording.

## What is estimated

- Several values on the schematic are hard to read. The treble capacitor is taken as 680 pF, for example, and the equaliser's inductors as 1.2 H, 0.94 H, 0.2 H, 35 mH and 18 mH.
- The supply is taken as 300 V at every plate resistor. The schematic only says B+.
- Volume, Treble, Bass, Lead Drive and the masters are given audio tapers, and Middle a linear one.
- The optocouplers that switch modes are 300 Ω lit and 30 MΩ dark.
- Each grid has an estimated 40 to 150 pF of valve and wiring capacitance.
- The triode and its grid current are a generic 12AX7, not a measured valve.
- The equaliser's transistor amplifier is ideal.
- The reverb, the two output valves and the recording-output filters after them, the power supply's sag, and hum and noise are left out.

## Oversampling

Distortion makes harmonics above what the session's rate can carry, and they fold back as tones that do not belong to the note. Running the valves faster pushes that down. The following historical measurements predate the independent Input sets. They were made at 44.1 kHz with Cab off, as the share of the output's power that is not harmonically related to the input:

| Signal | 4x | 8x | 16x |
| --- | ---: | ---: | ---: |
| Low power chord, default settings | −61 dB | −76 dB | −73 dB |
| The same with Volume and Lead Drive at 10 | −49 dB | −57 dB | −72 dB |
| Single tones from 1.2 to 4.3 kHz at half scale | −43 to −37 dB | −65 to −48 dB | −65 to −61 dB |

At the default settings 8x and 16x are both at the floor of this measurement. The difference is in high notes and heavy drive.

The setting multiplies the session's rate, so a 96 kHz session at 8x runs the valves at 768 kHz and costs twice what a 48 kHz session does. Historical timings on the development machine put one voice at 44.1 kHz at about 5, 9 and 17 percent of one processor core at 4x, 8x and 16x, with roughly twice that for Double. Those figures predate the independent Input sets. Changing the setting fades the guitar out of the valves and back in over a few milliseconds, because they restart from idle.

### Cost of independent Input settings

A Windows release comparison of `54c350c` with `2186995` used an Intel Core i9-12900K, Windows 11 Pro build 26200, rustc 1.99.1 / LLVM 23.1.1, 48 kHz, 128-frame blocks and 8x oversampling, with Gate and Cab off. The measurement thread was pinned to logical CPU 0. Seven interleaved paired rounds measured 262,144 frames per condition after warmup. Times include the whole processor and the Rust TestProcessor buffer/copy overhead; startup, builds, warmup and file I/O are excluded. Pre-pass checks found no external heavy workload.

| Condition, equal settings on both sides | Baseline ns/frame | Independent Input ns/frame | Final IQR ns/frame | Paired median change |
| --- | ---: | ---: | ---: | ---: |
| Double off, boosts and EQs off | 1968.12 | 1971.91 | 11.17 | +0.61% |
| Double off, boosts on, EQs off | 2017.22 | 2028.03 | 15.94 | +0.56% |
| Double on, boosts and EQs off | 3910.87 | 3904.20 | 26.81 | −0.24% |
| Double on, boosts off, EQs settled | 4105.20 | 4115.26 | 27.01 | +0.24% |
| Double on, boosts and settled EQs on | 4230.00 | 4238.69 | 22.74 | +0.13% |
| Double on, boosts off, EQs moving identically | 4085.01 | 4103.35 | 32.87 | +0.26% |

Boost On in this table means T808 at 12 dB. Settled EQs use Peaking at 1200 Hz, Q 1.4, +6 dB, Low Cut 120 Hz, High Cut 6500 Hz and Definition 4.5. Paired percentages are medians of the seven per-round percentage changes, not percentages calculated from the table's medians. All observations, including outliers, are retained. Across the eight original equal-settings conditions, paired median changes ranged from −0.24% to +0.98%.

Within the final build, enabling a Right Super OD boost at 9 dB alongside a Left T808 at 12 dB while Double sleeps added a paired median 40.30 ns/frame, with IQR 18.09 and range 15.60–47.83, compared with Left boost alone. Both EQs were off. Maintaining the Right boost and delay has a cost even while its amp sleeps.

The slice-3 reference `29c32c4` already has independent boosts but a shared EQ smoother. With equal moving EQs, its median was 4107.40 ns/frame against the final 4103.35; the paired median change was +0.04%, with a range of −3.11% to +1.56%. That spread does not resolve a whole-plug-in EQ-control increment. A separate release measurement of the existing control-update loop measured a paired median increment of 4.32 ns per session-frame update, with paired range 4.12–4.63. That isolated loop result is not additive to the whole-processor timings.

Separate `EqWork` counters recorded zero ticks or designs for resting and sleeping paths. Equal moving EQs recorded the same work in the baseline, slice 3 and final: 2,097,152 ticks and 16,384 designs of each section per path over 262,144 frames at 8x. Independent settings do not inherently double coefficient work; the original processor already had two EQ filter instances. Different trajectories can change which sections are redesigned on each path.

The most expensive primary case was both boosts and settled EQs on. Its final medians were 2263.65 ns/frame at 4x, 4238.69 at 8x and 8128.03 at 16x at 48 kHz; at 8x they were 4217.20 at 96 kHz and 4218.10 at 192 kHz. Each additional check used seven paired rounds and 128-frame blocks. The different-settings moving/type-transition case was also checked at those settings. These are measurements on this machine, not DAW deadline or other-platform results.

Arithmetic identity was checked separately in the compatibility harness's dev profile, at opt-level 1. All 826 mirrored scenarios, 10,492,950 frames, matched `54c350c` bit for bit on Windows with the same compiler. That result is not a CPU timing.

## Cabinet switch

Cab starts on, including for saved sessions that predate the switch. The matched path contains the 75 Hz high-pass, fitted bell filters, speaker roll-off near 4.7 kHz, level-dependent treble and chord resonance. Both voices use their own cabinet filters.

With Cab off, the signal comes from the amp after the equaliser and the anti-alias filter. A 25 Hz high-pass removes what is below the guitar. A fixed trim of 0.764 keeps the full supplied mono DI within 0.1 dB RMS of the matched path before adding an external IR. Both paths feed the same compression and output protection. The switch uses the existing 6 ms smoothing time constant and keeps the filter histories running across changes.

## Measurements on the calibration clips

The 44.1 kHz renders use the packaged Windows VST3 with the default controls and a 128-frame block size. The comparison uses two 2.08-second windows per file, starting at the DI times above and at 0.41 and 4.40 seconds in the reference. No normalizing, gain matching after rendering, time stretching or pitch correction was applied.

| Audio | RMS, dBFS | Peak, dBFS | L/R correlation | Mean absolute band difference |
| --- | ---: | ---: | ---: | ---: |
| Reference | −20.91 | −7.05 | −0.003 | — |
| Mono | −20.92 | −6.86 | — | 0.37 dB |
| Double | −20.67 | −5.68 | −0.037 | 0.45 dB |

The last column averages absolute differences in 21 one-third-octave bands centered from 62.5 Hz to about 6.35 kHz. The script averages channel powers before comparing bands so stereo cancellation does not affect this measure. It uses Welch spectra with 8,192-sample windows. See [the comparison script](../tools/compare.py).

The amp of release 0.5.0, two clipping stages voiced by ear, measured 0.50 dB in mono and 0.44 dB with Double on the same clips, and release 0.7.0 0.36 and 0.46 dB. The spectrum was already close. The changes since are in how the distortion is made and how it moves, which the script also measures:

| Audio | Level range by octave: 125, 250, 500 Hz, 1, 2, 4 kHz | 2–5 kHz flatness |
| --- | ---: | ---: |
| Reference | 10.6, 9.0, 7.8, 6.0, 4.6, 4.2 dB | 0.270 |
| Mono | 10.3, 8.3, 6.1, 5.8, 4.4, 4.9 dB | 0.267 |
| Mono, release 0.7.0 | 8.0, 7.2, 5.9, 5.7, 4.0, 4.8 dB | 0.266 |

The level range is how far each octave's level, taken every 10 ms, moves between its quietest and loudest tenth while the riff plays; more means the notes stand apart. Each reference channel is its own performance, so they are measured apart and averaged. The flatness is that of 46 ms frames between 2 and 5 kHz: higher is more like noise, or fizz.

These figures describe the clips used to tune the amp. A live guitar with a different pickup, input level or playing style can sound different. Between about 200 and 800 Hz the reference is denser than either amp renders it, and its notes there move more. Double follows one performance, so both sides share the same pick choices and stops. The two-performance preview demonstrates what a second pass adds.

## Verification

The Rust tests check the circuit pieces against their analog responses: a coupling network, the triode's idle point, gain, cutoff and grid clamp, the input EQ across its reference curves, rates, smooth switching and resting behaviour, and the equaliser across its slider positions. They run the whole amp at sample rates from 32 to 192 kHz and cover bypass, every control, both modes, the equaliser's switch, the masters as volume, the cabinet switch, each oversampling setting and a change between them, reset, output bounds, exact silence for silent input and allocation-free processing, including while controls move. Soundor’s tests cover UI interactions, host automation and state recall, in the VST3 host and in Chromium for the web build. Centish Live's own check loads the amp, sets every parameter and recalls a session without an audio device. Pull requests also run pluginval on the packaged VST3.

Reported plugin latency is zero samples. With every control at maximum and a signal far hotter than a guitar, the valves take up to 0.4 seconds to recover after the input stops, so the plugin reports a tail of half a second. At ordinary settings the tail is about a tenth of a second. A strong resonant boost at the very bottom of the range rings on for a few seconds after you stop playing. Actual round-trip latency depends on device buffering and has not been measured.
