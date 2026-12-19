---
name: soundor-testing
description: Chooses and sets up the right automated tests for a Soundor audio plugin. Covers Rust processor and controller tests with numerical audio checks and allocation counting, UI tests in Vitest against the simulated runtime, end-to-end tests of the built VST3 in Soundor's VST3 host, browser tests of the web build, and VST3 validation, written to check real behavior without flakiness. Use when adding or fixing tests, setting up a test suite or CI for a plugin, deciding how to verify a change, or when a change compiles and still needs proof that it works.
license: MIT
metadata:
  author: soundor
  repository: https://github.com/soundor/skills
---

# Testing Soundor plugins

A build that compiles proves the types line up. It does not prove the
plugin sounds right, saves and restores, responds to automation, or shows
what it should. Each of those needs a test at the layer where it happens.

## Use what the installed version provides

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

Soundor's testing packages are versioned with the framework. Before writing
a test, check the installed versions (`npm ls --depth=0`). Read the packages'
`.d.ts` files and comments, shipped code, or the generated SDK's `testing.rs`
(`.soundor/generated/rust/soundor/src/`) for exact APIs. Use the current
[testing docs](https://soundor.dev/docs/testing) for examples, choosing a test
strategy, and known limitations. If local files don't answer a version-specific
question, check the relevant package's matching GitHub release tag. Install
test packages at the version of the project's `soundor` package (0.23 for
these skills). Prefer
these tools to general-purpose frameworks: they run the plugin's real contract.

## Which test for which question

| Question                                                   | Test with                                               | Runs                       |
| ---------------------------------------------------------- | ------------------------------------------------------- | -------------------------- |
| Does the DSP produce the right numbers?                    | Rust: `soundor::testing::TestProcessor`                 | `cargo test`, no host      |
| Does `process()` allocate?                                 | Rust: `CountingAllocator`                               | `cargo test`               |
| Do meters and spectra publish the right values?            | Rust: `TestProcessor::stream()`, `stream_buffer()`      | `cargo test`               |
| Do native methods, state and presets work in Rust?         | Rust: `soundor::testing::TestController`                | `cargo test`               |
| Does the UI show and change the right values?              | Vitest + `@soundor/testing-library` (simulated runtime) | Node, milliseconds         |
| Does the real plugin process audio as configured?          | `@soundor/vitest-e2e` `launchHost()`                    | VST3 host, no display      |
| Do UI and audio work together; does state survive restore? | `@soundor/vitest-e2e` `launchPlugin()`                  | VST3 host, needs a display |
| Does it look right, and keep looking right?                | `toMatchScreenshot`, Driver screenshots                 | VST3 host, display         |
| Does the web build work in a browser?                      | Playwright against the built `.soundor/dist/web`        | Chromium                   |
| Will DAWs accept the VST3?                                 | pluginval, strictness 10                                | the release build          |
| Is it fast enough?                                         | a release-mode Rust benchmark marked `#[ignore]`        | `cargo test --release`     |

[The tool map](references/tool-map.md) describes each package and what it
can and cannot see.

## Set up

A project from `create-soundor-app` 0.23 has its tests set up, unless it
was scaffolded without them (`--no-tests`, `--no-rust-tests`, or without
`--e2e`). Start from the template's tests and extend them; add a missing
kind as the references show, matching the template's layout.

- **Rust**: `lib/tests/`, run by `npm run test:rust` (`soundor gen`, then
  `cargo test`). See [Rust tests](references/rust-tests.md).
- **UI tests**: `src/**/__tests__/*.spec.tsx` and `vitest.config.ts`, run
  by `npm test`. See [UI tests](references/ui-tests.md).
- **End-to-end, VST3** (`--e2e`): `e2e/vst3/` and `vitest.vst3.config.ts`,
  run by `npm run test:vst3`, which builds the Debug VST3 first; on
  headless Linux, under `xvfb-run -a`. See
  [End-to-end tests](references/e2e-tests.md).
- **End-to-end, web** (`--e2e`): Playwright tests in `e2e/web/`, run by
  `npm run test:web`, which builds the web version first. pluginval
  validates the VST3. See
  [Web build and VST3 validation](references/web-and-validation.md).

## Write tests that prove behavior

- **Test behavior, not implementation.** Render the app and act as a user;
  process audio and measure it. Avoid mocking Soundor itself; mock only
  what the simulated runtime cannot run (native methods, `soundor:fs`).
- **Check numbers.** Measure gain, frequency response, latency and
  silence with tolerances suited to the math (0.01 dB for gains, 1e-6 for
  sample equality); assert that signals are not silent before comparing.
- **Know what each tool's parameter calls take.** Rust and UI tests
  address a parameter by its id and take plain values (`20000` for 20 kHz);
  end-to-end tests and the Driver address it by its label and take a
  normalized 0 to 1 position unless given `{ plain: value }`. On the
  scaffold's −60 to +12 dB gain, `set(0.5)` is −24 dB, not 0.5.
  [The tool map](references/tool-map.md) has the table.
- **Find controls as users do**: by role and name. A control a test
  cannot find that way is one a screen reader cannot either.
- **Await everything; never sleep.** Use `waitFor`, `findBy…`,
  `advanceTime`, and in end-to-end tests the retrying matchers and
  `expect.poll`. Fixed delays make tests slow and flaky.
- **Keep tests independent.** Each test sets up its own parameters, state
  and plugin instance.
- **Cover what sessions rely on**: parameter changes reach the audio,
  state survives `getState`/`setState`, presets load, automation shows in
  the UI.
- **Keep regression tests.** Never delete or weaken a failing test to make
  CI pass; fix the cause, or ask.

## Before you finish

- [ ] Each changed behavior has a test at the layer it lives in.
- [ ] DSP changes have numerical tests and an allocation test.
- [ ] UI changes have tests that find controls by role and name.
- [ ] Changes to parameters, state or presets have a test that goes
      through the real plugin (`launchHost`) or the Rust harness.
- [ ] Tests pass locally the way CI runs them (`xvfb-run -a` for UI
      end-to-end tests on Linux), and the report says which suites ran and
      which could not run here.
