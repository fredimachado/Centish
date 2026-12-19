---
name: soundor-dsp
description: Implements real-time-safe audio processing in Rust for Soundor plugins. Covers filters, gain, distortion, delays, synthesis, metering and FFT analysis with parameter smoothing, any sample rate and block size, numerical stability and allocation-free processing, using FunDSP and RustFFT where they help. Use when writing or changing lib/src/processor.rs or code it calls, adding a DSP dependency, fixing clicks, distortion, NaNs or CPU spikes, or writing numerical tests of audio output.
license: MIT
metadata:
  author: soundor
  repository: https://github.com/soundor/skills
---

# Real-time DSP for Soundor plugins

The processor in `lib/src/processor.rs` runs on the audio thread, inside a
deadline the host sets: a 128-sample block at 48 kHz must be done in well
under 2.7 ms, every time, while the DAW runs other plugins. Late output is a
dropout the user hears. Correct and predictable both matter; fast on
average does not.

## Confirm the processor API first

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

Take the API from the project, not from memory. Run `npm run gen`, then read
the generated SDK in `.soundor/generated/rust/soundor/src/` (`prelude.rs`,
`context.rs`, `testing.rs`, and the generated parameters), and the crate's
existing `lib/src/processor.rs` and `lib/tests/`. Use the current
[processor guide](https://soundor.dev/docs/rust-processor) for examples and
limitations, and verify them against the generated SDK. If local files
don't answer a version-specific question, check the matching GitHub
release tag for the installed `soundor` package. The processor shape is:

```rust
use soundor::prelude::*;

#[derive(Default)]
pub struct PluginProcessor { /* DSP state */ }

impl Processor for PluginProcessor {
    fn prepare(&mut self, ctx: &PrepareContext) { /* allocate, design */ }
    fn process(&mut self, ctx: &mut ProcessContext) { /* every block */ }
    fn reset(&mut self) { /* clear history, keep capacity */ }
}
```

`ctx.params.<id>` holds each parameter, typed, once per block, with the
id in snake_case (`wetMix` is `ctx.params.wet_mix`; streams likewise);
`ctx.audio.channels()` yields each channel's samples in place;
`ctx.streams`, `ctx.publish`, `ctx.state`, `ctx.resources` and `ctx.midi`
connect the rest.

For saved DSP settings that aren't parameters, declare bounded fields in
`schema.state` with `audio: true`. The processor reads the restored values
through its usual block snapshot. Keep document migrations in the Rust
crate's migration function, outside `process()`, and rebuild derived DSP
resources from the restored settings.

## The real-time rules

`process()` and `reset()` must never:

- allocate or free heap memory (including growing a `Vec`, `collect()`,
  `format!`, `to_string()`, `Box::new`, cloning a `Vec`, or dropping the
  last `Arc` or `Box` of anything);
- lock a mutex or `RwLock`, wait on a channel, sleep, spawn or join a thread;
- do file or network I/O, log or print (`println!`, `dbg!`, `log` macros);
- run unbounded loops or retries, or work whose cost depends on input
  rather than the block size;
- build FFT plans, DSP graphs, filter tables or other expensive setup;
- panic: index out of bounds, `unwrap()` on `None`, integer overflow in
  debug builds, division by zero in integer code.

Rust's memory safety does not make code real-time safe: safe Rust allocates
and locks freely. Do all preparation in `prepare()`, which runs off the
audio thread and may run again at any time.
[Real-time safety](references/realtime-safety.md) lists hidden allocations,
safe patterns, and how to verify.

## Correct audio

- **Sample rate**: compute every coefficient, time constant and delay
  length from `ctx.sample_rate` in `prepare()`; never hard-code 44.1 or 48
  kHz.
- **Block size**: any number of frames up to the prepared maximum, zero
  included. State carries across blocks; output must not depend on how the
  host splits the audio.
- **Channels**: process each channel the layout gives, with its own state;
  never assume stereo.
- **Smoothing**: parameters arrive once per block; ramp gains and smooth
  filter settings so automation does not click.
- **Numerics**: keep feedback stable, flush or avoid denormals, never let
  NaN or infinity reach the output, and limit aliasing from nonlinearities.

[Audio correctness](references/audio-correctness.md) covers each of these,
plus latency, reset and CPU cost.

## Libraries

Write simple DSP (gain, mixing, panning, a one-pole smoother, soft
clipping) directly in Rust. For established algorithms, use established
implementations rather than inventing them. The recommended crates are:

- **FunDSP** (<https://docs.rs/fundsp/>): filters, oscillators, envelopes,
  effects and signal graphs. [Using FunDSP](references/fundsp.md).
- **RustFFT** (<https://docs.rs/rustfft/>): FFTs for spectrum analysis and
  frequency-domain processing. [Using RustFFT](references/rustfft.md).

Both are MIT OR Apache-2.0, pure Rust, and build for native targets and
`wasm32-unknown-unknown` (Soundor Prism ships both in its VST3 and web
builds). Neither is required. Before adding any other DSP crate, check its
license, its default features, that it builds for
`wasm32-unknown-unknown` if the plugin has a web build, and that the calls
you make on the audio thread do not allocate or lock: test it, do not
assume it.

## Test the numbers

Every DSP change gets tests that check output values with Soundor's test
harness (`soundor::testing::TestProcessor`), run by `npm run test:rust`:
gain and frequency response measured with sines, impulse responses,
silence in and out, extreme parameter values, several sample rates and
block sizes, independent channels, finite output, and zero allocations
with `CountingAllocator`. [Testing DSP](references/testing-dsp.md) has
recipes and tolerances.

## Further reading

[DSP references](references/further-reading.md) lists the sources to
consult for algorithms and formulas: link to them and follow them rather
than deriving formulas from memory.

## Before you finish

- [ ] `prepare()` allocates everything `process()` uses; `process()` and
      `reset()` contain none of the forbidden operations above, including
      in the dependencies they call.
- [ ] A `CountingAllocator` test exercises every processing path
      (parameter changes, bypass, each mode) and asserts zero allocations.
- [ ] Numerical tests pass at 44.1, 48 and 96 kHz and at block sizes 1,
      odd sizes and the maximum.
- [ ] Output stays finite for silence, full-scale input, and every
      parameter's extremes.
- [ ] `cargo clippy --all-targets --manifest-path lib/Cargo.toml -- -D warnings`
      and `cargo fmt --check --manifest-path lib/Cargo.toml` pass.
- [ ] If the plugin has a web build, `npm run build:web` still succeeds.
