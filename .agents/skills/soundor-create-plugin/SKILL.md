---
name: soundor-create-plugin
description: Creates a working Soundor audio plugin from an empty directory. Scopes the plugin, scaffolds it with create-soundor-app, writes the Rust audio processing and the React UI, then tests it, looks at it, and builds the VST3 and web versions. Use when the user asks to create, start, scaffold or prototype a new audio plugin, effect, instrument or meter with Soundor, or to turn a plugin idea into a working project.
license: MIT
metadata:
  author: soundor
  repository: https://github.com/soundor/skills
---

# Create a Soundor audio plugin

Take a plugin from an idea to a project that builds, passes its tests, and
has been seen working. A plugin that only compiles is not done.

A Soundor plugin is one project: `soundor.config.ts` declares what it is
(identity, parameters, audio buses, the native API, runtimes), `lib/` is the
Rust crate that processes audio, and `src/` is the React UI, each with its
tests. The same project builds a VST3 plugin and a web build that runs in a
browser.

This skill is aligned with Soundor 0.23 (`soundor`, `@soundor/config`,
`@soundor/react` and the test packages at 0.23), Soundor Components 0.9
and Soundor Icons 0.5. Check what the project has with `npm ls --depth=0`.

- **Stay on these versions.** Start new projects with them, and do not
  upgrade a project past them (to Soundor 0.24, Components 0.10 or Icons
  0.6) on your own, even when a newer release exists; patch releases
  (0.23.x, 0.9.x, 0.5.x) are fine. If the user asks for a newer release,
  tell them this skill was written for 0.23 before you go on.
- **A project on an older or newer version**: work on it as it is, without
  changing its versions unless the user asks, and tell them that this skill
  is aligned with 0.23, so something it describes may be missing or work
  differently in their version.
- **Use exactly the API of the installed packages**, not what you remember
  of Soundor and not only this skill's examples: confirm every call against
  the project's packages, as step 4 describes.

## 1. Pin down the plugin before writing code

Agree on a short brief with the user, or write down the assumptions you make.
Use [the plugin brief](references/plugin-brief.md) for the questions and an
example. Settle at least:

- **Kind**: `effect` (the default) or `instrument`. Current runtimes refuse
  `midiEffect`.
- **Audio**: mono, stereo or both; sidechain or extra outputs (VST3 only).
- **MIDI**: input, output, or neither.
- **Parameters**: for each, a stable camelCase id, type, range, default, unit
  and mapping (log for frequencies). Ids are permanent once released.
- **Displays**: meters or spectra the UI shows, which become native streams.
- **Runtimes**: VST3, web, or both. VST3 builds only for the machine it is
  built on (Linux x86_64, macOS, Windows x64).

## 2. Check the machine

Check Soundor 0.23's Node.js requirement with
`npm view soundor@0.23 engines.node` and
compare it with `node --version`. You also need npm or pnpm, and Rust
stable with Cargo. The web runtime needs
`rustup target add wasm32-unknown-unknown`; VST3 needs the platform's linker
(a C++ compiler driver on Linux, Xcode Command Line Tools on macOS, Visual
Studio Build Tools on Windows). Check with `cargo --version` and
`rustup target list --installed`. Do not install
toolchains without the user's agreement. After scaffolding,
`npm run doctor` checks everything.

## 3. Scaffold with create-soundor-app

Never assemble a Soundor project by hand: the scaffolder resolves a tested
set of package versions, writes the project with its Rust crate and tests, a
lockfile, installs, and runs `soundor gen`. Name the 0.23 line, which takes
its newest patch release, not `@latest`:

```sh
npm create soundor-app@0.23 my-plugin -- --runtime vst3,web --e2e
```

Use npm unless the user asks for pnpm (`pnpm create soundor-app@0.23`) or
the surrounding project already uses it; Yarn and bun are not supported. The
target directory must not exist. Never run it as `.` in a directory with the
user's files: it clears the directory.

Answer its questions with flags so that it runs the same with or without a
terminal: `--runtime vst3`, `--runtime web` or `--runtime vst3,web`, from
the brief. UI tests and Rust tests are included by default; `--e2e` adds
end-to-end tests of every chosen runtime, which build the plugin and need
a display (Xvfb on headless Linux) or Playwright's Chromium. Include them
unless the user does not want them. npm keeps flags before `--` for
itself, so put the scaffolder's after it; pnpm passes them through as they
are (`pnpm create soundor-app@0.23 my-plugin --runtime vst3,web --e2e`).
Without a terminal, a question no flag answers fails with an error naming
the flag, instead of waiting. Do not pass `--yes` as a shortcut: with `.`
it clears the directory without asking. [Scaffolding](references/scaffolding.md) has
every flag. It ends by printing the next steps.

## 4. Read what was generated, and which versions

```sh
cd my-plugin
npm ls --depth=0
```

Learn the project from [the project map](references/project-map.md):
`soundor.config.ts`, `src/main.tsx` and `src/app/app.tsx`, the gain
controls in `src/controls/`, `lib/src/processor.rs`,
`lib/src/controller.rs`, and the tests in `src/**/__tests__/`, `lib/tests/`
and `e2e/`. Everything under `.soundor/` is generated: never edit it.

Soundor is pre-1.0 and APIs can change between minor releases.

1. **Check the project first.** Use the installed CLI's `--help`, the
   packages' `.d.ts` files and comments, and the generated contract and Rust
   SDK under `.soundor/generated/` (after `npm run gen`). Read the installed
   package's implementation when the types don't explain the behavior.
