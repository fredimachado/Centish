import { advanceTime, render, screen, testParameters, userEvent, within } from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import { parameters } from 'soundor:parameters';
import { state } from 'soundor:state';
import { expect, onTestFinished, test, vi } from 'vitest';
import { App } from '../app';

// The wheel keeps a knob's edit open for 250 ms after its last step. A
// one-step action pressed in that time must land after the wheel's step, so
// that one Undo takes back the action and nothing else.

type User = ReturnType<typeof userEvent.setup>;
const all = Object.values(parameters);
const snapshot = () => ({
  values: all.map(parameter => parameter.get()),
  side: state.compareSide.get(),
  other: state.compareOther.get(),
});
const pageRadio = (name: 'Amp' | 'Input') =>
  within(screen.getByRole('radiogroup', { name: 'Lower panel' })).getByRole('radio', { name });
const compareRadio = (name: 'A' | 'B') =>
  within(screen.getByRole('radiogroup', { name: 'Compare A/B' })).getByRole('radio', { name });

interface Case {
  /** What is pressed, for the test's name. */
  readonly name: string;
  readonly label: string;
  readonly knob: string;
  readonly setup: (user: User) => Promise<void>;
  readonly press: (user: User) => Promise<void>;
}

const cases: readonly Case[] = [
  {
    name: 'Copy L to R',
    label: 'Copy L to R',
    knob: 'EQ Gain',
    setup: async user => {
      testParameters.set('rightBoostLevel', 19);
      await user.click(pageRadio('Input'));
    },
    press: user => user.click(screen.getByRole('button', { name: 'Copy L to R' })),
  },
  {
    // B differs from A, and Switch to B writes the knob the wheel holds.
    name: 'A/B',
    label: 'Switch to B',
    knob: 'Lead Drive',
    setup: async user => {
      await user.click(compareRadio('B'));
      testParameters.set('treble', 9);
      await user.click(compareRadio('A'));
    },
    press: user => user.click(compareRadio('B')),
  },
  {
    name: 'Reset',
    label: 'Reset amp',
    knob: 'Lead Drive',
    setup: async () => { testParameters.set('treble', 9); },
    press: user => user.click(screen.getByRole('button', { name: 'Reset' })),
  },
  // A preset load is a transaction too, and writes the knob.
  {
    name: 'Next preset',
    label: 'Load Clean Rhythm',
    knob: 'Lead Drive',
    setup: async () => {},
    press: user => user.click(screen.getByRole('button', { name: 'Next preset' })),
  },
  {
    name: 'Previous preset',
    label: 'Load Clean Rhythm',
    knob: 'Lead Drive',
    setup: async user => {
      await user.click(screen.getByRole('button', { name: 'Next preset' }));
      await user.click(screen.getByRole('button', { name: 'Next preset' }));
    },
    press: user => user.click(screen.getByRole('button', { name: 'Previous preset' })),
  },
  {
    name: 'Preset menu',
    label: 'Load Open Crunch',
    knob: 'Lead Drive',
    setup: async () => {},
    press: async user => {
      await user.click(screen.getByRole('button', { name: /^Preset menu: / }));
      await user.click(within(screen.getByRole('menu', { name: 'Presets' })).getByRole('menuitem', { name: 'Open Crunch' }));
    },
  },
  {
    name: 'Copy A to B',
    label: 'Copy A to B',
    knob: 'Lead Drive',
    setup: async () => {},
    press: user => user.click(screen.getByRole('button', { name: 'Copy A to B' })),
  },
];

async function wheelThenPress({ knob, setup, press }: Case) {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />);
  const user = userEvent.setup();
  await setup(user);
  await advanceTime(300);
  const beforeWheel = snapshot();
  const dial = screen.getByRole('adjustable', { name: knob, exact: true });
  expect(dial.focused).toBe(false);
  await user.wheel(dial, { deltaY: -1 });
  const afterWheel = snapshot();
  expect(afterWheel).not.toEqual(beforeWheel);
  await press(user);
  return { user, dial, beforeWheel, afterWheel };
}

