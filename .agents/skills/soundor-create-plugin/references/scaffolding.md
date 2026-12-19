# Scaffolding with create-soundor-app

`create-soundor-app` is the official way to start a project. It:

1. asks for the project name (or takes it as the argument);
2. asks which runtimes to target: VST3 (preselected), Web, or both
   (`--runtime`);
3. detects the package manager it was started with (npm or pnpm), or asks
   (`--pm`);
4. asks which tests to include: UI tests and Rust tests (ticked) and
   end-to-end tests of every chosen runtime (`--tests`, `--rust-tests`,
   `--e2e` and their `--no-` forms);
5. resolves a dependency tree it was tested with (falling back to older
   compatible releases when the newest are not yet installable under the
   package manager's policy) and writes the lockfile;
6. copies the template, with the Rust crate in `lib/` and the chosen tests,
   installs with the lockfile, and runs `soundor gen`, which writes only
   under `.soundor/`.

Direct Soundor dependencies are pinned exactly in `package.json`. Keep them
that way, and upgrade them together (the CLI, `@soundor/config` and
`@soundor/react` share a release; the runtimes and the VST3 host have their
own versions).

## Commands

```sh
npm create soundor-app@0.23 my-plugin -- --runtime vst3,web --e2e   # npm
pnpm create soundor-app@0.23 my-plugin --runtime vst3,web --e2e     # pnpm
```

`@0.23` takes the newest 0.23.x release, the one these skills are aligned
with. Do not use `@latest`: after a new minor release it scaffolds a
version these skills do not describe. Name an exact version
(`create-soundor-app@0.23.0`) to reproduce a project.

The directory must not exist. `.` scaffolds into the current directory, and
after a confirmation (or with `--yes`, without one) removes everything in
it except package-manager configuration: never use it where the user has
files.

## Flags

Pass every answer as a flag, so the command behaves the same with or
without a terminal:

| Flag                              | Answers                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `my-plugin` (first argument)      | the project name                                                                                                         |
| `--runtime vst3\|web`             | the runtimes; repeat it or separate them with commas (`--runtime vst3,web`)                                              |
| `--pm npm\|pnpm`                  | the package manager, when it cannot tell which one started it                                                            |
| `--tests`, `--no-tests`           | the UI tests in `src/**/__tests__/` (included by default)                                                                |
| `--rust-tests`, `--no-rust-tests` | the Rust tests in `lib/tests/` (included by default)                                                                     |
| `--e2e`, `--no-e2e`               | end-to-end tests of every chosen runtime, in `e2e/vst3/` and `e2e/web/` (left out by default)                            |
| `--yes`, `-y`                     | everything else with the defaults (VST3, the detected package manager or npm), and clears a non-empty `.` without asking |

- With npm, flags before `--` are npm's own: `npm create soundor-app@0.23
  my-plugin --runtime web` loses the flag. Put the scaffolder's after `--`.
  pnpm passes them through without one.
- Without a terminal (or with `CI` set), a question no flag answers ends the
  run with an error naming the flag, and input that ends early exits
  non-zero. npm does not ask "Ok to proceed?" for the download either.
- Avoid `--yes` unless the user wants its defaults: it chooses the runtime
  for them and empties a non-empty current directory.
- `npm create soundor-app@0.23 -- --help` lists the flags of the version
  you run.
- `--e2e` adds Playwright for the web tests; its Chromium is a separate
  download (`npx playwright install chromium`), so ask before installing
  it. On Linux without a display, the VST3 tests that open the editor
  run under `xvfb-run -a`.

A failed run exits non-zero. Then check the result: `package.json` should list
`@soundor/vst3-runtime`, `@soundor/web-runtime`, or both, and `lib/` should
exist. `soundor`, `@soundor/config` and `@soundor/react` should be the
scaffolder's own version (0.23.x): right after a release the registry may
not list the new packages yet, and the scaffolder falls back to older
compatible ones. If they differ, delete the project and scaffold again
later, or tell the user.

## Adding the other runtime later

Install the runtime package at the version released with the project's
Soundor (for 0.23: `@soundor/web-runtime@0.20`, `@soundor/vst3-runtime@0.4`
and `@soundor/vst3-host@0.3`; check its `peerDependencies`), add its factory
to `runtimes` in `soundor.config.ts`, and add the scripts:

```sh
npm install --save-exact @soundor/web-runtime@0.20
```

```ts
import { vst3Runtime } from '@soundor/vst3-runtime';
import { webRuntime } from '@soundor/web-runtime';

// in defineSoundorConfig({ ... })
runtimes: [vst3Runtime(), webRuntime()],
```

```json
"build:vst3": "soundor build vst3",
"build:web": "soundor build web",
"dev:web": "soundor dev web"
```

Adding the VST3 runtime also needs `@soundor/vst3-host` as a dev dependency.
Run `npm run gen` and `npm run doctor` afterwards.

## When it fails

- **Dependency resolution failed**: usually a release not yet installable
  under the package manager's minimum release age, or a network problem.
  Report the error; do not loosen the user's policy without asking.
- **`soundor gen` failed**: run `npx soundor gen` in the project to see the
  config error.
- **No `lib/Cargo.toml`**: `soundor gen` does not create the crate; the
  template does. A project without one fails to build: scaffold a new
  project and move the work into it, or see the
  [Rust processor guide](https://soundor.dev/docs/rust-processor).
- **`doctor` reports a missing tool**: install it with the user's agreement
  (Rust from rustup, the wasm target with `rustup target add`), then run
  `npm run doctor` again.
