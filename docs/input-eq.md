# Input EQ: design and reference curves

This is the reference for adding an input EQ to Centish. It holds the filter shapes, their transfer functions, the digital recipes and the numbers a test can check. Researched on 2026-12-20.

## What the feature is

An equaliser between the guitar and the first valve, like an EQ pedal in front of an amp. It changes which frequencies drive the valves, so it changes the distortion and the feel as well as the tone. It does not equalise the distortion itself. The graphic equaliser after the valves does that.

Seven controls in four sections:

| Parameter | Kind | Range | Default |
| --- | --- | --- | --- |
| Type | choice | Peaking, Low Shelf, High Shelf | Peaking |
| Frequency | Hz, log | 20 to 20000 | 1000 |
| Q | log | 0.1 to 10 | 0.707 |
| Gain | dB | −12 to 12, step 0.1 | 0 |
| Low Cut | Hz, log | 20 to 1000, with 20 shown as Off | Off |
| High Cut | Hz, log | 1000 to 20000, with 20000 shown as Off | Off |
| Definition | bipolar | −10 to 10, step 0.1 | 0 |

Type, Frequency, Q and Gain set one band. Low Cut and High Cut are gentle filters at the ends. Definition tilts the whole spectrum: up adds highs and cuts lows, down does the opposite.

A classic use is a boost of about 6 dB between 800 Hz and 1 kHz with Q between 1 and 1.4. Played softly it fills the middle that the graphic equaliser scoops. Played hard the valves flatten it and the sound turns scooped again.

The layout and the filter shapes follow an existing amp modeller's input EQ, from its documentation and from screenshots of its response graph. See [what is known of the reference](#what-is-known-of-the-reference). The defaults are the reference's own, except Low Cut. The reference starts with a Low Cut at 144 Hz. Here it starts at Off, so the default cuts nothing and the amp sounds as it did. Every range is a design choice, and so is Definition's depth.

## Where it goes

In `lib/src/processor.rs`, inside `Amp::tick`, between the image filter and the preamp:

```rust
let x = cascade(&mut self.images, self.previous + step * k as f32);
// the input EQ goes here
let v = self.preamp.tick(f64::from(x * INPUT_VOLTS));
```

That puts it in the oversampled loop, once per voice.

- The EQ runs at 4, 8 or 16 times the session's rate. At those rates the digital filters follow their analog formulas within 0.3 dB up to 16 kHz, so the editor can draw the formulas and show what the amp does. See [digital accuracy](#digital-accuracy).
- The soft expander and the input meter keep reading the guitar before the EQ. A Low Cut does not move the expander's threshold.
- Each voice has its own copy, set the same. The cost is four small filters per oversampled sample, next to six valve stages solved against their networks.
- `Amp::resample` prepares the EQ at the new rate, as it does the preamp and the graphic equaliser.

The other place is on `guitar` in `PluginProcessor::frame`, once at the session's rate, where `docs/input-boost.md` puts the boost. It costs less and needs one copy. At 44.1 kHz it bends the top of the band by up to 3.5 dB below 16 kHz, and the graph would have to draw the bent curve for the session's rate. I would not put it there.

## Rules shared by every section

1. **Linear only.** Nothing in the EQ clips. The valves after it do the distorting.
2. **Neutral means skipped.** A section at its neutral setting is not run: Gain at 0, Low Cut at Off, High Cut at Off, Definition at 0. With all four neutral the amp's output is the same, sample for sample, as the build before this feature.
3. **Analog formulas are the reference.** Each section is a textbook analog prototype. The digital version is its trapezoidal equivalent with the corner frequency prewarped, the method `graphic.rs` already uses.
4. **Double precision.** `lib/src/filters.rs` is single precision and designs its filters once in `prepare()`. A 20 Hz corner at 3 MHz needs more than that, and these coefficients move while the amp plays. The EQ gets its own module, `lib/src/input_eq.rs`.

In the formulas below, `s = j * f / f0` with `f0` the section's frequency, `A = 10^(gain / 40)` and `g = tan(pi * f0 / rate)`.

## The band

One second-order section with three shapes.

### Transfer functions

```text
Peaking      H(s) = (s^2 + s*A/Q + 1) / (s^2 + s/(A*Q) + 1)

Low Shelf    H(s) = A * (s^2 + s*sqrt(A)/Q + A) / (A*s^2 + s*sqrt(A)/Q + 1)

High Shelf   H(s) = A * (A*s^2 + s*sqrt(A)/Q + 1) / (s^2 + s*sqrt(A)/Q + A)
```

These are the Audio EQ Cookbook's prototypes. Peaking is the same shape as `Shape::Bell` in `filters.rs`. Gain is the height of the peak, or the level of the shelf far from its corner. A shelf passes through half its gain in dB at Frequency. With Q at 0.707 a shelf has no overshoot. Higher Q adds a bump on one side of the corner and a dip on the other.

