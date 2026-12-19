# What Soundor supports

General audio plugin practice, and what Soundor implements.
Use the current [Soundor docs](https://soundor.dev/docs) for known limits.
Before relying on a capability or ruling it out, check the project's
installed packages and generated contract.

| Concept                           | General practice                     | Soundor                                                                                                           |
| --------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Plugin formats                    | VST3, AU, CLAP, AAX, LV2             | VST3 (Linux x86_64, macOS, Windows x64) and a web build; no AU, CLAP, AAX or LV2                                  |
| Cross-compiling                   | build all platforms from one machine | not supported: each platform builds its own VST3                                                                  |
| Plugin kinds                      | effect, instrument, MIDI effect      | `effect`, `instrument`; `midiEffect` is reserved and rejected by current runtimes                                 |
| Audio buses                       | main, sidechain, multi-out           | VST3: declared buses and layouts up to 7.1; web: one main in and out, mono or stereo                              |
| Parameters                        | normalized automation, text, groups  | typed parameters with mappings, steps, expression-based text, groups, `manual`, `readOnly`                        |
| Sample-accurate parameter changes | events within a block                | one value per block; smooth in the processor                                                                      |
| Bypass                            | host bypass parameter                | `role: 'bypass'` marks it; the processor implements it                                                            |
| Latency                           | report and update                    | fixed latency reported; dynamic latency reported as zero                                                          |
| Tail                              | report tail length                   | fixed, or dynamic through `ctx.report_tail_seconds`                                                               |
| MIDI                              | MIDI 1.0/2.0, SysEx                  | MIDI 1.0 channel messages, sample offsets, 1024-event buffers; no SysEx, no MIDI 2.0                              |
| Session state                     | opaque chunk                         | versioned schema, field-by-field restore with reports, Rust migrations                                            |
| Presets                           | factory and user presets             | config factory presets and built-in user preset files; no VST3 program list; DAW presets save full instance state |
| Undo                              | host or plugin undo                  | the plugin's History for parameter and state edits                                                                |
| UI to DSP data                    | lock-free queues                     | parameters, audio state, resources; no arbitrary queues                                                           |
| DSP to UI data                    | lock-free queues                     | read-only parameters, native streams                                                                              |
| Editor resizing                   | host-negotiated                      | `editor.resizable` (scales by default), `resize: 'layout'`, limits, `fit`                                         |
| Opening a web page                | system browser                       | `openURL()` (`soundor:host`) and `Link`, on user input; `http:`, `https:`, `mailto:`                              |
| Accessibility                     | platform APIs                        | UI Automation, AT-SPI, macOS bridge, ARIA on the web                                                              |
| GPU drawing                       | OpenGL, Metal                        | Canvas 2D (Skia) and WebGL 2 (ANGLE) in the native engine                                                         |
| Code signing                      | per-platform                         | macOS signing with an identity from the keychain; notarization is a separate step                                 |

When a user asks for something in the left column that the right column
lacks, say so plainly, offer the closest supported design, and note it as a
follow-up rather than building a workaround that fights the framework.
