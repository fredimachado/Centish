# Architecture debugging

Most "the plugin does nothing" bugs are wiring: a value is right on one
side of a boundary and wrong, stale or absent on the other. Find the
boundary by checking the value at each step.

## A parameter has no effect on the audio

Follow it from the control to the samples:

1. **Declared?** It is in `soundor.config.ts` under `schema.parameters`, and
   `npx soundor gen --check` passes. Restart `dev` after config changes.
2. **Does the UI set it?** The control is bound (`parameter={parameters.x}`)
   or calls `parameters.x.set()`. Check with the Driver: drag the control,
   then read `plugin.parameter('Label').get()`; or in a UI test,
   `parameters.x.get()` after `userEvent`.
3. **Does the host see it?** `launchHost()`, `parameter('Label').set()`
   (normalized 0 to 1, or `{ plain: value }`), then `get()`: the value,
   text and range are as declared.
4. **Does the processor read it?** `ctx.params.x` is used in `process()`
   (snake_case: `wetMix` is `ctx.params.wet_mix`). A parameter only read in
   `prepare()` changes nothing until the next prepare.
5. **Does it change the output?** Process audio before and after setting
   it (`host.process()`), compare RMS. Remember the processor sees a new
   value from the next block, and smoothing delays the change.

The first step where the value is wrong is the bug.

## UI and controller

- A native method rejects: the promise's error names the method and
  carries the Rust `Err` message or panic. Read the `dev` terminal.
- A synchronous method blocks the UI: move slow work to an `async: true`
  method and `soundor::unblock` for blocking calls.
- State written in an async method is not visible: parameters, state and
  History are reached through `ctx.schedule(|ctx| …)` on the control
  thread, and the scheduled future must be awaited.
- The controller cannot reach the processor's fields: data goes through
  parameters, `audio: true` state, or resources.
- In UI tests, native methods are mocked (`mockNative`): a passing UI test
  says nothing about the Rust implementation; test it with
  `TestController`.

## Controller and processor

- A resource never arrives: it is published after `prepare()` only from
  the controller; `get()` is `None` until the first publication. Republish
  in `prepare()` from state so a reprepare or a new instance has it.
- Audio state does not change the sound: the field needs `audio: true`;
  changes arrive at the next block; arrays need a `maxLength` and longer
  values are refused (`try_set` returns why).

## Streams and visualizations

- Nothing arrives: the processor publishes (`ctx.streams.x.publish(v)`, or
  `buffer_mut()` then `commit(len)`; publishing more than `maxLength`
  publishes nothing and returns `false`). In a UI test,
  `publishStream` checks the UI side alone.
- Arrives but does not redraw: `useNativeStream` for markup; for drawing,
  `subscribe()` in an effect and redraw the canvas, not React state.
- Values look skipped: streams deliver the latest value at most once a
  frame by design; use a parameter or state for values that must all
  arrive.

## State restore and automation

- Values lost after reopening a session: they lived in React state or the
  controller's stores, which are not saved. Move them to `state` or a
  parameter. Test with `getState()`/`setState()` on `launchHost()`.
- Restored but the UI is stale: the UI must read current values
  (`useParameter`, `useStateValue`), and handle `state.onRestored`.
- Automation not shown: the UI keeps its own copy instead of subscribing.
- Automation recorded wrong: drags lack `beginGesture()`/`endGesture()`, or
  end on only one exit path.
- Old sessions sound different after an update: restore a document from
  the old release. Inspect `state.lastRestore()` or the report in the Rust
  controller's `restored` hook. Compare `savedVersion` and `currentVersion`,
  check `migrated` and `migrationError`, then inspect replaced and ignored
  values. Reproduce in the runtime; simulated restore does not run Rust.
- Only existing automation sounds different: compare parameter keys, ranges,
  mappings and choice lists. Host automation uses normalized positions and
  is not rewritten by a schema migration.
- A preset resets the wrong settings: check `preset` flags separately
  from `audio: true`. Reproduce with the plugin's preset selector and the
  host's preset menu separately: a host preset restores the full instance.

## Native versus web

The web runtime supports one main input and output, mono or stereo, has no
latency compensation, needs a user gesture before audio, and stores data
in IndexedDB per plugin id. The UI layout is the engine's in both, but
drawing differs (Skia versus the DOM), and fonts may differ. Compare the
two with screenshots and with processed audio (a small tolerance for
floating-point differences).

## Lifecycle and host integration

- Works in the Soundor VST3 host but not in a DAW: check behavior with the
  editor closed, at the DAW's sample rate and block size, with several
  instances, and after the DAW reloads the project. Run pluginval on the
  release build.
- Works until the editor reopens: UI-side state (timers, subscriptions)
  restarts with each editor; keep lasting data in parameters or state.
- On Linux, the controller's scheduled work runs while an editor is open
  or the host lends its run loop: do not depend on it for audio.

## Build and link failures

1. `npx soundor doctor`: a missing Rust target, linker, static C++ runtime
   or prebuilt adapter shows here.
2. `npx soundor gen`, then `cargo check --manifest-path lib/Cargo.toml`:
   most "build" failures are Rust compile errors.
3. The full native log: `.soundor/dev/build.log` (or the build's output).
4. Web builds compile the crate to `wasm32-unknown-unknown`: a dependency
   that does not support it fails there only. Check its features.
5. Version mismatches: `soundor` and `@soundor/config` must be the same
   release; runtimes declare the CLI releases they support. Keep the
   versions the scaffolder chose, and upgrade them together.
