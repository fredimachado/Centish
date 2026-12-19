# Matching the riff

The supplied DI has identical left and right channels. Its two passes start at about 1.20 and 5.26 seconds. The reference has shorter holds in places and very different waveforms on the left and right. Neither DI pass is the source performance of the record. A sample-by-sample transfer function would mix up performance, amplifier and production choices.

## What the amp does

The [MESA/Boogie Studio Preamp manual](https://mesa-boogie.imgix.net/media/User%20Manuals/StudioPre.pdf) describes the interaction of drive and treble, the effect of excessive bass on lead sounds and the onboard graphic EQ. Centish takes that as a starting point for moderate drive, bass shaping before clipping and a second EQ after it. The controls are voiced for this recording. Their numbers do not translate to physical preamp settings.

1. The input trim feeds a soft expander. Pre-emphasis reduces bass and lifts the pick band before two asymmetric stages with interstage high-pass filtering. The clipping stages run at four times the host rate.
2. The cabinet uses minimum-phase EQ sections and a steep high-frequency roll-off. I fitted broad curves against the difference between a first amp render and the average channel power of the reference, then adjusted the curves against both phrases. The strongest features are the weight near 110–150 Hz, the hollow midrange and a second crest around 2.5–3.2 kHz. The low resonance accounts for some of the album's bottom end. If a bass player fills that range, reduce Bass. The [Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/) gives the biquad formulas.
3. A level-dependent high band stabilizes the upper harmonics as the chords change. A brief low resonance follows the attack. Bass, Mid, Treble and Presence shape the result before mild compression and the output trim. A soft ceiling guards the processed signal. Bypass returns the dry signal.
4. Double uses a second preamp and cabinet path. Its input has a continuously interpolated 9–17 ms offset, small changes in pitch and level, and frequency-dependent phase shifts. The right cabinet is a little brighter. This approach draws on [Sound On Sound’s account of artificial guitar doubling](https://www.soundonsound.com/reviews/tc-electronic-mimiq-doubler) and the [fractional delay description by Julius O. Smith](https://www.dsprelated.com/freebooks/pasp/Delay_Line_Interpolation.html). The timing sequence is deterministic after reset. No sampled guitars, recorded impulse responses or reference playback are inside the amp.

## Cabinet switch

Cab starts on, including for saved sessions that predate the switch. The matched path contains the 48 Hz high-pass, fitted bell filters, speaker roll-off near 4.7 kHz, level-dependent treble and chord resonance. Both voices use their own cabinet filters.

With Cab off, the signal comes from the oversampled amp after the anti-alias filter. A 25 Hz high-pass removes DC from asymmetric clipping. A fixed trim of 0.1275 keeps the full supplied mono DI within 0.1 dB RMS of the matched path before adding an external IR. Both paths feed the same four tone controls, compression and output protection. The switch uses the existing 6 ms smoothing time constant and keeps the filter histories running across changes.

With Cab on, the updated release produced byte-identical mono and Double WAVs for the supplied DI compared with the original release.

## Measurements on the calibration clips

The 44.1 kHz renders use the packaged Windows VST3 with the default controls and a 128-frame block size. The comparison uses two 2.08-second windows per file, starting at the DI times above and at 0.41 and 4.40 seconds in the reference. No normalizing, gain matching after rendering, time stretching or pitch correction was applied.

| Audio | RMS, dBFS | Peak, dBFS | L/R correlation | Mean absolute band difference |
| --- | ---: | ---: | ---: | ---: |
| Reference | −20.91 | −7.05 | −0.003 | — |
| Mono | −21.06 | −8.57 | — | 0.50 dB |
| Double | −21.07 | −6.56 | −0.023 | 0.44 dB |

The last column averages absolute differences in 21 one-third-octave bands centered from 62.5 Hz to about 6.35 kHz. The script averages channel powers before comparing bands so stereo cancellation does not affect this measure. It uses Welch spectra with 8,192-sample windows. See [the comparison script](../tools/compare.py).

These figures describe the clips used to tune the amp. A live guitar with a different pickup, input level or playing style can sound different. The reference has stronger low transients at the start and end of several chords. Double follows one performance, so both sides share the same pick choices and stops. The two-performance preview demonstrates what a second pass adds.

## Verification

The release passed pluginval 1.0.4 at strictness 10 on Windows x64. The Rust tests cover sample rates from 32 to 192 kHz, bypass, tone controls, reset, output bounds and allocation-free processing. Soundor’s tests cover UI interactions, host automation and state recall. The packaged host played the DI with a dummy audio device and negotiated mono and stereo layouts. Reported plugin latency is zero samples. Actual round-trip latency depends on device buffering and has not been measured.
