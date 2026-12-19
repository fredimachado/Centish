---
name: soundor-plugin-architecture
description: Makes the structural decisions of a Soundor audio plugin. Decides what belongs in the UI, the Rust controller and the Rust processor, and whether a value is a parameter, persistent state, a native stream, an audio resource, a native method or UI state; covers stable parameter ids, ranges and mappings, automation and gestures, saving and restoring sessions, presets, backward compatibility, channel layouts, MIDI, latency, bypass, instances and the plugin lifecycle. Use when designing a plugin, adding a parameter or feature, or changing anything a saved session, a DAW or another layer depends on.
license: MIT
metadata:
  author: soundor
  repository: https://github.com/soundor/skills
---

# Soundor plugin architecture

Decide where each piece of a plugin lives before writing it. A wrong choice
compiles and even works on first try, then breaks automation, loses users'
sessions, or glitches the audio.

## Work from the installed version

This skill is aligned with Soundor 0.23 (`soundor`, `@soundor/config`,
`@soundor/react` and the test packages at 0.23). Check what the project
has with `npm ls --depth=0`.

- **Stay on these versions.** Start new projects with them, and do not
  upgrade a project past them (to Soundor 0.24) on your own, even when a
  newer release exists; patch releases (0.23.x) are fine. If the user asks
  for a newer release, tell them this skill was written for 0.23 before
  you go on.
- **A project on an older or newer version**: work on it as it is, without
  changing its versions unless the user asks, and tell them that this skill
  is aligned with 0.23, so something it describes may be missing or work
  differently in their version.
- **Use exactly the API of the installed packages**, not what you remember
  of Soundor and not only this skill's examples: confirm every call against
  the project's packages, as below.

Soundor is pre-1.0; mechanisms are added and refined between minor
releases. Before relying on one, check the installed CLI help, package
declarations and comments, shipped code, or the generated contract under
`.soundor/generated/` (written by `npm run gen`). Use the current
[Soundor docs](https://soundor.dev/docs) to plan and check known limitations.
If local files don't answer a version-specific question, check the GitHub
release tag for that package's installed version.
[What Soundor supports](references/support.md)
separates general plugin practice from what Soundor implements; never
promise a capability the installed version lacks.

## The three layers

| Layer      | Where                   | Thread                 | Does                                                           |
| ---------- | ----------------------- | ---------------------- | -------------------------------------------------------------- |
| UI         | `src/`, React           | UI thread, editor only | Shows and edits; exists only while the editor is open          |
| Controller | `lib/src/controller.rs` | control thread         | Native methods, async work, loading data, publishing resources |
| Processor  | `lib/src/processor.rs`  | audio thread           | Audio and MIDI, under a deadline, every block                  |

- The **processor** never waits for anything. It reads parameters, audio
  state and resources, and writes audio, MIDI, read-only parameters and
  streams.
- The **controller** exists once per plugin instance, editor open or not.
  It has the same parameters, state, History and presets as the UI, and
  can publish audio resources. It cannot reach the processor's fields.
- The **UI** can close at any moment and reloads on every change during
  development: React state is lost each time. Anything that must survive
  belongs in a parameter, state, or storage.

## Choose the mechanism

| The value…                                                       | Use                               |
| ---------------------------------------------------------------- | --------------------------------- |
| is a control the DAW can automate or show (gain, cutoff, mode)   | `schema.parameters`               |
| is a control hosts must not automate (oversampling factor)       | parameter, `access: 'manual'`     |
| is measured by the processing and shown to the host (GR meter)   | parameter, `access: 'readOnly'`   |
| is session data that is not a single number (band list, names)   | `schema.state`                    |
| is session data the processor needs (a step pattern, a mode)     | `schema.state` with `audio: true` |
| changes constantly and the UI shows its latest (level, spectrum) | `native.streams`                  |
| is large immutable data the processor reads (wavetable, IR)      | `native.resources`                |
| is a request from the UI that does work (load a file, analyze)   | `native.methods`, async when slow |
| is a notification from native code to the UI                     | `native.events`                   |
| is a user preference shared by every instance                    | `soundor:storage`                 |
| is a factory or user preset                                      | `soundor:presets`                 |
| is a file the plugin manages (samples, impulse responses)        | `soundor:fs`                      |
| only matters while the editor is open (hover, selected tab)      | React state                       |

[How the layers communicate](references/communication.md) gives each
mechanism's threads, timing, cost, and whether it is saved, automated,
part of presets and undoable.

## Rules that protect users' sessions

1. **Keep plugin and parameter ids stable.** A new `plugin.id` creates a
   different plugin. A new parameter key orphans existing automation and
   host mappings. Labels can change without changing identity.
2. **Review saved values and automation separately.** Sessions save plain
   values, including choice option values. Bump `schema.version` and write
   a Rust migration when an older document needs its values moved or
   converted. Automation uses normalized positions: changing a range,
   mapping, or choice list (even appending) can change what it plays.
3. **The processor owns smoothing.** Parameters arrive once per block;
   ramp or filter them in the processor, never in the UI.
4. **Gestures wrap drags.** `beginGesture()` on press, `set()` while
   moving, `endGesture()` on every exit path. Discrete changes need no
   gesture.
5. **Restoration is the normal path.** Every instance can be created,
   restored from a session, prepared at any sample rate and block size,
   reset and destroyed, with no editor ever opened.

[Parameters](references/parameters.md) covers types, ranges, mappings, text
formatting, groups, bypass and automation.
[State, presets and compatibility](references/state-and-compatibility.md)
covers saving, restoring, presets, History and changing a released plugin.

## Lifecycle, layouts and timing

- `prepare()` gets the sample rate, the maximum block size, the negotiated
  layout and current parameters; it may run again at any time. Allocate
  here.
- `process()` gets any block size up to the maximum, including zero.
- `reset()` clears signal history (delay lines, filter state, voices)
  without freeing.
- Each instance is separate: no globals, no statics with mutable DSP state.

[Lifecycle](references/lifecycle.md) covers channel layouts and buses, MIDI,
latency and tail, bypass, threads, multiple instances and the editor's
lifecycle.

## Before you finish

- [ ] Every value is in the layer and mechanism the tables above give.
- [ ] Schema changes preserve older saved values as intended, and changes
      affecting automation or host mappings have been reviewed separately.
- [ ] The processor never waits on the UI or the controller.
- [ ] The plugin works with the editor never opened: parameters,
      automation and restored state all reach the audio.
- [ ] Tests cover what a saved session relies on (the `soundor-testing`
      skill says how), and the claims you make about host behavior were
      checked against the installed version.
