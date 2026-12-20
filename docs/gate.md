# Gate: design and reference numbers

## Sustain and retriggering

The original design below covers individual notes. On a sustained chord, the strings can beat slowly enough that even the 20 ms peak window follows their swells. The expander then makes those swells louder.

Once a note reaches the threshold, the gate uses a 30 ms release inside the knee and holds the gain against small rises. It opens normally at the threshold. A softer pick can also retrigger it when the peak exceeds both 1.5 times the input level corresponding to the held gain and 1.25 times the 12 ms average of recent peaks. This second check keeps a slowly returning chord from triggering a new attack. A very soft new note can therefore stay attenuated during a fade. Lower Gate if you want those notes to pass.

A recent peak below half the bottom of the knee restores the 6 ms release for mutes. The gate remembers that the chord was fading through short gaps. Half a second below the knee or a move of the Gate knob clears that history. The 0.25 ms attack, Off setting and static gain curve are unchanged.

## Original design

This is the reference for adding a noise gate control to Centish. It holds the detector, the gain curve, the timing and the numbers a test can check. Researched on 2026-12-20.

## What the feature is

One knob beside Input that sets how loud the guitar must be for the amp to hear it. Below that level the gate turns the guitar down to nothing, so hum and hiss do not reach the valves between phrases.

| Parameter | Kind | Range | Default |
| --- | --- | --- | --- |
| Gate | dB | −90 to −20, step 0.1, with −90 shown as Off | −40 |

A light by the knob shows whether the gate is open.

Before this feature, `PluginProcessor::frame` ran a soft expander with a fixed threshold and no knob. This design replaced that fixed expander with an adjustable threshold control and a steadier peak-window detector.

The single knob follows an existing amp modeller's gate. See [what is known of the reference](#what-is-known-of-the-reference). Its timing is not published, so every number here is either from the pre-#12 expander or a design choice.

## What Centish did before #12

In `lib/src/processor.rs` before #12:

```rust
let input = (left + right) * 0.5 * c.input;
self.envelope = input.abs().max(self.envelope * self.decay);
let open = ((self.envelope - 0.003) / 0.008).clamp(0., 1.);
self.gate += (open - self.gate) * if open > self.gate { self.rise } else { self.fall };
let guitar = input * self.gate;
```

| Part | Value |
| --- | --- |
| Detector | Peak of the guitar after Input, instant attack, 16 ms decay |
| Fully open above | 0.011, which is −39.2 dBFS |
| Fully closed below | 0.003, which is −50.5 dBFS |
| Opening | One pole, 0.25 ms |
| Closing | One pole, 12 ms |

