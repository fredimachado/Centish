# Centish

A mono guitar amp with a built-in cabinet and an optional second performance. The matched sound is the default. **Reset** restores it and turns **Double** off.

![Centish editor](docs/editor.png)

## Play it on Windows

Open **`release/Centish.exe`**. Keep the adjacent `host` and `Centish.vst3` folders with it. The launcher starts the release plugin in Soundor’s native host. No DAW, development server or Node installation is needed to play the packaged version.

- **Audition a DI** by dropping a WAV, FLAC or MP3 onto the executable and pressing Play. The file loops. For the supplied DI, leave both trims at 0 dB and engage Double for the album comparison.
- **Play live** by choosing your interface for Centish in **Windows Settings → System → Sound → Volume mixer → Apps**. If Centish is missing, open the settings panel in the host and click **Start audio** to make it appear. Use headphones, start with low monitor volume and press Play. Soundor calls the live source *Microphone*. Disable hardware direct monitoring if the dry guitar bleeds through.
- **Use a DAW** by copying the entire `release/Centish.vst3` bundle to a scanned VST3 location such as `C:\Program Files\Common Files\VST3`, then rescanning. The [Soundor VST3 guide](https://soundor.dev/docs/vst3-runtime) covers the runtime. No system-wide plugin installation is part of this build.

The standalone host processes at 48 kHz in blocks of up to 128 frames and follows the Windows audio routing for the app. On this machine, Centish is set to IK Multimedia AXE I/O Line In 1/2 and Line Out 1/2. Turn the hardware Monitor knob toward DAW to hear the processed guitar through the headphones. Those settings describe the processor, not a measurement of interface latency. Use the VST3 in a DAW for ASIO, input channel selection and session recall.

## Dial in the sound

| Control | Matched setting | What to listen for |
| --- | --- | --- |
| Input | 0 dB | Match pickup level before adjusting drive. The supplied DI peaks near −2 dBFS. A guitar on just one side of a stereo device loses 6 dB when averaged. |
| Gain | 4.0 | Sets the drive into two asymmetric stages. Back it down if the chord loses string definition. |
| Bass | 5.0 | Changes the weight around 132 Hz after the distortion. |
| Mid | 5.0 | Fills or deepens the scoop around 720 Hz. |
| Treble | 5.0 | Moves the pick attack around 2.1 kHz. |
| Presence | 5.0 | Controls the upper edge around 4 kHz. |
| Output | 0 dB | Sets listening level after the amp and cabinet. |
| Double | Off | Adds a separately processed voice. Use stereo output for width. |
| Bypass | Off | Crossfades to the dry input. The dry DI can peak higher than the amp. |

The default bus takes a mono guitar and sends the same sample to both outputs. Stereo input is averaged before the amp. With Double on, the original amp stays left and the second plays right. A one-output host receives a level-compensated sum. For two recorded performances, run one instance per track with Double off and pan them apart.

## Listen and compare

The local `previews` folder contains four files. The original recordings and previews are excluded from Git and from the Windows package.

| File | Contents |
| --- | --- |
| `Reference-then-Double.wav` | Reference, Double, reference, Double. Each excerpt lasts 2.4 seconds at its original level. |
| `Mono.wav` | The full DI through the release plugin at defaults, 24-bit mono. |
| `Double.wav` | The same performance with Double enabled, 24-bit stereo. |
| `Two-performances.wav` | The DI's two passes through the mono amp, aligned at the first chord and adjusted once at the muted change, panned left and right. |

[Calibration notes](docs/tone.md) cover the measurements, recording differences and sources.

## Build and test

This project uses [Soundor](https://github.com/soundor/soundor) 0.23.0, its VST3 runtime 0.4.0, the native host 0.3.3 and Components 0.9.0. All six [Soundor skills](https://github.com/soundor/skills/tree/9aac6f93d8dffe7b1093dce48b8383aa2cb11fe2/skills) and their references are installed under `.agents/skills` at that revision, with the upstream MIT license.

For a fresh checkout use Node 24.11 or newer on the 24.x line, npm, stable Rust for Windows MSVC, Visual Studio C++ Build Tools with the Windows SDK, and the .NET Framework 4.x C# compiler. The first build downloads Soundor’s prebuilt engine and adapter.

```powershell
npm ci
npm run gen
npm run doctor
npm run dev
```

Close the dev host before packaging. Use `npm run build` for only the VST3, or the following for both outputs.

```powershell
npm run package:win
npm start
```

The TypeScript editor lives in `src/app/app.tsx`, parameters and buses in `soundor.config.ts`, and the audio processor in `lib/src`. Soundor regenerates `.soundor`. The C# launcher speaks the [pinned host protocol](https://github.com/soundor/soundor/tree/d4b36e7a192be557fbfeeca14c4ed44e3c25d215/hosts/vst3-host) and checks its protocol version at startup.

```powershell
npm run typecheck
npm test
npm run test:rust
npm run test:vst3
npm run test:release
cargo clippy --all-targets --manifest-path lib/Cargo.toml -- -D warnings
cargo fmt --check --manifest-path lib/Cargo.toml
```

The native editor tests need a desktop. The release test uses SDL's dummy device. To capture the editor after the debug build, run `node tools/look.mjs`.

## Recreate the previews

With FFmpeg and FFprobe on PATH, run the packaged plugin on the DI using the command below. The optional comparison step needs NumPy and SciPy. Its timing markers are specific to the original two files.

```powershell
node tools/render.mjs "$HOME\Downloads\My DI audio.flac"
python -m venv .venv
.venv\Scripts\python -m pip install numpy scipy
.venv\Scripts\python tools/compare.py "$HOME\Downloads\Reference.flac"
```

For fast DSP experiments, `cargo run --release --manifest-path lib/Cargo.toml --example render -- in.raw out.raw 44100 double=1 gain=4` accepts mono float32 little-endian PCM and returns interleaved stereo in the same format.
