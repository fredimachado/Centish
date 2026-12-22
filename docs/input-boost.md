# Input boost: research and reference curves

This is the reference for Centish's independent Left and Right input boosts. It holds the circuit values, the transfer functions and the numbers a test can check. Researched on 2026-12-20.

## What the feature is

A clean boost between the guitar and the first valve, like a pedal set for low drive and high level in front of an amp. Each boost type is the linear frequency response of a known pedal with its drive at minimum, followed by gain. Nothing in the boost clips. The valves after it do the distorting.

Each side has three controls. The Right host labels add the " R" suffix; the ranges and defaults match Left:

| Parameter | Kind | Range | Default |
| --- | --- | --- | --- |
| Input Boost | switch | off, on | off |
| Boost Type | choice | Neutral, T808, Super OD, AC Boost, Treble Boost | Neutral |
| Boost Level | dB | 0 to 24, step 0.1 | 12 |

The 24 dB ceiling and the 12 dB default are design choices.

## Where it goes

After the shared input gate, `PluginProcessor::frame` sends the same guitar signal into two independently controlled session-rate boosts. Left feeds the first amp. Right feeds `extra.tick` for Spread before the second amp. The image filter and that voice's Input EQ follow inside the oversampled amp path.

- The expander keeps reading the unboosted guitar, so its threshold does not move with either Boost Level.
- Each voice has its own boost history. Right continues feeding the delay while Double is off; the second amp and its EQ sleep. Only Left is heard until Double returns.
- The input meter keeps showing the guitar before either boost.
- Neither boost runs in the oversampled loop. The two sets can have different switches, types and levels.

A full-scale sample stands for 1.5 V at the input jack (`INPUT_VOLTS`). At 24 dB that becomes about 24 V at V1A's grid, far past what a 9 V pedal can swing. That is intended. The boost is an idealised gain and the valve model already handles a grid driven positive.

## Rules shared by every type

1. **Linear only.** Diodes, transistors and op-amp rails are left out.
2. **Drive at minimum, tone at noon, EQ flat.** Where the pedal has those controls.
3. **Peak at 0 dB.** Each curve is scaled so its highest point is 0 dB. Boost Level then adds 0 to 24 dB on top. The raw circuit gains differ a lot between pedals, and this keeps the types comparable at one Boost Level. The raw gain of each circuit is listed so the scaling can be changed later.
4. **Ideal op-amps.** All responses below come from nodal analysis of the schematic values. Nobody has measured a real pedal against them.

`lib/src/boost.rs` implements these recipes with first-order sections, using `lib/src/one_pole.rs` for the pole histories.

At the session's rate the bilinear transform bends the top of the band. A first-order low-pass at 868 Hz built that way at 44.1 kHz sits about 0.4 dB under the analog curve at 5 kHz and 1.7 dB under at 10 kHz. The curves are already 8 to 16 dB down there, so a test tolerance of 0.5 dB from 50 Hz to 5 kHz and 2 dB up to 10 kHz is reasonable. AC Boost's cascade is a fit, so allow it 1 dB against its table or test it against the cascade itself. Higher session rates track the analog curve more closely.

## Neutral

Flat gain. `y = x * 10^(level / 20)`. No filter.

## T808

The Ibanez TS808 Tube Screamer with drive at minimum and tone at noon. Confidence is high. Four sources agree on the values.

### Circuit

| Stage | Parts | Corner or gain |
| --- | --- | --- |
| Input buffer | 0.02 µF into 510 kΩ bias | High-pass at 15.6 Hz |
| Coupling to the clipping amp | 1 µF, 10 kΩ to Vref | High-pass at 15.9 Hz |
| Clipping amp, non-inverting | 4.7 kΩ + 0.047 µF to Vref. Feedback 51 kΩ + 500 kΩ drive pot, 51 pF across it | Shelf with zero at 60.8 Hz and pole at 720.5 Hz, rising 21.5 dB. The 51 pF pole is at 61 kHz with drive at minimum, so it is ignored |
| Pre-tone low-pass | 1 kΩ series, 0.22 µF to ground, 10 kΩ to Vref | DC gain 0.909 |
| Tone, non-inverting | 20 kΩ pot between the two op-amp inputs. Wiper to 220 Ω + 0.22 µF to ground. Feedback 1 kΩ | At noon, with the pre-tone network, it collapses to one low-pass at 868 Hz. Fit error under 0.05 dB |
| Level, output buffer | 1 µF, 1 kΩ, 100 kΩ pot | Flat in the audio band |