### Digital recipe

A trapezoidal state-variable filter, the form of `Band::advance` in `graphic.rs`:

```text
a1 = 1 / (1 + g*(g + k))        a2 = g*a1        a3 = g*a2

v3 = x - s2
v1 = a1*s1 + a2*v3
v2 = s2 + a2*s1 + a3*v3
s1 = 2*v1 - s1
s2 = 2*v2 - s2
y  = m0*x + m1*v1 + m2*v2
```

| Type | g | k | m0 | m1 | m2 |
| --- | --- | --- | --- | --- | --- |
| Peaking | `g` | `1 / (Q*A)` | 1 | `k*(A*A - 1)` | 0 |
| Low Shelf | `g / sqrt(A)` | `1 / Q` | 1 | `k*(A - 1)` | `A*A - 1` |
| High Shelf | `g * sqrt(A)` | `1 / Q` | `A*A` | `k*(1 - A)*A` | `1 - A*A` |

I ran these three coefficient sets against the transfer functions above. They agree within 0.01 dB wherever the rate is high enough for prewarping not to matter, for example a Low Shelf at 200 Hz or a Peaking cut at 100 Hz at any rate.

At Gain 0 every shape gives `y = x` and both states stay at zero. Skipping the band at Gain 0 therefore changes nothing it would have held.

## Low Cut and High Cut

First-order filters, 6 dB per octave.

```text
Low Cut     H(s) = s / (s + 1)
High Cut    H(s) = 1 / (s + 1)
```

One pole each:

```text
v  = (x - s) * g / (1 + g)
lp = v + s
s  = lp + v
hp = x - lp
```

Low Cut puts out `hp`, High Cut `lp`.

The end of each range is Off, and Off skips the filter. The step from Off to the first setting is small: a Low Cut at 20 Hz takes 0.3 dB off the low E at 82 Hz, and a High Cut at 20 kHz takes 0.3 dB off 5 kHz and 1 dB off 10 kHz.

A Low Cut that wakes with its state at zero starts at `hp = x`, so it comes in without a step. A High Cut does not: `lp` would start near zero. Keep the High Cut's pole running while it is Off and discard its output.

## Definition

A first-order tilt around a pivot. With `t = 10^(tilt / 20)` and `f0` the pivot:

```text
H(s) = (t*s + 1) / (s + t)
```

The gain is `t` far above the pivot, `1/t` far below it and exactly 1 at the pivot. It is one pole placed at `t * f0`, the same code as above, with the output mixed as

```text
y = t*hp + lp/t
```

The pivot is 1 kHz, as in the reference. Turned up, the upper harmonics saturate more. Turned down, the lower ones do.

The depth is a design choice, to be settled by ear: 0.6 dB per step. Definition at 10 gives +6 dB at the top and −6 dB at the bottom. At −10 it is the reverse.

At Definition 0, `t` is 1 and `y = hp + lp = x` whatever the state holds, so the section can be skipped at 0 and wakes without a step.

## Reference responses

Analog responses in dB, for tests and for the graph. Each row is one section alone, except the last.

| Setting | 20 | 50 | 100 | 200 | 300 | 500 | 700 | 1000 | 1500 | 2000 | 3000 | 5000 | 7000 | 10000 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Peaking, 800 Hz, Q 0.707, +6 dB | 0.0 | 0.1 | 0.2 | 0.8 | 1.7 | 4.0 | 5.8 | 5.4 | 3.2 | 1.9 | 0.9 | 0.3 | 0.2 | 0.1 |
| Peaking, 800 Hz, Q 2, +12 dB | 0.0 | 0.0 | 0.1 | 0.3 | 0.7 | 2.8 | 9.0 | 6.5 | 1.8 | 0.8 | 0.3 | 0.1 | 0.1 | 0.0 |
| Low Shelf, 800 Hz, Q 0.707, +6 dB | 6.0 | 6.0 | 6.0 | 6.0 | 5.9 | 5.2 | 3.8 | 1.8 | 0.5 | 0.2 | 0.0 | 0.0 | 0.0 | 0.0 |
| High Shelf, 800 Hz, Q 0.707, +6 dB | 0.0 | 0.0 | 0.0 | 0.0 | 0.1 | 0.8 | 2.2 | 4.2 | 5.5 | 5.8 | 6.0 | 6.0 | 6.0 | 6.0 |
| Low Cut, 300 Hz | −23.5 | −15.7 | −10.0 | −5.1 | −3.0 | −1.3 | −0.7 | −0.4 | −0.2 | −0.1 | 0.0 | 0.0 | 0.0 | 0.0 |
| High Cut, 5000 Hz | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | −0.1 | −0.2 | −0.4 | −0.6 | −1.3 | −3.0 | −4.7 | −7.0 |
| Definition 5, a tilt of +3 dB | −3.0 | −3.0 | −2.9 | −2.8 | −2.5 | −1.8 | −1.0 | 0.0 | 1.1 | 1.8 | 2.4 | 2.8 | 2.9 | 2.9 |
| Definition −10, a tilt of −6 dB | 6.0 | 6.0 | 5.8 | 5.4 | 4.8 | 3.3 | 1.8 | 0.0 | −2.0 | −3.3 | −4.5 | −5.4 | −5.7 | −5.8 |
| Low Cut 303.8 Hz with Peaking, 800.03 Hz, Q 0.463, +6 dB | −23.6 | −15.7 | −9.7 | −3.7 | −0.2 | 3.6 | 5.2 | 5.3 | 4.1 | 3.0 | 1.7 | 0.7 | 0.4 | 0.2 |