test.each(cases)('$name pressed while a wheel edit is open is the first undo', async action => {
  const { beforeWheel, afterWheel } = await wheelThenPress(action);
  const afterAction = snapshot();
  expect(afterAction).not.toEqual(afterWheel);
  expect(history.undoLabel()).toBe(action.label);

  // Within the 250 ms, then after them: the wheel's edit closing later adds nothing.
  history.undo();
  expect(snapshot()).toEqual(afterWheel);
  await advanceTime(300);
  expect(snapshot()).toEqual(afterWheel);
  expect(history.undoLabel()).toBe(`Change ${action.knob}`);
  expect(history.redoLabel()).toBe(action.label);

  history.undo();
  expect(snapshot()).toEqual(beforeWheel);
  history.redo(); history.redo();
  expect(snapshot()).toEqual(afterAction);
});

test.each(cases)('the wheel turned on after $name records its own step', async action => {
  const { user, dial } = await wheelThenPress(action);
  const afterAction = snapshot();
  await user.wheel(dial, { deltaY: -1 });
  await user.wheel(dial, { deltaY: -1 });
  const afterSecondWheel = snapshot();
  expect(afterSecondWheel).not.toEqual(afterAction);
  await advanceTime(300);
  expect(history.undoLabel()).toBe(`Change ${action.knob}`);
  history.undo();
  expect(snapshot()).toEqual(afterAction);
  expect(history.undoLabel()).toBe(action.label);
});

test('an action with no wheel edit open records only itself', async () => {
  await render(<App />);
  testParameters.set('treble', 9);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Reset' }));
  expect(history.undoLabel()).toBe('Reset amp');
  history.undo();
  expect(history.canUndo()).toBe(false);
});

// Undo and Redo, from the toolbar or the keyboard, while the wheel's edit is
// open: History learns of that edit first. Undo takes it back; Redo has
// nothing left to redo, as after any new edit.

const undoBy = {
  button: (user: User) => user.click(screen.getByRole('button', { name: 'Undo' })),
  keyboard: (user: User) => user.keyboard('{Control>}z{/Control}'),
};
const redoBy = {
  button: (user: User) => user.click(screen.getByRole('button', { name: 'Redo' })),
  keyboard: (user: User) => user.keyboard('{Control>}y{/Control}'),
};

async function renderWithFakeTimers() {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />);
  return userEvent.setup();
}

test.each(['button', 'keyboard'] as const)('Undo by %s right after a wheel takes back the wheel', async by => {
  const user = await renderWithFakeTimers();
  await user.click(screen.getByRole('togglebutton', { name: 'Lead' }));
  const lead = parameters.lead.get();
  const before = parameters.leadDrive.get();
  await user.wheel(screen.getByRole('adjustable', { name: 'Lead Drive' }), { deltaY: -1 });
  expect(parameters.leadDrive.get()).not.toBe(before);

  await undoBy[by](user);
  expect(parameters.leadDrive.get()).toBe(before);
  expect(parameters.lead.get()).toBe(lead);
  await advanceTime(300);
  expect(parameters.leadDrive.get()).toBe(before);
  expect(history.undoLabel()).toBe('Change Lead');
  expect(history.redoLabel()).toBe('Change Lead Drive');
});

test.each(['button', 'keyboard'] as const)('Redo by %s right after a wheel keeps the wheel and redoes nothing', async by => {
  const user = await renderWithFakeTimers();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => { warn.mockRestore(); });
  const dial = screen.getByRole('adjustable', { name: 'Lead Drive' });
  await user.wheel(dial, { deltaY: -1 });
  await advanceTime(300);
  history.undo();
  // Redo would write Lead Drive, which the wheel now holds.
  expect(history.redoLabel()).toBe('Change Lead Drive');
  const before = parameters.leadDrive.get();
  await user.wheel(dial, { deltaY: 1 });
  const wheeled = parameters.leadDrive.get();
  expect(wheeled).not.toBe(before);

  await redoBy[by](user);
  expect(parameters.leadDrive.get()).toBe(wheeled);
  expect(history.canRedo()).toBe(false);
  expect(history.undoLabel()).toBe('Change Lead Drive');
  await advanceTime(300);
  expect(parameters.leadDrive.get()).toBe(wheeled);
  history.undo();
  expect(parameters.leadDrive.get()).toBe(before);
  expect(warn).not.toHaveBeenCalled();
});