Gain of the clipping amp is `1 + (51k + P) / 4.7k`, from 11.85 with the drive pot at zero to 118 at full.

### Transfer function

```text
H(s) = HP(15.6) * HP(15.9) * (1 + s/wz) / (1 + s/wp) * 0.909 / (1 + s/wl)

wz = 2*pi*60.8     zero of the clipping amp's shelf
wp = 2*pi*720.5    pole of the clipping amp's shelf
wl = 2*pi*868      tone stage at noon
HP(f) = first-order high-pass at f
```

Raw peak is +15.41 dB at 791 Hz. Multiply by −15.41 dB to put the peak at 0 dB. This cascade matches the full circuit within 0.07 dB from 50 Hz to 10 kHz.

The two high-passes at 16 Hz only matter below 50 Hz. Merging them into one second-order high-pass at 15.75 Hz with a Q of 0.5 is fine.

### Reference response, peak at 0 dB

| Hz | 20 | 50 | 100 | 200 | 300 | 500 | 700 | 1000 | 1500 | 2000 | 3000 | 5000 | 7000 | 10000 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| dB | −20.0 | −14.9 | −10.9 | −6.1 | −3.4 | −0.9 | −0.1 | −0.2 | −1.6 | −3.3 | −6.1 | −10.2 | −13.0 | −16.1 |

The band within 3 dB of the peak runs from 323 Hz to 1919 Hz.

### If the tone control is ever exposed

With `Ra` the pot section on the non-inverting side, `Rb` the section on the inverting side, `Rp = Ra*Rb/(Ra+Rb)`, `Zz = 220 + 1/(s*0.22u)`:

```text
Va/Vin  = (1/Rs) / (1/Rs + s*Cs + 1/Ri + (Rp/Ra)/(Zz + Rp))      Rs 1k, Cs 0.22u, Ri 10k
Vout/Va = 1 + Rf*Rp / (Rb*(Zz + Rp))                               Rf 1k
```

Full treble peaks at +21.1 dB near 1.7 kHz. Full bass-side peaks at +11.5 dB near 520 Hz.

## Super OD

The Boss SD-1 Super Overdrive with drive at minimum and tone at noon. Values come from General Guitar Gadgets' schematic of the circuit, and a second schematic agrees. Confidence is good, with one caveat below.

### Circuit

| Stage | Parts | Corner or gain |
| --- | --- | --- |
| Input buffer | 0.047 µF, 10 kΩ, 470 kΩ bias | High-pass at 7.05 Hz |
| Coupling to the clipping amp | 0.018 µF into 100 kΩ to Vref | High-pass at 88.4 Hz. The TS808 has 15.9 Hz here |
| Clipping amp, non-inverting | 4.7 kΩ + 0.047 µF to Vref. Feedback 33 kΩ + 1 MΩ drive pot | Shelf with zero at 89.8 Hz and pole at 720.5 Hz, rising 18.1 dB |
| Pre-tone low-pass | 10 kΩ series, 0.018 µF to Vref | 884 Hz unloaded |
| Tone, non-inverting | 20 kΩ pot between the two op-amp inputs. Wiper to 0.027 µF + 470 Ω to ground. Feedback 10 kΩ with 0.01 µF across it | At noon, with the pre-tone network: zeros at 469.3 and 3654.7 Hz, poles at 402.4, 2367.6 and 1591.5 Hz |
| Volume | 1 µF, 4.7 kΩ, 10 kΩ pot | High-pass at 10.8 Hz |

Gain of the clipping amp is `1 + (33k + P) / 4.7k`, from 8.02 with the drive pot at zero.

### Transfer function

Every pole and zero is real, so the whole curve is first-order sections.

```text
H(s) = HP(7.05) * HP(88.4) * (1 + s/w1)/(1 + s/w2)
     * (1 + s/w3)/(1 + s/w4) * (1 + s/w5)/(1 + s/w6) * LP(1591.5) * HP(10.8)

w1 = 2*pi*89.8      w2 = 2*pi*720.5     clipping amp's shelf
w3 = 2*pi*469.3     w4 = 2*pi*402.4     tone stage
w5 = 2*pi*3654.7    w6 = 2*pi*2367.6    tone stage
```