A Peaking cut is the mirror of the boost: the first row with every sign turned. The Definition rows assume 0.6 dB per step.

The sections are in series, so their responses in dB add. The last row is the setting in the measured screenshot. Its peak is 5.46 dB at 871 Hz, not 6 dB at 800 Hz, because the Low Cut is still rising there.

## Digital accuracy

The worst difference between a digital section and its analog formula, in dB, from 20 Hz up to 10 kHz and up to 16 kHz.

| Section | 44.1 kHz | 128 kHz | 176.4 kHz | 352.8 kHz |
| --- | ---: | ---: | ---: | ---: |
| Peaking, 8 kHz, Q 1, +12 dB | 0.84, 2.47 | 0.09, 0.28 | 0.05, 0.15 | 0.01, 0.04 |
| High Shelf, 10 kHz, Q 0.707, +12 dB | 0.71, 1.55 | 0.08, 0.16 | 0.04, 0.09 | 0.01, 0.02 |
| High Shelf, 3 kHz, Q 1.5, −12 dB | 0.27, 0.28 | 0.03, 0.04 | 0.02, 0.02 | 0.00, 0.00 |
| High Cut, 5 kHz | 0.77, 3.53 | 0.08, 0.30 | 0.04, 0.15 | 0.01, 0.04 |
| High Cut, 12 kHz | 0.42, 1.03 | 0.04, 0.07 | 0.02, 0.04 | 0.01, 0.01 |
| Low Cut, 1 kHz | 0.01, 0.01 | 0.00, 0.00 | 0.00, 0.00 | 0.00, 0.00 |
| Definition 10 and −10 | 0.05, 0.05 | 0.01, 0.01 | 0.00, 0.00 | 0.00, 0.00 |

128 kHz is the slowest the valves ever run: a 32 kHz session at 4x. 176.4 and 352.8 kHz are a 44.1 kHz session at 4x and at the default 8x. The 44.1 kHz column is what the EQ would do at the session's rate, and is the reason it sits in the oversampled loop.

A test tolerance of 0.1 dB up to 10 kHz and 0.3 dB up to 16 kHz holds at every rate the EQ runs at.

## What is known of the reference

Its documentation says three things that matter here:

- The EQ sits at the amp's input, ahead of the preamp's distortion and of a tone stack that comes before the valves.
- The band is one filter with several modes, described as going from a bump to a spike and from gentle to extreme shelving. So it has peaking and shelving shapes.
- Definition is a basic tilt EQ with its tilt point at 1 kHz.

The rest comes from two screenshots of its response graph. The first shows Peaking at 800.03 Hz, Q 0.463 and +6.00 dB, Low Cut at 303.8 Hz, High Cut at 20000 Hz and Definition at 0. Its graph runs from 20 Hz to 20 kHz, with grid lines at 200 Hz and 2 kHz.

I read the curve's height in each of 273 pixel columns and fitted models to it.

| Model | Vertical scale that fits best | RMS error |
| --- | --- | ---: |
| 6 dB per octave high-pass with the cookbook peaking filter | ±20.1 dB | 0.06 dB |
| 6 dB per octave high-pass with a constant-Q peaking filter | ±20.2 dB | 0.49 dB |
| 12 dB per octave high-pass with the cookbook peaking filter | ±37.8 dB | 2.40 dB |

With the scale fixed at ±20 dB the first model is never more than 0.22 dB from the curve, which is about two pixels. The steeper high-pass is up to 18 dB out.

So three things are measured: the Low Cut is first order, the peaking filter and its Q follow the cookbook's definition, and the graph spans ±20 dB.

The second screenshot shows the EQ as it starts: Peaking at 1000.0 Hz, Q 0.707 and 0.00 dB, Low Cut at 144.0 Hz, High Cut at 20000 Hz and Definition at 0.00. Frequency, Q and Gain start the same way here. Its curve is the Low Cut alone, and a first-order high-pass at 144 Hz fits it with an RMS error of 0.04 dB. A second-order one misses by 2.7 dB. That Low Cut would take 6.1 dB off the low E at 82 Hz, which is why it is not the default here.

