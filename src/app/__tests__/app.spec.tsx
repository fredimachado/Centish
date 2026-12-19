import { fireEvent, render, screen, testParameters, userEvent } from '@soundor/testing-library/react';
import { parameters } from 'soundor:parameters';
import { expect, test } from 'vitest';
import { App } from '../app';

test('exposes a centered amp, all dials and switches', async () => {
  await render(<App />);
  for (const name of ['Input','Gain','Bass','Mid','Treble','Presence','Output']) {
    expect(screen.getByRole('adjustable', { name })).toBeDefined();
  }
  expect(parameters.double.get()).toBe(false);
  expect(parameters.cab.get()).toBe(true);
  expect(parameters.bypass.get()).toBe(false);
  const user = userEvent.setup();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Reset' })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('togglebutton', { name: 'Bypass' })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('togglebutton', { name: 'Cab' })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('togglebutton', { name: 'Double' })).toHaveFocus();
});

test('switches the cab independently and resets the whole amp', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('togglebutton', { name: 'Double' }));
  await user.click(screen.getByRole('togglebutton', { name: 'Cab' }));
  expect(parameters.cab.get()).toBe(false);
  expect(parameters.bypass.get()).toBe(false);
  await user.click(screen.getByRole('togglebutton', { name: 'Bypass' }));
  expect(parameters.double.get()).toBe(true);
  expect(parameters.bypass.get()).toBe(true);
  testParameters.set('gain', 9);
  await user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(parameters.gain.get()).toBe(4);
  expect(parameters.cab.get()).toBe(true);
  expect(parameters.double.get()).toBe(false);
  expect(parameters.bypass.get()).toBe(false);
});

test('keyboard, wheel, accessibility actions and host automation share the gain', async () => {
  await render(<App />);
  const dial = screen.getByRole('adjustable', { name: 'Gain' });
  const user = userEvent.setup();
  dial.focus();
  await user.keyboard('{ArrowUp}');
  expect(parameters.gain.get()).toBeGreaterThan(4);
  const previous = parameters.gain.get();
  await user.wheel(dial, { deltaY: -1 });
  expect(parameters.gain.get()).toBeGreaterThan(previous);
  fireEvent.accessibilityAction(dial, { actionName: 'decrement' });
  expect(parameters.gain.get()).toBeCloseTo(previous);
  testParameters.set('gain', 7.5);
  expect(screen.getByText('7.5')).toBeDefined();
  expect(screen.getByRole('adjustable', { name: 'Gain' }).accessibility.value?.text).toBe('7.5');
});