Raw peak is +13.32 dB at 932 Hz. Multiply by −13.32 dB to put the peak at 0 dB. This cascade is the full circuit, exact within 0.01 dB.

The 88.4 Hz pole and the 89.8 Hz zero cancel within 0.14 dB. Dropping both leaves a first-order high-pass at 720.5 Hz in their place, which is the SD-1's bass cut in one section.

The tone stage's poles and zeros at noon come from two quadratics. With `Ra = Rb = 10k`, `Rp = 5k`, `t2 = (470 + Rp) * 27n`, `tf = 10k * 10n`:

```text
zeros   tf*t2*s^2 + (tf + t2 + 10k*27n*Rp/Rb)*s + 1 = 0
poles   10k*18n*t2*s^2 + (10k*18n + t2 + 10k*27n*Rp/Ra)*s + 1 = 0,  and s = -1/tf
```

### Reference response, peak at 0 dB

| Hz | 20 | 50 | 100 | 200 | 300 | 500 | 700 | 1000 | 1500 | 2000 | 3000 | 5000 | 7000 | 10000 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| dB | −27.9 | −18.6 | −12.6 | −7.0 | −4.2 | −1.4 | −0.3 | 0.0 | −0.9 | −2.4 | −5.3 | −9.8 | −12.9 | −16.1 |

The band within 3 dB of the peak runs from 362 Hz to 2215 Hz. Against the T808 the hump sits higher, 932 Hz against 791 Hz, and the bass is cut harder: 1.7 dB less at 100 Hz and 3.7 dB less at 50 Hz.

### Caveats

- General Guitar Gadgets' schematic shows the 0.01 µF across the tone stage's 10 kΩ, and their parts list for the same board leaves it out. The schematic and a second schematic agree, so the curve includes it. Without it the 1591.5 Hz pole goes, the tone stage has one zero at 563 Hz, and 5 kHz comes out roughly 4 dB brighter.
- Some sources describe a small capacitor across the clipping amp's feedback. With drive at minimum it would sit across 33 kΩ, which puts its pole near 48 kHz for 100 pF. It does not change this curve.

## AC Boost

The Xotic AC Booster with drive at minimum and both EQ knobs centred. Values come from Aion FX's trace of a 2019 unit. Confidence is good, from one traced unit.

### Circuit

| Stage | Parts | Corner or gain |
| --- | --- | --- |
| Input buffer | 20 nF into 1 MΩ, emitter follower | High-pass at 8 Hz |
| Gain stage, inverting | Input 47 nF + 10 kΩ. Feedback 47 kΩ + 1 MΩ drive pot, 150 pF across it | High-pass at 338.6 Hz. Gain 4.7 at minimum drive, which is 13.4 dB. The 150 pF pole is at 22.6 kHz with drive at minimum |
| Low-pass | 1 kΩ series, 100 nF to ground | 1.59 kHz unloaded |
| Baxandall tone stack, inverting | 4.7 kΩ, 50 kΩ bass pot with 33 nF across each half, 33 kΩ from the wiper. 4.7 nF, 50 kΩ treble pot, 4.7 nF, 10 kΩ from the wiper | Flat at centre when driven from a stiff source. Driven through the 1 kΩ, it loads the low-pass |
| Level, output buffer | 100 kΩ pot, emitter follower | Flat |

Earlier units had 100 nF at the gain stage's input, which puts the high-pass at 159 Hz, and a 500 kΩ drive pot.

### Transfer function

The low-pass and the loaded tone stack together fit a gain of −0.75 dB and one low-pass at 1634 Hz, within 0.5 dB.

```text
H(s) = HP(8) * 4.7 * HP(338.6) * LP(22575) * 0.917 * LP(1634)
```

Raw peak is +10.88 dB near 650 Hz. The top is broad and stays within 0.2 dB from 500 to 800 Hz. Multiply by −10.88 dB to put the peak at 0 dB. This cascade matches the full circuit within 0.5 dB from 20 Hz to 20 kHz, with the largest error near 1.4 kHz.

The 22.6 kHz low-pass is above the Nyquist frequency of a 44.1 kHz session. It costs 0.8 dB at 10 kHz and can be folded into the test tolerance or dropped.