2. **Use the current docs for examples, planning, and known limitations.**
   Start at <https://soundor.dev/docs> or <https://soundor.dev/llms.txt>.
   Verify that the installed version supports any API you plan to use.
3. **If local files leave a question unanswered,** read the Markdown or
   source at the GitHub release tag matching that package's installed version.

## 5. Declare the contract

Edit `soundor.config.ts`: give `plugin.id` a reverse-DNS id the user owns
(`com.example.gain` is only a placeholder; it must never change after a
release), set `plugin.name`, `kind`, `categories`, the `audio` layouts,
`midi`, the `schema.parameters`, `native.streams` for meters, and
`editor` size. The template's `gain` holds decibels (−60 to +12 dB),
which `lib/src/processor.rs` converts to a linear factor: replace it with
the brief's parameters, and store decibels as decibels.
Then run `npm run gen`, which validates the config and regenerates the
TypeScript and Rust types. Restart `npm run dev` after any config change.

For decisions about parameters versus state, streams versus resources,
automation, presets and latency, use the `soundor-plugin-architecture`
skill if it is installed.

## 6. Write the audio processing

Implement `lib/src/processor.rs`. Parameters arrive typed in `ctx.params`
once per block, as snake_case fields (`wetMix` is `ctx.params.wet_mix`);
declaring a parameter does nothing to the audio until the processor uses
it.

- Allocate and prepare everything in `prepare()`; `process()` must not
  allocate, free, lock, block, log or do I/O.
- Smooth parameters that change gain or filters; the generated gain
  processor shows a per-block ramp.
- Handle any block size (including zero frames), every declared layout,
  and every sample rate.

The `soundor-dsp` skill covers real-time safety, smoothing, FunDSP and
RustFFT, and numerical tests in depth; use it for any non-trivial DSP.

## 7. Build the UI

Implement the UI from `src/app/app.tsx`, with a folder per part (`src/app/`,
`src/controls/`, `src/ui/`) as the template does, using `@soundor/react`
primitives. For knobs, sliders, meters, plots and menus, prefer Soundor
Components, and Soundor Icons for icons, over drawing your own. Install the
versions aligned with Soundor 0.23:

```sh
npm install --save-exact @soundor/components@0.9 @soundor/icons@0.5
```

Check that their `peerDependencies` (`npm view @soundor/components@0.9
peerDependencies`) accept the installed `@soundor/react` first. Then add
both to `test.server.deps.inline` in `vitest.config.ts`
(`server: { deps: { inline: ['@soundor/components', '@soundor/icons'] } }`):
without it, UI tests that render them fail with
`Received protocol 'soundor:'`. Bind
controls to parameters so host automation, gestures and undo work. The
`soundor-plugin-design` skill covers layout, controls and accessibility.

## 8. Test

The template's tests check the template's gain plugin. Change them with
the plugin, so they test what it does now; do not delete one without a
replacement.

- `npm run test:rust` runs the crate's tests in `lib/tests/`, including the
  allocation test. Add numerical tests of the DSP: gain, frequency
  response, silence, extreme values, several sample rates and block sizes.
- `npm test` runs the UI tests (`src/**/__tests__/*.spec.tsx`) in the
  simulated runtime, in Node.
- `npm run typecheck`.
- With `--e2e`: `npm run test:vst3` builds the Debug VST3 and tests it in
  Soundor's VST3 host (on Linux without a display,
  `xvfb-run -a npm run test:vst3`); `npm run test:web` builds the web
  version and tests it in Chromium (`npx playwright install chromium`
  once).

The `soundor-testing` skill covers each kind of test, and adding the ones a
project was scaffolded without.

## 9. Run it and look at it

A human runs `npm run dev` (VST3, opens the plugin in Soundor's VST3 host;
needs a desktop) or `npm run dev:web` (prints a local URL). Without a
desktop, look at the real rendering instead:

- VST3: `npx soundor build vst3 --debug`, then launch it with
  `@soundor/driver/vst3` and save a screenshot (on Linux without a display,
  under `xvfb-run -a`). [Look at it](references/look-at-it.md) has a script.
- Web: `npm run build:web`, serve `.soundor/dist/web/`, and screenshot the
  page with Playwright.

Open every screenshot and check it: labels readable, nothing clipped, the
controls the brief asked for present. The `soundor-debug-plugin` skill
covers deeper inspection.

## 10. Build what the user installs

```sh
npm run build
```

`build` builds every configured runtime: the release VST3 in
`.soundor/dist/vst3/<Name>.vst3` (for this machine's platform only) and the
static web build in `.soundor/dist/web/`. Debug builds
(`.soundor/debug/`) carry DevTools and are never shipped.
[Install and share](references/install-and-share.md) tells the user where
the bundle goes and how to serve the web build. Do not install the bundle
into the user's plugin folders unless they ask.

## Before you finish

- [ ] `npm run doctor` reports no failures.
- [ ] `npm run typecheck`, `npm test` and `npm run test:rust` pass, and
      the end-to-end tests where the project has them and the machine can
      run them; the DSP tests check its output numerically, not only that
      it runs.
- [ ] Every parameter in the brief exists, is used by the processor, and
      is reachable from the UI.
- [ ] You have seen a screenshot of the plugin's UI and checked it.
- [ ] `npm run build` succeeds for every configured runtime.
- [ ] The user knows where the build is, how to install it, what was
      verified, and what was not (for example, no DAW was tried).
