# UI tests

UI tests render the real React components in Node against a simulated
Soundor runtime: no DAW, no build, no browser. They are fast enough to run
on every change.

## Set up

A new project has them: `vitest.config.ts`, the tests in
`src/**/__tests__/*.spec.tsx` beside each part of the UI, and `npm test`.
Put new tests there too.

A project scaffolded with `--no-tests` (or an older template) needs them
added. Install at the project's Soundor version (`npm ls soundor`), and
Vitest at the major the packages support (Vitest 5 for Soundor 0.23):

```sh
npm install -D vitest@5 @soundor/vitest@0.23 \
  vitest-environment-soundor@0.23 @soundor/testing-library@0.23
```

```ts
// vitest.config.ts
import { soundor } from '@soundor/vitest';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [soundor()],
  test: {
    environment: 'soundor',
    include: ['src/**/__tests__/*.spec.{ts,tsx}'],
  },
});
```

```json
"test": "vitest run"
```

Libraries that import `soundor:*` modules, such as Soundor Components and
Soundor Icons, must be transformed by Vite so the simulated runtime serves
those imports; otherwise a test that renders them fails with
`Received protocol 'soundor:'`. Add them to `test.server.deps.inline`
(Orbit and Prism do):

```ts
test: {
  environment: 'soundor',
  server: { deps: { inline: ['@soundor/components', '@soundor/icons'] } },
},
```

Include `.soundor/generated/*.d.ts` and `"customConditions": ["soundor"]`
in the TypeScript project that checks the tests (the template's
`tsconfig.tests.json`).

## A test

These tests pass against a new project, saved as
`src/app/__tests__/reset.spec.tsx`:

```tsx
import {
  render,
  screen,
  testHost,
  testParameters,
  userEvent,
} from '@soundor/testing-library/react';
import { parameters } from 'soundor:parameters';
import { expect, test } from 'vitest';

import { App } from '../app';

test('Reset restores the default gain', async () => {
  const user = userEvent.setup();
  testParameters.set('gain', -12);
  await render(<App />);
  const slider = screen.getByRole('adjustable', { name: 'Gain' });
  expect(slider).toHaveValueText('-12.0 dB');
  await user.click(screen.getByRole('button', { name: 'Reset Gain' }));
  expect(parameters.gain.get()).toBe(0);
  expect(slider).toHaveValueText('0.0 dB');
});

test('the footer link opens soundor.dev', async () => {
  await render(<App />);
  await userEvent
    .setup()
    .click(screen.getByRole('link', { name: 'soundor.dev' }));
  expect(testHost.openedURLs()).toEqual(['https://soundor.dev/']);
});
```

Nothing opens in tests: `testHost.openedURLs()` lists the URLs a `Link` or
`openURL()` asked for.

## Practices

- Render the app, or a whole feature, and test through what it shows.
- Query by role and name first (`getByRole('adjustable', { name: 'Gain' })`),
  then label, then text. There are no test ids.
- Assert accessible control values with `toHaveValueText`, and positive states
  with `toBeChecked` and `toBeExpanded`. Read the state directly if you need
  to distinguish `false`, `mixed`, and unset.
- `userEvent` for interactions (one `userEvent.setup()` per test);
  `fireEvent` only for what users cannot do directly.
- Await `render`, every interaction, `waitFor`, `findBy…` and
  `advanceTime`. Never wait with `setTimeout`; move animations with
  `advanceTime`.
- Simulate host-side changes with `testParameters.set(id, value)`
  (automation, read-only meters) and check the UI follows. It takes the
  parameter's id and a plain value in its unit, snapped to the range and
  step; end-to-end tests take normalized positions instead.
- Use `testState.restore(document)` with a current or already migrated
  document to check the UI and the restore report. It does not run the Rust
  migration. Use `testPresets` to seed and inspect simulated user preset files.
  See [testState](https://soundor.dev/docs/testing/test-state) and
  [testPresets](https://soundor.dev/docs/testing/test-presets).
- Mock native methods with `mockNative`, push stream values with
  `publishStream`, emit events with `emitNative`, in the test or
  `beforeEach`.
- Setup goes in the test or `beforeEach`, never at module level or in
  `beforeAll`: each test gets a fresh runtime.

## Limits

No layout, pixels, canvas drawing or audio. A test cannot tell that a
label is clipped or a meter draws nothing: that needs an end-to-end test or
a screenshot.
