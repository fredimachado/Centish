# Input EQ: design and reference curves

This is the reference for Centish's independent Left and Right input EQs. It holds the filter shapes, their transfer functions, the digital recipes and the numbers a test can check. Researched on 2026-12-20.

## What the feature is

An equaliser between the guitar and the first valve, like an EQ pedal in front of an amp. It changes which frequencies drive the valves, so it changes the distortion and the feel as well as the tone. It does not equalise the distortion itself. The graphic equaliser after the valves does that.

Each side has an Input EQ switch and seven stored settings in four sections. Right host labels add the " R" suffix; ranges and defaults match Left:

| Parameter | Kind | Range | Default |
| --- | --- | --- | --- |
| Input EQ | switch | off, on | off |
| EQ Type | choice | Peaking, Low Shelf, High Shelf | Peaking |
| EQ Frequency | Hz, log | 20 to 20000 | 1000 |
| EQ Q | log | 0.1 to 4 | 0.707 |
| EQ Gain | dB | −12 to 12, step 0.1 | 0 |
| Low Cut | Hz, log | 20 to 1000, with 20 shown as Off | Off |
| High Cut | Hz, log | 1000 to 20000, with 20000 shown as Off | Off |
| Definition | bipolar | −10 to 10, step 0.1 | 0 |

Type, Frequency, Q and Gain set one band. Low Cut and High Cut are gentle filters at the ends. Definition tilts the whole spectrum: up adds highs and cuts lows, down does the opposite.

A classic use is a boost of about 6 dB between 800 Hz and 1 kHz with Q between 1 and 1.4. Played softly it fills the middle that the graphic equaliser scoops. Played hard the valves flatten it and the sound turns scooped again.

The layout and the filter shapes follow an existing amp modeller's input EQ, from its documentation and from screenshots of its response graph. See [what is known of the reference](#what-is-known-of-the-reference). The defaults are the reference's own, except Low Cut. The reference starts with a Low Cut at 144 Hz. Here it starts at Off, so the default cuts nothing and the amp sounds as it did. Every range is a design choice, and so is Definition's depth.

## Where it goes

In `lib/src/processor.rs`, each `Amp::tick` runs its own Input EQ between the image filter and the first valve. The shared Gate comes before the split into the two session-rate boosts. Right Boost feeds Spread before its amp; each amp then upsamples, applies the image filter, its own EQ and the preamp.

- Each EQ runs at 4, 8 or 16 times the session's rate and has independent settings smoothing and a wet/dry fade. See [digital accuracy](#digital-accuracy) for the original filter comparisons.
- The soft expander and input meter keep reading the guitar before either EQ. A Low Cut does not move the expander's threshold.
- Each voice has its own filter history and control path. Once an EQ's off fade finishes, it rests with zero filter ticks or coefficient redesigns and clears its history once. The second amp and its EQ sleep while Double is off, even if Right EQ is enabled.
- `Amp::resample` prepares the EQ at the new rate, as it does the preamp and graphic equaliser. A resting EQ takes that side's stored settings when it wakes.

A shared session-rate EQ was considered in the original design and rejected. It would have reduced the number of filter instances, but at 44.1 kHz its curve bends by up to 3.5 dB below 16 kHz and would need a session-rate-specific graph. The implemented EQ stays inside each oversampled amp.

## Rules shared by every section

1. **Linear only.** Nothing in the EQ clips. The valves after it do the distorting.
2. **Neutral sections.** The band at Gain 0, Low Cut at Off and Definition at 0 skip their filter work and clear their individual histories on entering neutral. With EQ enabled, High Cut keeps its pole warm at Off but does not replace the signal with its filtered output. With its amp active, the whole EQ rests after its own on/off mix reaches zero. A sleeping second amp rests its EQ regardless of that switch.
3. **Analog formulas are the reference.** Each section is a textbook analog prototype. The digital version is its trapezoidal equivalent with the corner frequency prewarped, the method `graphic.rs` already uses.
4. **Double precision.** `lib/src/filters.rs` is single precision and designs its filters once in `prepare()`. A 20 Hz corner at 3 MHz needs more than that, and these coefficients move while the amp plays. The EQ uses its own module, `lib/src/input_eq.rs`.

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

## Integration in Centish