### Reference response, peak at 0 dB

These are from the full circuit, not the fitted cascade.

| Hz | 20 | 50 | 100 | 200 | 300 | 500 | 700 | 1000 | 1500 | 2000 | 3000 | 5000 | 7000 | 10000 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| dB | −23.0 | −14.6 | −8.8 | −3.8 | −1.6 | −0.2 | 0.0 | −0.5 | −1.6 | −2.7 | −4.8 | −8.4 | −11.1 | −14.4 |

The band within 3 dB of the peak runs from 227 Hz to 2125 Hz. Against the T808 the hump is wider and sits lower, with about 2 dB more at 100 Hz and at 5 kHz.

## Treble Boost

The Dallas Rangemaster. Values come from ElectroSmash's analysis. Confidence is good for the circuit, with one caveat about the corner frequency.

### Circuit

| Stage | Parts | Corner or gain |
| --- | --- | --- |
| Input | 5 nF into the bias divider and the transistor's base. 470 kΩ, 68 kΩ and about 12.5 kΩ in parallel give roughly 12 kΩ | First-order high-pass at 2.65 kHz |
| Gain stage | Germanium OC44, common emitter. 3.9 kΩ emitter resistor bypassed by 47 µF. 10 kΩ pot as the collector load | About 38 dB with the pot at full |
| Output | 10 nF into the amp's 1 MΩ input | High-pass at 16 Hz |

### Transfer function

```text
H(s) = HP(2650)
```

The passband is already at 0 dB, so no scaling is needed. Boost Level supplies the gain. The real pedal reaches 38 dB and Boost Level stops at 24.

### Reference response

| Hz | 100 | 200 | 300 | 500 | 700 | 1000 | 1500 | 2000 | 3000 | 5000 | 7000 | 10000 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| dB | −28.5 | −22.5 | −19.0 | −14.6 | −11.9 | −9.1 | −6.2 | −4.4 | −2.5 | −1.1 | −0.6 | −0.3 |

### Caveats

- The 2.65 kHz corner depends on the transistor's input resistance, which depends on its bias current. The source's small-signal figures and its own bias figures disagree, so the corner could sit higher. Treat 2.65 kHz as nominal.
- With a guitar plugged straight in, the pedal's 12 kΩ input loads the pickup and softens the highs. That interaction is not modelled. This curve is the pedal driven from a buffer, which the source describes as bright and thin.
- Common capacitor swaps lower the corner. 10 nF gives about 1.3 kHz, 47 nF about 280 Hz and 100 nF about 130 Hz.

## Integration in Centish

- **Parameters.** Left keeps `inputBoost`, `boostType` and `boostLevel`, with host labels Input Boost, Boost Type and Boost Level. Right uses `rightInputBoost`, `rightBoostType` and `rightBoostLevel`, labelled Input Boost R, Boost Type R and Boost Level R. Each side starts Off, Neutral, 12 dB. Presets, both A/B setups and saved amp state include both sets; all seven factory presets keep both boosts off.
- **Editing and copying.** The L | R selector above the input graph chooses the set you edit. Right remains editable with Double off. Copy L → R and Copy R → L copy all eleven Input values, including the EQ, as one undoable edit. Reset restores both sets in the current A/B setup, regardless of the editing selection.
- **Saved sessions and presets.** Old documents copy their saved Left Input values into missing Right values on load, separately for each A/B setup. Existing Right values survive, including Off and zero. Existing host automation lanes subsequently control Left; they are not automatically duplicated to Right. Documents predating the boost take its Off default.
- **Smoothing.** Each side has its own 6 ms control smoothing for on/off mix, level and voicing weights. All voicing curves share that side's running input history while its boost is active, and type changes crossfade those outputs.
- **Off and realtime.** Once a side's mix reaches zero, it clears its boost histories once and returns the unboosted guitar without cascade work. The allocation tests cover processing and reset, including moving controls on both sides. The boost response tests compare the circuit recipes at session rates from 32 to 192 kHz.

