# Centish

A mono guitar amp with a built-in cabinet, which you can swap for your own impulse responses, and an optional second performance. Its valve stages, tone controls and graphic equaliser follow the circuit of the MESA/Boogie Studio Preamp, with that preamp's front panel. The matched sound is the default. **Reset** restores it and turns **Double** off.

![Centish Studio Preamp with its rack and input controls at their defaults](docs/editor.png)

## Hear the difference

**Unmute the player** to hear the dry guitar first, then the same take through Centish at **0:08**. The amp is at its defaults except Bass 3, Middle 3, Lead Drive 7.5 and the 2200 Hz slider at -2.0, with **Double** switched on at a 12 ms **Spread**. Headphones make the stereo width easier to hear.

https://github.com/user-attachments/assets/050beeb9-a2d5-4d89-8a0a-13bce53c1755

## Play it

| Where | What to get |
| --- | --- |
| **In the browser** | [fredimachado.github.io/Centish](https://fredimachado.github.io/Centish/). Press Play for the dry DI, or choose **Microphone** or an audio file in the host settings. |
| **Standalone app** | [Releases](https://github.com/fredimachado/Centish/releases/latest): `Centish-<version>-<platform>-standalone.zip` |
| **VST3 plug-in** | [Releases](https://github.com/fredimachado/Centish/releases/latest): `Centish-<version>-<platform>-vst3.zip` |

The platforms are `windows-x64`, `macos-arm64` (Apple silicon), `macos-x86_64` (Intel) and `linux-x86_64`. Each release lists `SHA256SUMS` and signed build provenance: `gh attestation verify <file> --repo fredimachado/Centish`. The macOS zips are signed with a Developer ID and notarized by Apple; the Windows and Linux zips are not code-signed, so Windows may warn once. Each app's `Quick start.txt` says what to click.

### Play it in the browser

The page runs the same editor and the same Rust amp, compiled to WebAssembly in an AudioWorklet. Nothing is recorded or uploaded. The **Dry guitar DI** input plays the README's recording. **Guitar · low latency** is how an audio interface reaches the page: it uses the browser's default input device (choose it in the browser's microphone permission or the system's sound settings), asks for no echo cancellation, noise suppression or automatic gain, and asks for the lowest capture latency at the audio context's sample rate. **Microphone** is the same without the latency request. Wear headphones, and start with the volume low. The page is tested in Chromium, and loading impulse responses also in Firefox and Playwright's WebKit. It has not been tried in Safari.

The **Devices** button (bottom right) chooses the input and output the page uses, and remembers them in this browser; Chrome and Edge can send the amp to a chosen output, other browsers play through the system default. With an interface it also shows a level meter for every input channel and an **Input channel** list: play, see which channel moves, and choose it, so a guitar in Input 2 reaches the amp alone, or leave it on all channels mixed. Its **Latency meter** measures the browser's real round trip: cable an interface output to one of its inputs (volume down) or hold a microphone to the speaker, and Centish times short clicks coming back, to a fraction of a millisecond.

A browser cannot match a native app on latency: it plays through the operating system's shared audio path, which the page cannot change. In Chrome on a Windows PC, the low-latency input logged (open the console) a capture latency of 10 ms, a context buffer of 10 ms and an output latency of 32 ms, about 50 ms before whatever the interface's driver adds. macOS and Linux are usually lower. For live playing use the standalone app (**Centish Live** talks to the interface through ASIO on Windows, CoreAudio on macOS and ALSA on Linux) or a DAW, and keep the browser for trying the amp, recordings and quick auditions.

## Play it with an audio interface

The standalone app is **Centish Live** on every platform: it opens your interface directly, with the smallest delay the system allows, and plays your guitar through the amp. It has no file playback: use the browser version or a DAW for recordings.

- **Windows**: ASIO, below.
- **macOS**: unzip and open **`Centish Live.app`**; the plug-in is inside it. It plays through CoreAudio and asks once for the microphone, which is how an interface's input reaches the amp. It is signed and notarized, so it opens normally; if macOS ever refuses, Control-click it and choose Open.
- **Linux**: unzip and run **`./"Centish Live"`**, keeping the `Centish.vst3` folder beside it. It plays through ALSA, so close anything else holding the interface. Needs glibc 2.38 or newer (Ubuntu 24.04, Debian 13, Fedora 39) and an X11 or XWayland display.

On all three, choose your interface in the **Audio interface** list, play into Input 1 or 2, and choose the **Buffer**: a smaller number is a smaller delay. The line beside the list shows the level in and out, or why there is no audio. **Size** scales the window and the amp, and so does dragging the amp's bottom right corner. Each platform's `Quick start.txt` has the details; the rest of this section covers Windows and ASIO.

### Windows: live guitar through any ASIO interface

Unzip the Windows standalone zip and open **`Centish Live.exe`** with your audio interface connected and its ASIO driver installed. Keep the `Centish.vst3` folder beside it. Live needs a driver with at least two inputs and two outputs. If one ASIO driver is installed, Live uses it and starts playing immediately. With several, choose your interface in the **Audio interface** list; Live remembers it.

1. Plug the guitar into **Input 2** (the amp starts there; switch to Input 1 at the bottom) and your headphones into the interface. Start with the headphone level low. Turn the interface's monitor mix fully toward the computer so the clean hardware monitor stays out of the mix.
2. The bottom bar shows the rate, outputs and driver-reported input plus output latency. A good starting setup is **44.1 kHz, 128 samples, Input 2 → outputs 1/2**. The input selector sends one channel to the amp at full level. Leave the amp Input trim at 0 dB to start.
3. Keep Double off to hear just the main amp. Double adds a second, intentionally later voice on the right. **Mute** silences both outputs. **Bypass** plays the dry guitar through the software.

If timing feels loose, try 64 samples if offered. If you hear clicks, return to 128 or try 256. Changing buffers restarts the stream briefly. Close Live to release the driver for a DAW.

**Session recall** is automatic. Closing Live normally saves every amp control, Input, Gate, Output, Cab, the impulse responses you loaded, Double, Spread, Bypass, Oversampling, the audio interface, input channel, Mute, the window size and last working buffer to `Live.xml` in `%APPDATA%\Centish` (`~/Library/Application Support/Centish` on macOS, `~/.config/Centish` on Linux). The saved amp state includes both complete Input sets. Live restores it before starting audio. The sample rate follows the driver. Live uses the driver's preferred buffer on first launch, when you switch drivers, or when the saved size is unavailable. If the interface is disconnected, Live keeps the previous driver and buffer for the next connection. A session saved by an earlier build has no driver: with several installed, choose yours once.

**Reset** restores the amp defaults and the built-in cabinet, and leaves routing and Mute alone. If the bottom button says **Unmute**, click it to resume monitoring. For a completely fresh start, close Live and rename `Live.xml` to `Live.backup.xml`. DAW plug-in instances have independent settings.

### Recordings and DAWs

Centish Live plays a guitar. To audition a recording, use the browser version or a DAW.

Live defaults to Soundor's CPU renderer to avoid a blank editor observed with ANGLE on Windows. This choice is local to the app. It leaves ASIO and the DAW's rendering settings alone. If a DAW also shows a blank editor, try setting `SOUNDOR_RENDERER=cpu` for that DAW process before launching it.

- **Use a DAW** by copying the entire `Centish.vst3` bundle to a scanned VST3 location such as `C:\Program Files\Common Files\VST3`, then rescanning. The [Soundor VST3 guide](https://soundor.dev/docs/vst3-runtime) covers the runtime. No system-wide plugin installation is part of this build.

## Dial in the sound

The editor opens at 1200 × 768 and scales from 900 × 576 to 3600 × 2304. The rack keeps all seven amp knobs, channel switches and five-band graphic EQ in view. Click the EQ lever to cycle modes or select In, Out or Auto directly. The illuminated **CAB** push button below the rack switches the cabinet on and off.

| Control | Default | What to listen for |
| --- | --- | --- |
| Input | 0 dB | Match pickup level before adjusting drive: full scale is 1.5 V at the amp's input jack. The supplied DI peaks near −2 dBFS. A guitar on just one side of a stereo device loses 6 dB when averaged. |
| Gate | −40 dB | Noise gate on the guitar after Input, before both voices. Sets the level in dBFS above which the gate is fully open, from −90 to −20 dB, with −90 shown as Off. Below the threshold it attenuates softly across an 11.3 dB knee rather than switching hard; the light beside the knob glows while the gate is open and stays dark at Off. Raise it to quiet noisy pickups, or lower it (or set Off) so soft passages and sustained notes ring out. |
| Input Boost | Off | Switches the selected side's linear input boost in after the shared gate and before that side's amp voice. Leaves the gate detector and input meter untouched. |
| Boost Type | Neutral | Voicing of the input boost: **Neutral** (flat gain), **T808** (Tube Screamer hump near 790 Hz, tight bass), **Super OD** (SD-1, higher hump near 930 Hz and tighter low end), **AC Boost** (wider mid push near 650 Hz) or **Treble Boost** (Rangemaster 2.65 kHz high-pass). Each curve is linear, derived at minimum pedal drive, and peaks at 0 dB before Boost Level; the valves supply the distortion. |
| Boost Level | 12 dB | Clean gain added on top of the selected boost voicing, from 0 to 24 dB in 0.1 dB steps. Editable while the boost is off. |
| Input EQ | Off | Switches the selected side's linear pre-valve equaliser in before its first valve. Leaves the gate detector and input meter untouched, rests with zero filter work once its off fade finishes, and keeps all seven stored settings when turned off. |
| EQ Type | Peaking | Shape of the input EQ band: **Peaking** (bell boost or cut), **Low Shelf** or **High Shelf**. Shelves pass through half their gain at EQ Frequency; Q 0.707 has no overshoot and higher Q adds resonance. |
| EQ Frequency | 1000 Hz | Centre or corner frequency of the input EQ band, from 20 to 20000 Hz (logarithmic). Also draggable horizontally on the response graph's band handle. |
| EQ Q | 0.707 | Width of the peaking band or resonance of the shelves, from 0.1 to 4 (logarithmic). Adjust it on the knob or with the mouse wheel over the selected band marker; hold Shift for fine steps. |
| EQ Gain | 0.0 dB | Boost or cut of the input EQ band, from −12 to +12 dB in 0.1 dB steps (0 dB bypasses the band). Also draggable vertically on the response graph's band handle. |
| Low Cut | Off | First-order (6 dB/octave) high-pass filter from 20 to 1000 Hz (logarithmic), with 20 Hz shown as Off. |
| High Cut | Off | First-order (6 dB/octave) low-pass filter from 1000 to 20000 Hz (logarithmic), with 20000 Hz shown as Off. |
| Definition | 0.0 | First-order spectrum tilt pivoted at 1 kHz, from −10 to +10 in 0.1 steps (±6 dB at the ends). Positive values brighten highs and trim lows so upper harmonics drive the valves harder; negative values do the reverse. |
| Volume | 5.5 | The first gain control, after the tone controls. It sets how hard every later valve is driven, in both modes. |
| Treble | 8.0 | Treble, Bass and Middle sit between the first two valves, before the overdrive, so they change how the distortion behaves as well as the tone. Treble also feeds the drive: lower it and the lead sound loses gain. |
| Bass | 2.0 | Too much thickens the lead sound into mud, as on the amp: the low strings swell instead of punching. Add low end with the 80 Hz slider instead. |
| Middle | 4.0 | The body of the notes going into the overdrive. |
| Lead Drive | 5.0 | Gain into the two extra valves of Lead mode. Back it down if the chord loses string definition. |
| Lead Master | 3.5 | Level of Lead mode alone, to balance it against Rhythm. |
| Master | 4.0 | Level of the whole preamp. It is a plain volume: the speaker stage does not change with it. |
| Lead | On | Lead mode. Off is Rhythm: the cleaner path around the two overdrive valves. |
| Rhythm Bright, Lead Bright, Lead Fat | Off | The amp's three voicing switches. Rhythm Bright is a capacitor across Volume: it works in both modes, does more the lower Volume is set and nothing at 10. Lead Bright adds gain to the upper range of the overdrive. Lead Fat lowers where Treble starts. |
| EQ | In | The five-band graphic equaliser after the valves. Auto switches it in with Lead, as the amp's footswitch does. |
| 80, 240, 750, 2200, 6600 Hz | +9.5, −0.5, −8.0, −5.5, +7.0 | The equaliser's sliders, from −10 to +10. This V shape is what scoops the sound: the valves before it are not scooped. |
| Output | 0 dB | Sets listening level after the amp and cabinet. |
| Oversampling | 8x | How many times the session's rate the valves run at. 16x is cleaner in the highs under heavy drive and costs nearly twice the processor time; 4x costs about half. |
| Cab | On | Switches the cabinet on both voices: the built-in cabinet and microphone sound, or the [impulse response you loaded](#load-your-own-cabinet). Turn it off to feed an external cabinet IR. |
| Double | Off | Adds a separately processed voice. Use stereo output for width. |
| Spread | 6 ms | How far behind the first voice Double's plays, from 3 to 20 ms. Its timing drifts around this by about 30 percent either way. Short settings sound tight; long ones wider and looser. |
| Bypass | Off | Crossfades to the dry input. The dry DI can peak higher than the amp. |

The default bus takes a mono guitar and sends the first voice to both outputs while Double is off. Stereo input is averaged before the amp. With Double on, the first voice uses Left Input settings and stays left; the delayed second voice uses Right Input settings and plays right. A one-output host receives a level-compensated sum. For two recorded performances, run one instance per track with Double off and pan them apart.

### Left and Right Input

Above the input response graph you’ll find **L | R** and the two copy buttons. **L | R** selects which complete Input set you edit: Input Boost, Boost Type, Boost Level, Input EQ, EQ Type, EQ Frequency, EQ Q, EQ Gain, Low Cut, High Cut and Definition. The Input rows above give the defaults and ranges for either side. Each side has its own boost and EQ switches; there is no shared master switch. With **Double** off, only Left is heard. Right stays stored and editable, with an inactive appearance and an explanation below the input EQ controls.

**Copy L → R** and **Copy R → L** copy exactly those eleven values to the destination as one undoable edit. The editing selection is local to the editor and starts on Left when the editor is recreated. It is neither saved nor automated. The existing unsuffixed host parameter names control Left; the eleven new Right parameter names carry the ` R` suffix, such as **Input Boost R** and **EQ Q R**. Centish declares 47 parameters.

The graph shows the selected side's response and one draggable band marker. The faint other-side curve has no marker or interaction. Both curves follow their own stored settings and EQ switches, even with Double off; an EQ switched off shows a flat response. Drag the selected marker for Frequency and Gain. The mouse wheel adjusts Q only over that marker, with Shift for fine steps, and remains usable while EQ or Double is off.

For example, turn Double on, select L and enable T808 at 12 dB with a Peaking EQ at 1000 Hz, Q 1.4 and +6 dB. Select R and enable Super OD at 9 dB with a High Shelf at 3000 Hz, Q 0.707 and −3 dB. The first voice gets the Left boost and bell; the second gets the Right boost and shelf.

Old sessions and presets give their saved Input values to both sides when loaded, separately for each saved A/B setup. Existing Right values, including Off and zero, are kept. Existing host automation lanes control Left afterwards; automation is not automatically duplicated to Right.

### Presets, A/B and undo

The top toolbar holds presets, A/B, undo, redo, Reset, meters and Bypass.

- **Preset** lists seven factory presets: Default (the sound matched to the reference recording), Clean Rhythm, Edge of Breakup, Open Crunch, Singing Lead, Deep Scoop and No Equaliser. The arrows step through them. A preset sets the amp's front panel — Volume through the equaliser sliders, plus both complete Left and Right Input sets; all seven factory presets keep both boosts off at Neutral and 12 dB, and both Input EQs off and neutral — and leaves Input, Gate, Output, Cab, Double, Spread, Bypass and Oversampling alone. A dot beside the name means the panel has changed since the preset was loaded. Each preset's Master is set so that the supplied DI comes out as loud as Default. The presets are in the plug-in's own menu, and a DAW's preset list does not show them.
- **Save** is the disk button beside the arrows. It saves the front panel as a preset of your own and asks for a name, starting from the current preset's. A new name makes a new preset, listed under **User** in the menu. The name of one of your own presets replaces that preset with the current settings. Factory presets never change: saving under a factory name makes a preset of your own with that name. Your presets are files in `Centish/Centish/Presets` in your Documents folder, shared by the plug-in and Live. To remove one, delete its file. In the browser they are kept in the page's storage in that browser.
- **Compare** keeps two setups of the front panel, A and B. B starts as a copy of A. Each A/B setup keeps both complete Input sets and its own preset, and the copy button puts the setup showing over the other one. Both are saved with the session.
- **Undo** and **Redo** cover every edit. A knob or slider move, a switch, a preset, an A/B switch or copy, either Input-side copy, and Reset are one step each. So are loading a cabinet impulse response, changing its level, going back to the built-in cabinet, linking and unlinking. A Q wheel gesture over the selected marker is one step. Dragging the Input EQ graph's band handle adjusts Frequency and Gain together and records one undo step per changed axis (two steps for a diagonal drag, one for a horizontal or vertical drag); pressing Escape cancels the drag without recording an edit. Ctrl+Z undoes, and Ctrl+Shift+Z or Ctrl+Y redoes (Cmd on macOS). The history is not saved with the session.

**Reset** puts every control back to its default in the A/B setup showing, including both complete Input sets and the controls presets leave alone, and selects Default. It also puts both sides back on the built-in cabinet, which A and B share. The L/R editing selection does not limit Reset.

### Load your own cabinet

Click **Load IR** in the strip under the rack and choose a WAV impulse response, mono or stereo. It takes the place of the built-in cabinet, at a level matched to it. **Built-in** goes back. **LINK L/R** gives each of Double's two voices a response of its own.

Centish saves the response inside the session, so you can move or delete the WAV afterwards. Presets and A/B leave it alone. **Reset** brings back the built-in cabinet.

**Before you go back to Centish 0.11.0,** read [this warning](docs/impulse-responses.md#before-you-go-back-to-an-older-version). That version does not know about loaded responses. Change anything there and save, and they are gone for good, without a message. Playing a project that automates a Centish control counts as a change.

[Cabinet impulse responses](docs/impulse-responses.md) covers the files that work, levels, the messages and where it has been tried.

### Use an external cabinet impulse response

Centish [loads impulse responses itself](#load-your-own-cabinet). To use another loader instead, insert **Centish → IR loader** on the guitar track in your DAW. Turn **Cab** and **Bypass** off, load a guitar cabinet IR in the second plug-in and set its mix to 100% wet. For Double, use a loader that processes left and right independently. A mono loader will collapse the stereo width. Set the loader's output to taste.

Cab off keeps the gate, driven amp, tone controls, Double, compression and output trim. The unfiltered amp is bright on its own. Centish Live hosts no other plug-in, so an external loader needs a DAW. Leave Cab on when monitoring directly unless you're using an external cabinet processor. Reset turns Cab back on.

## Local calibration previews

The two [audio examples](#hear-the-difference) are in `docs/audio`. The album reference and the following local `previews` files stay out of Git and the Windows package.

| File | Contents |
| --- | --- |
| `Reference-then-Double.wav` | Reference, Double, reference, Double. Each excerpt lasts 2.4 seconds at its original level. |
| `Mono.wav` | The full DI through the release plugin at defaults, 24-bit mono. |
| `Double.wav` | The same performance with Double enabled, 24-bit stereo. |
| `Two-performances.wav` | The DI's two passes through the mono amp, aligned at the first chord and adjusted once at the muted change, panned left and right. |

[Calibration notes](docs/tone.md) cover the measurements, recording differences and sources.

## Build and test

This project uses [Soundor](https://github.com/soundor/soundor) 0.23.0, its VST3 runtime 0.4.0, its web runtime 0.20.0, the native host 0.3.3 and Components 0.9.0. All six [Soundor skills](https://github.com/soundor/skills/tree/9aac6f93d8dffe7b1093dce48b8383aa2cb11fe2/skills) and their references are installed under `.agents/skills` at that revision, with the upstream MIT license.

For a fresh checkout use Node 24.11 or newer on the 24.x line, npm, stable Rust for Windows MSVC, Visual Studio C++ Build Tools with the Windows SDK, and the .NET Framework 4.x C# compiler. The first build downloads Soundor’s prebuilt engine and adapter. The web build also needs Rust's `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`). On macOS and Linux a plain C++ toolchain replaces the Windows pieces: Command Line Tools, or `build-essential`.

```powershell
npm ci
npm run gen
npm run doctor
npm run dev
```

Close the app before replacing the packaged files. Use `npm run build` for only the VST3. To build the Windows standalone app, install the Visual Studio C++ CMake tools and Git, then run

```powershell
npm run package:win
npm start
```

```powershell
npm run build:web
npm run serve:web
npm run test:e2e
```

`build:web` writes the browser version to `.soundor/dist/web`; `serve:web` serves it below `/Centish/` at `http://localhost:4174/Centish/`, as GitHub Pages does, and `test:e2e` drives it in Chromium, and the impulse responses in Firefox and WebKit as well (`npx playwright install chromium firefox webkit` once). On macOS and Linux (with CMake, a C++ compiler and, on Linux, JUCE's usual development packages for ALSA, X11 and FreeType), `npm run build:vst3 && npm run package:unix` builds Live and stages the standalone app in `staging/Centish` with `standalone/package.sh`; it then runs `Centish Live --check`, which loads the plug-in and tests the session recall without opening an audio device.

`npm start` opens Centish Live from `staging/Centish` on Windows, which `npm run package:win` lays out around the plug-in: this is also the Windows standalone zip, and `standalone/package.sh` makes the macOS and Linux ones. Live's source lives in `standalone/asio` and is licensed under the [AGPL-3.0](standalone/asio/LICENSE). It uses the [JUCE modules at the pinned revision](https://github.com/juce-framework/JUCE/tree/70ab2dbca5af5768dea1c1c2de71cff9f74e7c85) under the [AGPLv3 option](https://github.com/juce-framework/JUCE/blob/70ab2dbca5af5768dea1c1c2de71cff9f74e7c85/LICENSE.md). CMake fetches them under `work`. See the [dependency notices](https://github.com/juce-framework/JUCE/blob/70ab2dbca5af5768dea1c1c2de71cff9f74e7c85/JUCE.spdx.json) including Steinberg ASIO and VST3. The Soundor amp has no JUCE dependency, and `Centish.vst3` is a separate work.

To verify the ASIO player's processing and recall with no hardware or playback, run

```powershell
$check = Start-Process '.\staging\Centish\Centish Live.exe' -ArgumentList '--check' -Wait -PassThru
Get-Content 'staging/Centish/Centish Live check.log'
if ($check.ExitCode) { throw 'Centish Live check failed' }
```

This sends an impulse into Input 2 at 44.1 and 48 kHz in 64, 128 and 256 sample blocks. It checks for finite, identical stereo output and signal within the first block. A physical loopback measurement would be needed to establish actual interface round-trip time. The same check saves a temporary session, restores it into a fresh plug-in instance and verifies all controls, invalid settings recovery and buffer selection. It leaves your Live settings untouched.

The TypeScript editor lives in `src/app/app.tsx`, parameters and buses in `soundor.config.ts`, and the audio processor in `lib/src`. Soundor regenerates `.soundor`.

```powershell
npm run typecheck
npm test
npm run test:rust
npm run test:vst3
npm run lint:rust
npm run check
```

The native editor tests need a desktop. The release test uses SDL's dummy device. To capture the editor after the debug build, run `node tools/look.mjs`.

## Recreate the previews

With FFmpeg and FFprobe on PATH, render the included DI through the packaged plugin to create `previews/Mono.wav` and `previews/Double.wav`.

```powershell
node tools/render.mjs docs/audio/dry-di.wav
```

The optional comparison step needs NumPy, SciPy and a local copy of the original reference. Its timing markers are specific to those recordings.

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install numpy scipy
.venv\Scripts\python tools/compare.py "$HOME\Downloads\Reference.flac"
```

For fast DSP experiments, `cargo run --release --manifest-path lib/Cargo.toml --example render -- in.raw out.raw 44100 double=1 leadDrive=6` accepts mono float32 little-endian PCM and returns interleaved stereo in the same format.

## Releases and CI

Pull requests run [Verify](.github/workflows/verify.yml): types, the UI and Rust tests, rustfmt and Clippy, the VST3 and standalone app on Windows, macOS (both CPUs) and Linux, pluginval, the Debug VST3 in the host under Xvfb, and the web build in Chromium, with the impulse responses in Firefox and WebKit as well. Commits use [Conventional Commits](https://www.conventionalcommits.org). [Release](.github/workflows/release.yml) opens a release pull request from them; merging it publishes the zips, `SHA256SUMS` and provenance, and deploys the browser version. [RELEASING.md](RELEASING.md) has the details, including the repository settings it needs.