- **Parameters.** Each side has its own Input EQ switch, Type, Frequency, Q, Gain, Low Cut, High Cut and Definition. The existing `inEq`, `inEqType`, `inEqFreq`, `inEqQ`, `inEqGain`, `inLowCut`, `inHighCut` and `definition` IDs control Left. Right uses the corresponding `right`-prefixed IDs and host labels ending in " R". Frequencies and Q use logarithmic mappings; the cut endpoints format and parse as Off.
- **Presets and A/B.** Both complete Input sets are in factory and user presets, `CompareSnapshot` and `frontPanel`. All seven factory presets start with both EQs off and neutral. Reset restores both sets in the A/B setup showing.
- **Saved sessions.** Schema 4 fills missing Right values from that document's saved Left values. This applies independently to the visible setup and hidden A/B setup, as well as old presets. Existing Right values, including Off and zero, survive. Existing host automation lanes control Left afterwards; migration does not duplicate future automation to Right. The native and built-web historical-recall tests cover these paths.
- **Smoothing.** Each side eases its six continuous settings and wet/dry mix over the 6 ms control smoother, landing exactly on the target. `Amp::refresh` checks coefficients every 16 session samples and redesigns only changed sections on active paths.
- **Changing Type.** Each side eases its own band's Gain to zero, swaps shape there and eases back. The other side's transition and history are independent.
- **Realtime and silence.** The Rust tests cover allocation-free process/reset while both sets move, neutral output, smooth switching, resting filters, independently rendered channel references and decay to exact zero. See [the processing-cost comparison](tone.md#cost-of-independent-input-settings) for measured timings and per-path work counts.

### The editor

The editor opens at 1200 × 768 and scales from 900 × 576 to 3600 × 2304. The lower panel's Amp page holds the switches and Graphic EQ; Input holds one editable Input set in a frame whose header bar carries the L | R selector and Copy L → R / Copy R → L, since they apply to Input Boost and Input EQ alike. Page and editing-side selection are local UI state, not parameters. Selection survives page changes and starts on Left when the editor is recreated.

Input has six EQ knobs, Frequency, Q, Gain, Low Cut, High Cut and Definition, plus the type selector and Input EQ switch. Copying either direction changes exactly the destination's eleven boost and EQ values as one undoable edit. With Double off, only Left is heard; Right stays stored, visibly inactive and editable, including from the keyboard.

The plot has a log axis from 20 Hz to 20 kHz and a ±15 dB vertical axis. It draws the selected response above a faint response for the other side. Each follows its own stored settings and EQ switch; an Off EQ has a flat curve. The faint other-side curve stays visible with Double off and has no marker or interaction. Only the selected side has a band marker. Drag it to adjust Frequency and Gain; use the mouse wheel only over that marker to adjust Q, with Shift for fine steps. The marker and Q remain editable with EQ off, and on Right with Double off.

The Amp button's five-band Graphic EQ icon has filled handles approximately at the default slider positions. Input uses a diagonal mono guitar plug with a filled insulator ring and looped cable. The editor computes response curves in TypeScript; Rust computes the audio filters. The reference-curve tests cover both calculations.

### Historical range proposal

The original research considered Q up to 10. The estimated band decay to −60 dB is `2.2 * Q * A / f0` seconds: about 2.2 seconds at 20 Hz, Q 10 and +12 dB. The implemented maximum is Q 4, for an estimate of 0.9 seconds in that example. The reported half-second plugin tail describes the valve recovery, not a bound on that resonant EQ decay. The original 1000 × 600 layout and shared-control proposals were superseded by the editor and independent sets described above.

### With the input boost

Each voice has a session-rate boost followed by its oversampled Input EQ; Right Boost precedes Spread. The boost uses the first-order recipes in [the input boost reference](input-boost.md). Moving it into the oversampled loop was an alternative considered during the original research; it is not the implemented routing.

## Sources

- Robert Bristow-Johnson, [Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/), for the peaking and shelving prototypes
- Andrew Simper, [Solving the continuous SVF equations using trapezoidal integration and equivalent currents](https://cytomic.com/files/dsp/SvfLinearTrapOptimised2.pdf), for the state-variable recipe and its shelf and bell coefficients
- Vadim Zavalishin, [The Art of VA Filter Design](https://www.native-instruments.com/fileadmin/ni_media/downloads/pdf/VAFilterDesign_2.1.0.pdf), for the one-pole section
