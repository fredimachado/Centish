# End-to-end tests

`@soundor/vitest-e2e` tests the built VST3 in Soundor's VST3 host: its real
engine, layout, input and audio. Use it for what the simulated runtime
cannot see.

## Set up

A project scaffolded with `--e2e` has them: tests in `e2e/vst3/`, their
own `vitest.vst3.config.ts`, and `npm run test:vst3`. Put new tests there.

Otherwise add them the same way. `@soundor/vst3-host` is already a dev
dependency of VST3 projects:

```sh
npm install -D --save-exact @soundor/vitest-e2e@0.23
```

```ts
// vitest.vst3.config.ts
import { soundor } from '@soundor/vitest-e2e';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [soundor({ vst3: '.soundor/debug/vst3/My Plugin.vst3' })],
  test: { include: ['e2e/vst3/**/*.test.ts'] },
});
```

```json
"test:vst3": "soundor build vst3 --debug && vitest run --config vitest.vst3.config.ts"
```

- The bundle's file name is `plugin.name` plus `.vst3`.
- Vitest does not build the plugin. Only Debug builds
  (`soundor build vst3 --debug`, in `.soundor/debug/vst3/`) connect a UI;
  a stale bundle is not detected, so build first, as this script does.
- Tests with an editor need a display: on Linux without one, run
  `xvfb-run -a npm run test:vst3`. `launchHost()` needs none.
- End-to-end tests run in Node beside the plugin: they cannot import its
  components or `soundor:*` modules.

## Tests

These pass against a new project with its gain parameter:

```ts
import { launchHost, launchPlugin, peak, sine } from '@soundor/vitest-e2e';
import { expect, test } from 'vitest';

test('gain scales the audio', async () => {
  const host = await launchHost();
  await host.parameter('Gain').set({ plain: -20 });
  await host.process({ frames: 512 }); // the processor gets the change here
  const tone = sine(440, { seconds: 0.25, amplitude: 0.5 });
  const { outputs } = await host.process({ inputs: [[tone, tone]] });
  expect(peak(outputs[0]!)).toBeCloseTo(0.05, 3);
});

test('Reset in the UI restores the default', async () => {
  const plugin = await launchPlugin();
  const slider = plugin.getByRole('adjustable', { name: 'Gain' });
  await plugin.parameter('Gain').set({ plain: 6 });
  await expect(slider).toHaveValueText('6.0 dB');
  await plugin.getByRole('button', { name: 'Reset Gain' }).click();
  await expect(slider).toHaveValueText('0.0 dB');
});
```

- `parameter('Gain')` finds a parameter by its title (the config's
  `label`); `get()` returns `normalized`, `plain` and `display`.
- `set(0.25)` takes a normalized 0 to 1 position, not a value in the
  parameter's unit; pass `{ plain: -20 }` for −20 dB. On the new project's
  −60 to +12 dB gain, `set(0.25)` is −42 dB.
- Locators (`getByRole`, `getByText`, `getByDebugId`) take strings;
  `getByText(text, { exact: false })` matches part of a text. Matchers
  such as `toHaveText` also accept a RegExp.
- Await the UI matchers: `toHaveValueText` checks what assistive technology
  reads as a control's value, and `toHaveText` checks the node's text.
- Await `toHaveNormalizedValue` for an exact normalized host value. Use
  `expect.poll` with `get()` for a tolerance, a range, or a plain-unit value.

## State, presets and sessions

```ts
test('state survives a save and restore', async () => {
  const first = await launchHost();
  await first.parameter('Gain').set(0.25);
  await first.process({ frames: 512 });
  const state = await first.getState();
  await first.close();

  const second = await launchHost({ sampleRate: 44_100 });
  await second.setState(state);
  await expect(second.parameter('Gain')).toHaveNormalizedValue(0.25);
});
```

Keep project documents and user preset files from released versions as
fixtures. Unit-test each Rust migration against those documents. Then
restore an old document with `setState()` in the built VST3 and check the
resulting parameter/state values, UI and audio as applicable. If you ship
Web, exercise its restore path too. A same-version round trip alone does
not exercise migration.

Test a plugin preset separately from a host restore: a plugin preset
changes only the values it carries, leaving excluded settings such as
bypass and view state alone. Check selection and one-step undo if the load
opts in to History. See [Schema versions and migration](https://soundor.dev/docs/schema-versions).

## Audio checks

- Signals: `sine`, `noise({ seed })`, `impulse`, `silence`.
- Measures: `peak`, `rms`, `dominantFrequency`.
- `render(host, { inputs, blockSize: [37, 512, 64, 1] })` processes in
  irregular blocks; compare with a whole-block run using
  `toBeCloseToAudio`.
- `toMatchAudioSnapshot('name')` saves a WAV the first time; keep it short.
- Latency: `host.getLatency()` returns what a DAW sees.

## Screenshots

`await expect(plugin).toMatchScreenshot('default')` saves
`__screenshots__/<file>/<name>-<platform>.png` once two captures agree, and
compares afterwards; `-u` updates it. Images depend on the platform's
text rendering: save them where CI checks them, or allow tolerance
(`maxDiffPixels`, `threshold`).

## When one fails

Read the error, then the artifacts in
`.soundor/test-results/<file>/<test>/`: `screenshot.png` (open it),
`tree.json` (the UI's nodes, with text and bounds) and `host.log`. Upload
the folder from CI with `include-hidden-files: true`.