It has two weaknesses, both measured with the simulation described under [reference numbers](#reference-numbers).

**The gain wobbles on low notes.** The detector falls between the peaks of the waveform and jumps back at each one. With the level inside the knee the gain follows. A steady low E at 82.4 Hz moves the gain by 0.8 dB as a sine and by 3.4 dB when its peaks are uneven. On a note that is dying away, the gain climbs back by up to 4.8 dB every cycle while it should only fall. The valves turn that wobble into sidebands.

**It closes late after loud playing.** The detector has to fall all the way from the last peak to the threshold before the gate starts to close, at 0.54 dB per millisecond. After a stop 34 dB above the threshold the gate is 20 dB down only 99 ms later.

## Where it goes

Where the expander is now: on the guitar after the Input trim, before both amp voices.

- The amp model adds no noise of its own. All the noise is in the guitar signal, so a gate on the guitar removes it at the source.
- The detector reads the guitar after Input. Input matches the guitar's level to the amp, so one Gate setting suits any guitar once Input is set. Raising Input by 6 dB makes the gate 6 dB easier to open.
- The second voice takes the gated guitar, as it does today.
- The input meter keeps showing the guitar before the gate.
- `docs/input-boost.md` and `docs/input-eq.md` both put their stages after the gate. Neither moves its threshold.

The other place for the gain is after the valves. See [left for later](#left-for-later).

## The control

Gate is the level, in dBFS after Input, above which the gate is fully open.

```text
threshold = 10^(gate / 20)       Off: threshold = 0
```

The knee keeps today's proportions. The gate is fully closed below 3/11 of the threshold, which is 11.3 dB under it. The default of −40 puts the threshold at 0.0100, against 0.0110 today.

Off is a threshold of zero. Nothing is below zero, so the gate stays open. `Controls::slide` eases the threshold as a linear value, and it reaches zero by sliding down, with no switch to click.

## The detector

Today's detector takes the peak of the current sample. The new one takes the highest peak of the last 20 ms, then lets the envelope fall from there.

```text
span = round(0.0025 * rate)          eight slots of 2.5 ms

if count == span { slot = (slot + 1) % 8; peaks[slot] = 0; count = 0 }
peaks[slot] = max(peaks[slot], |input|)
count += 1

recent   = the highest of the eight peaks
envelope = max(recent, envelope * decay)
```

The eight slots always cover the last 17.5 ms and at most the last 20. A waveform that repeats within 17.5 ms shows the same highest peak in every window, so the envelope stays flat and the gain with it. That covers any waveform from 57 Hz up, and any sine from 29 Hz. A seven-string's low B is 61.7 Hz.

The slots are eight numbers in a fixed array. They need no buffer and no allocation.

`decay` drops from 16 ms to 8 ms. The window already holds the envelope up between peaks, which was the reason for a slow decay. A faster one makes up the 20 ms the window adds before closing.

## The gain

```text
open  = threshold == 0 ? 1 : clamp((envelope - 3/11 * threshold) / (8/11 * threshold), 0, 1)
gain += (open - gain) * (open > gain ? rise : fall)
guitar = input * gain
```

`rise` stays at 0.25 ms. `fall` drops from 12 ms to 6 ms. Its other job was to smooth the wobble, and the window removes the wobble.

These are the original fixed timings. See [Sustain and retriggering](#sustain-and-retriggering) for the release and hysteresis used on a fading chord.

The curve at rest, with the level given against the threshold:

| Level, dB | 0 | −1 | −2 | −3 | −4 | −6 | −8 | −10 | −11 | −11.3 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Gain, dB | 0.0 | −1.4 | −2.9 | −4.5 | −6.2 | −10.1 | −15.3 | −24.5 | −38.0 | closed |
| Gain, linear | 1.000 | 0.850 | 0.717 | 0.598 | 0.493 | 0.314 | 0.172 | 0.060 | 0.013 | 0 |

What reaches the valves is the level plus the gain. A note 6 dB under the threshold arrives 16.1 dB down.

While the envelope is above the threshold `open` is 1 with either detector. A loud passage therefore comes out as it does today. The new detector changes how the gate closes and nothing else.

## Reference numbers

From a simulation of both recipes at 48 kHz. Runs at 44.1, 96 and 192 kHz agree with it.

### Steady notes

Gain movement in dB, peak to peak, for a steady tone with its peak 4 dB under the threshold. The test wave is a fundamental with a second harmonic at half its level, phased so the negative peak is twice the positive one. A plucked string is uneven in the same way.

| Hz | 41.2 | 46.2 | 55 | 61.7 | 82.4 | 110 | 220 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Today | 10.2 | 8.7 | 6.8 | 5.7 | 3.4 | 2.0 | 0.6 |
| With the window | 1.2 | 0.4 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |

For a plain sine today's figures are smaller: 2.3 dB at 41.2 Hz, 1.5 at 55 and 0.8 at 82.4. With the window they are zero.

### Dying notes

The same wave falling at 20 dB per second. The first figure is the most the gain climbs back while the gate closes. The second is the time the gain takes to go from 0.9 to 0.1.

| Hz | 55 | 82.4 | 110 | 196 |
| --- | ---: | ---: | ---: | ---: |
| Today | 7.8 dB, 581 ms | 4.8 dB, 509 ms | 3.2 dB, 464 ms | 1.2 dB, 429 ms |
| With the window | 0.0 dB, 426 ms | 0.0 dB, 429 ms | 0.0 dB, 428 ms | 0.0 dB, 430 ms |

With the window the gain only falls, and the closing takes the same time at every pitch. Those two gains are 8.6 dB apart on the curve, which is 429 ms at 20 dB per second. Today the low notes take longer because the wobble keeps reopening the gate.

### Closing after a stop

A 220 Hz sine that stops dead, from a level given in dB above the threshold. Milliseconds until the gain is 6, 20 and 60 dB down. The ranges come from where the stop falls within a 2.5 ms slot.

| Above threshold | Today | Window 20, decay 8, fall 6 |
| --- | --- | --- |
| 0 dB | 17, 36, 91 | 26 to 28, 36 to 38, 63 to 65 |
| 10 dB | 35, 55, 110 | 35 to 37, 45 to 47, 73 to 74 |
| 20 dB | 53, 73, 128 | 44 to 46, 54 to 56, 82 to 84 |
| 34 dB | 79, 99, 154 | 57 to 59, 67 to 69, 95 to 96 |

At 20 dB down the new timing is level with today's for the quietest stop and 30 ms ahead for the loudest. At 60 dB down it is ahead everywhere, by 27 ms at least and 58 at most. That last stretch is what lets hiss trail on after a note.

The gain reaches exact zero 219 ms after a stop from 34 dB above the threshold, against 403 ms today.

### Opening

From silence into a loud note the gain reaches 0.5 in 0.17 ms and 0.9 in 0.56 ms. That is unchanged. The detector's attack is instant in both recipes.

### Timing still to settle

The window, the decay and the fall are starting values, to be settled by ear on real playing. Two other settings, for comparison. Milliseconds to 20 dB down after the same stop:

| Above threshold | 0 dB | 10 dB | 20 dB | 34 dB |
| --- | --- | --- | --- | --- |
| Window 20, decay 8, fall 12 | 49 to 51 | 58 to 60 | 68 to 69 | 80 to 82 |
| Window 20, decay 8, fall 6 | 36 to 38 | 45 to 47 | 54 to 56 | 67 to 69 |
| Window 20, decay 4, fall 6 | 33 to 35 | 38 to 40 | 43 to 44 | 49 to 51 |

The first row keeps today's fall, and is slower than today for stops less than about 15 dB above the threshold. The last row closes at nearly the same speed from any level. I have not listened to any of them.

A shorter window closes sooner and leaves more wobble on low strings. At 15 ms it stays flat down to 76 Hz for any waveform.

## What is known of the reference

Its maker documents the control and nothing of how it works.

- It is one Gate knob in the input section, beside the input level. One product line adds an on and off switch next to a Threshold knob.
- Older manuals say it attenuates the input signal below the threshold. So it acts on the guitar, before the amp.
- Newer manuals say the level is reduced when it drops below the set value, and warn that a high setting cuts sustained notes short.
- The same maker sells a modelled gate pedal as a separate stage. It has a light that is green when the gate is open and red when it is closed.

From players' reports on its forum, not from the maker:

- The knob reads in dB and goes down to about −90. One player had it nearly open at −89.
- The common complaints are that it is basic, that it fades too slowly, that hiss gets through while playing, and that it cuts soft notes when the guitar's volume is rolled down.

Not known, and chosen here instead:

- Attack, hold and release times, and whether any of them adapt.
- How deep it cuts and how wide its knee is.
- Whether the detector sits before or after the input level control.
- What its dB scale is measured against. A setting of −75 was reported to cut notes, which would be odd for a peak level in dBFS.
- Whether minimum means off.

My reading is a single threshold on the input level with fixed timing. That is what Centish has today.

## What other gates do

Constants read from the source of three open amp projects and one framework.

| Gate | Detects on | Acts on | Detector | Timing | Depth |
| --- | --- | --- | --- | --- | --- |
| Neural Amp Modeler | Input | Output of the model | Mean square, 10 ms half-life | Open 5 ms, hold 10 ms, close 50 ms | Expander whose slope grows with depth |
| ToobAmp, built into the amp | Input | Input | Peak | Attack 1 ms, hold 200 ms, release 300 ms | Full mute, closes 12 dB under the opening level |
| ToobAmp, standalone gate | Input | Input | Peak | Attack 1 ms, hold 100 ms, release 330 ms | −60 dB, closes 6 dB under the opening level |
| Guitarix | Input | Output stage | Mean square per buffer | Opens at once, release tied to buffer size | −40 dB |
| JUCE `dsp::NoiseGate` | Input | Input | RMS, 50 ms release | Attack 1 ms, release 100 ms | Ratio 10 |

None of them looks ahead, and none filters what the detector hears.

Two of the five detect on the guitar and turn down the amp's output. Hardware does the same with a key input or a send and return loop, as on the Boss NS-2.

## Left for later

**Acting after the valves.** A gate on the guitar is heard through the amp's compression. The valves hold the level up while the guitar falls, then let go all at once. A gain after the valves fades by exactly what it says. It would need the gain delayed to match the second voice, which plays late on purpose, and it would leave the valves fed with noise, so the amp would no longer return to exact zeros on its own. Centish's amp has no noise of its own to hide, which is the usual reason for doing it.

**Filtering the detector.** A high-pass on what the detector hears would make it ignore mains hum. I found no published corner for guitar, and a filter there delays the opening.

## Fitting it into Centish

- **Parameter.** Add `gate` to `soundor.config.ts` with the range and default above, and a `format` and `parse` pair that show −90 as Off. The id is permanent once released, and so is the range.
- **Presets and A/B.** `preset: false`, as Input and Output have. The gate fits the guitar's noise, not the tone. It stays out of `CompareSnapshot`.
- **Saved sessions.** A session saved before this feature loads with Gate at −40. Its threshold is then 0.8 dB lower than the old fixed one, and the gate closes with the new timing. Loud passages are unchanged.
- **Smoothing.** Add the threshold to `Controls` and `Controls::slide` as a linear value. It lands exactly on its target, so Off is exactly zero.
- **Naming.** Before #12, `PluginProcessor` held the gain in a field named `gate`. The extracted `Gate` module in `lib/src/gate.rs` owns the gain privately so the parameter and the gain are not confused.
- **Off.** With the threshold at zero the gain rises to 1 and stays. In single precision the one-pole stops a few parts in ten million short of 1, as it does today when the gate is open. A test that compares Off with an ungated render needs that tolerance, or the gain can snap to 1 above 0.999999.
- **The light.** Add a native stream, such as `gateGain`, beside `inputPeak` and `outputPeak`, and publish the gain once per block. The editor lights the indicator above 0.5 and leaves it dark when Gate is Off.
- **Realtime.** No allocation in `process`. The detector's eight slots are a fixed array. Add `gate` to `MOVES` in `lib/tests/realtime.rs`.
- **Silence.** The amp returns exact zeros after the input stops. Keep the two floors the expander has now: the envelope is set to zero below `1e-15` and the gain below `1e-12`. With Gate at Off the guitar's noise reaches the valves all the time, which is what Off means. Digital silence in still gives exact zeros out.
- **Tests.** Put the gate in its own module so tests can probe it alone. Check the curve at rest against the table above, the steady-note and dying-note figures, the closing times within 3 ms, and the opening time. In `lib/tests/processor.rs`, add `gate` to `panel()` and to `every_control_changes_the_audio`. Run the silence and bounds tests at Off, at −40 and at −20.

### The editor

The knob row holds Input, seven dials and Output across 960 points. Input and Output take 92 each. A Gate trim of the same size beside Input leaves each dial about 94 points instead of 107. Whether the large knobs fit in 94 is for a look at the editor to decide.

## Sources

- Steven Atkinson, [AudioDSPTools NoiseGate.cpp](https://github.com/sdatkinson/AudioDSPTools/blob/main/dsp/NoiseGate.cpp) and [NeuralAmpModelerPlugin](https://github.com/sdatkinson/NeuralAmpModelerPlugin/blob/main/NeuralAmpModeler/NeuralAmpModeler.cpp), for a gate that detects on the input and acts after the model
- Robin Davies, [ToobAmp NoiseGate.cpp](https://github.com/rerdavies/ToobAmp/blob/master/src/NoiseGate.cpp) and [ToobNoiseGate.cpp](https://github.com/rerdavies/ToobAmp/blob/master/src/ToobNoiseGate.cpp)
- Guitarix, [gx_internal_plugins.cpp](https://github.com/brummer10/guitarix/blob/master/trunk/src/gx_head/engine/gx_internal_plugins.cpp)
- JUCE, [juce_NoiseGate.cpp](https://github.com/juce-framework/JUCE/blob/master/modules/juce_dsp/widgets/juce_NoiseGate.cpp)
- Sound On Sound, [Using your DAW's gates and expanders](https://www.soundonsound.com/techniques/using-your-daws-gates-expanders), for hold, range and attack
- Buck Waller, [US6944305](https://patents.google.com/patent/US6944305B2/en) and [US11641183](https://patents.google.com/patent/US11641183B2/en), for the adaptive release
- Boss, [NS-2 owner's manual](https://www.adorama.com/col/productManuals/BSNS2.pdf), for detecting on the guitar and gating a send and return loop