The [processing-cost comparison](tone.md#cost-of-independent-input-settings) measures the cost of the independent paths, including maintaining Right history while Double sleeps.

### Source resistance, not part of this work

`lib/src/preamp.rs` drives V1A's grid through `SOURCE`, 20 kΩ, standing for a pickup. It only matters once the grid draws current, which a boost of 12 dB or more will cause. A pedal's output is closer to 1 kΩ. Lowering the source resistance while the boost is on would be more faithful, and it changes how the first stage clamps. It needs listening and its own tests, so it is left as a possible follow-up.

## Researched and left out

These were looked at on the same day and are not in scope. The numbers are kept so the research need not be repeated. I recomputed the RCB Boost row and none of the others.

| Type | Circuit | What was found | Why it is out |
| --- | --- | --- | --- |
| T808 Mod | TS808 with 0.1 µF in place of 0.047 µF | Shelf moves to 28.6 and 339 Hz. Peak +17.8 dB at 544 Hz, 100 Hz 8.0 dB under the peak | Several mods exist and none is the agreed one |
| RCB Boost | Xotic RC Booster, from the same Aion FX trace as the AC Booster | Gain stage with 1 µF + 22 kΩ at the input and 47 kΩ with 150 pF in the feedback, so `2.14 * HP(7.2) * LP(22575)` at minimum drive. Flat from 20 Hz to 2 kHz, 0.2 dB down at 5 kHz and 0.8 dB down at 10 kHz. Its two EQ knobs are about ±15 dB each | Well documented, but with its EQ flat it is Neutral to the ear |
| Full OD | Fulltone Full-Drive 2 | Shelf from 87.6 to 498 Hz rising 15.1 dB, low-pass at 860 Hz. Peak +10.3 dB at 642 Hz | Hand-drawn traces, unclear pot wiring |
| Grinder | Fortin Grind, from clone schematics | Bass at unity, about +20 dB above 500 Hz. Fits a low shelf of −19.5 dB at 270 Hz, Q 0.5, plus a +4 dB peak at 850 Hz, Q 0.7 | No trace of an original and no measurement |
| JP-2C Shred switch | Mesa/Boogie JP-2C | The manual describes it in words only | No schematic or measurement |

## Sources

- R.G. Keen, [The Technology of the Tube Screamer](http://www.geofex.com/Article_Folders/TStech/tsxtech.htm)
- Yeh, Abel and Smith, [Simplified, physically-informed models of distortion and overdrive guitar effects pedals](https://ccrma.stanford.edu/~dtyeh/papers/yeh07_dafx_distortion.pdf), DAFx 2007
- General Guitar Gadgets, [Tube Screamer project](https://generalguitargadgets.com/effects-projects/distortion/tube-screamer/) and [TS-808 schematic](https://generalguitargadgets.com/wp-content/uploads/ts-808.jpg)
- Electric Druid, [Tube Screamer tone control analysis](https://electricdruid.net/?p=66938)
- AMZ, [Fat mod table](https://www.muzique.com/lab/fatt.htm)
- Aion FX, [Tracing journal: Xotic AC Booster, RC Booster and Bass RC Booster](https://aionfx.com/blog/tracing-journal-xotic-ac-booster-rc-booster-and-bass-rc-booster/), with the [AC Booster](https://aionfx.com/app/files/schematics/xotic-ac-booster-trace-schematic.png) and [RC Booster](https://aionfx.com/app/files/schematics/xotic-rc-booster-trace-schematic.png) schematics
- Xotic, [RC Booster](https://www.xotic.us/effects/rc-booster-2/)
- ElectroSmash, [Dallas Rangemaster analysis](https://web.archive.org/web/2023/https://www.electrosmash.com/dallas-rangemaster), archived copy
- General Guitar Gadgets, [SD-1 schematic](https://generalguitargadgets.com/pdf/ggg_its8_sd1_sc.pdf) and [parts list](https://generalguitargadgets.com/pdf/ggg_its8_sd1_bom.pdf)
- PCBWay, [Boss SD-1 Super Overdrive schematic](https://www.pcbway.com/project/shareproject/BOSS_SD_1_Super_Overdrive_73bf1fa1.html)
- Bernard Duur, [Fulltone Full-Drive 2 MOSFET versions](https://bernardduur.blogspot.com/2024/01/fulltone-fulldrive-2-mosfet-versions.html)
- PedalPCB, [Triangulum](https://docs.pedalpcb.com/project/PedalPCB-Triangulum.pdf) and [Isosceles](https://docs.pedalpcb.com/project/PedalPCB-Isosceles.pdf)