Not known, and chosen here instead:

- The exact list of types. Peaking, Low Shelf and High Shelf cover what the documentation describes.
- High Cut's slope. It was at the top of its range in the screenshot, where it leaves the curve alone. First order is assumed, to match Low Cut.
- Definition's depth, and whether its tilt is first order.
- The range of every control.

## Fitting it into Centish

- **Parameters.** Add seven to `soundor.config.ts`, with ids such as `inEqType`, `inEqFreq`, `inEqQ`, `inEqGain`, `inLowCut`, `inHighCut` and `definition`. The three frequencies and Q take `mapping: 'log'`. Low Cut and High Cut need a `format` and `parse` pair for Off. The ids are permanent once released.
- **Presets and A/B.** The EQ shapes the tone, so presets hold it. That means new members in `CompareSnapshot` and in `frontPanel` in `src/app/compare.ts`. A factory preset that leaves a value out takes the default, so the presets in `factory-presets.ts` stay neutral without edits. That file lists every value for each preset but Default, so add them anyway.
- **Saved sessions.** A session saved before this feature loads with every section neutral and sounds as it did. No migration is needed for the parameters. A session that saved a B setup holds a `CompareSnapshot` without the new members. I have not checked how that restores. Keep a 0.7.0 session with B in use as a fixture and test it.
- **Smoothing.** Add the six continuous values to `Controls` and `Controls::slide`, which eases them over 6 ms and then lands exactly on the target. That exact landing is what makes "skip at neutral" safe to test with `==`. `Amp::refresh` already runs every 16 samples. Have it rebuild a section's coefficients only when a value moved, as `Preamp::set` does.
- **Changing Type.** The three shapes have different coefficients, so a switch with Gain away from 0 would click. Ease the band's gain to 0, swap the shape there, and ease back. At 0 every shape is `y = x` with empty states, so the swap is silent.
- **Realtime.** No allocation in `process`, including while the controls move. Add the new parameters to `MOVES` in `lib/tests/realtime.rs`.
- **Silence.** The amp returns exact zeros after the input stops. The EQ's states must do the same. Set them to zero once they fall below a small threshold, as `Band::advance` does.
- **Ringing.** A narrow boost low down rings on. The band falls 60 dB in about `2.2 * Q * A / f0` seconds. At 20 Hz, Q 10 and +12 dB that is 2.2 seconds, against the half second of tail the plugin reports and the 4 seconds `loud_burst_at_maximum_settles_to_exact_zeros` allows. Capping Q at 4 brings the worst case to 0.9 seconds. Decide between the cap and a longer bound before releasing the ranges, because a range cannot change afterwards without breaking automation.
- **Tests.** Probe the EQ alone with sines at the frequencies in the table above, at oversampled rates from 128 kHz to 3 MHz, and compare with the analog formulas. In `lib/tests/processor.rs`, add the new parameters to `panel()` and to `every_control_changes_the_audio`, and check that all-neutral output equals a render made before the feature. Check a Type switch with the `step` helper.

### The editor

The 1000 by 600 editor is full. The EQ needs five knobs, a type selector and a graph, which is about the size of the lower panel that holds the switches and the graphic equaliser.

A page switch on that panel, Amp and Input EQ, fits it without changing the editor's size. Which page shows is a view setting, not a parameter.

`Plot` from `@soundor/components` draws the graph: a log axis from 20 Hz to 20 kHz, a dB axis, `Plot.Line` for the curve and `Plot.Marker` for a handle on the band that drags Frequency and Gain. ±15 dB fits the ±12 dB band with a Low Cut's slope still in view.

The editor computes the curve from the formulas in this document, in TypeScript. The audio computes its filters in Rust. Test both against the reference table so they cannot drift apart.

### With the input boost

`docs/input-boost.md` describes a clean boost in the same place. Both are linear, so their order makes no difference to the sound. The boost's recipes are first-order sections too, and can use the one-pole code above. If the boost moves into the oversampled loop with the EQ, its curves no longer bend at the top and its test tolerances can tighten.

## Sources

- Robert Bristow-Johnson, [Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/), for the peaking and shelving prototypes
- Andrew Simper, [Solving the continuous SVF equations using trapezoidal integration and equivalent currents](https://cytomic.com/files/dsp/SvfLinearTrapOptimised2.pdf), for the state-variable recipe and its shelf and bell coefficients
- Vadim Zavalishin, [The Art of VA Filter Design](https://www.native-instruments.com/fileadmin/ni_media/downloads/pdf/VAFilterDesign_2.1.0.pdf), for the one-pole section
