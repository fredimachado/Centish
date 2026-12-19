import { fireEvent, render, screen, testParameters, userEvent, within } from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import { parameters, type ParameterInfo } from 'soundor:parameters';
import { expect, test } from 'vitest';
import { App } from '../app';

const knobs = ['Input', 'Volume', 'Treble', 'Bass', 'Middle', 'Lead Drive', 'Lead Master', 'Master', 'Output'];
const faders = ['EQ 80', 'EQ 240', 'EQ 750', 'EQ 2200', 'EQ 6600'];
const switches = [parameters.lead, parameters.rhythmBright, parameters.leadBright, parameters.leadFat];
const all = Object.values(parameters);

/** A valid value that is not the parameter's default. */
function elsewhere(info: ParameterInfo): number | boolean | string {
  if (info.type === 'boolean') return !info.default;
  if (info.type === 'choice') return info.options.find(option => option.value !== info.default)!.value;
  return info.default === info.max ? info.min : info.max;
}

function expectValue(actual: unknown, expected: unknown) {
  if (typeof expected === 'number') expect(actual).toBeCloseTo(expected);
  else expect(actual).toBe(expected);
}

test('exposes the front panel: knobs, switches, graphic EQ and oversampling', async () => {
  await render(<App />);
  for (const name of [...knobs, ...faders]) {
    expect(screen.getByRole('adjustable', { name })).toBeDefined();
  }
  for (const parameter of [...switches, parameters.bypass, parameters.cab, parameters.double]) {
    expect(screen.getByRole('togglebutton', { name: parameter.info.label })).toBeDefined();
  }
  for (const choice of [parameters.eq, parameters.oversampling]) {
    const group = screen.getByRole('radiogroup', { name: choice.info.label });
    for (const option of choice.info.options) {
      expect(within(group).getByRole('radio', { name: option.label })).toBeDefined();
    }
  }
  // The faders show their band; the parameter title stays their accessible name.
  for (const band of ['80', '240', '750', '2200', '6600']) expect(screen.getByText(band)).toBeDefined();
  for (const parameter of all) expectValue(parameter.get(), parameter.info.default);
});

test('the header keeps its tab order: Reset, Bypass, Cab, Double', async () => {
  await render(<App />);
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

test('the header switches the cab, Double and Bypass independently', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('togglebutton', { name: 'Double' }));
  await user.click(screen.getByRole('togglebutton', { name: 'Cab' }));
  expect(parameters.cab.get()).toBe(!parameters.cab.info.default);
  expect(parameters.bypass.get()).toBe(parameters.bypass.info.default);
  await user.click(screen.getByRole('togglebutton', { name: 'Bypass' }));
  expect(parameters.double.get()).toBe(!parameters.double.info.default);
  expect(parameters.bypass.get()).toBe(!parameters.bypass.info.default);
});

test('each amp switch flips its own parameter', async () => {
  await render(<App />);
  const user = userEvent.setup();
  for (const [index, parameter] of switches.entries()) {
    const toggle = screen.getByRole('togglebutton', { name: parameter.info.label });
    await user.click(toggle);
    expect(parameter.get()).toBe(!parameter.info.default);
    expect(toggle.accessibility.state?.checked).toBe(!parameter.info.default);
    // The switches not pressed yet are untouched.
    for (const other of switches.slice(index + 1)) expect(other.get()).toBe(other.info.default);
  }
});

test('the EQ and oversampling selectors set their choice', async () => {
  await render(<App />);
  const user = userEvent.setup();
  for (const choice of [parameters.eq, parameters.oversampling]) {
    const group = screen.getByRole('radiogroup', { name: choice.info.label });
    for (const option of choice.info.options.filter(o => o.value !== choice.info.default)) {
      await user.click(within(group).getByRole('radio', { name: option.label }));
      expect(choice.get()).toBe(option.value);
    }
  }
});

test('the graphic EQ faders follow the keyboard and the host', async () => {
  await render(<App />);
  const user = userEvent.setup();
  const bands = [parameters.eq80, parameters.eq240, parameters.eq750, parameters.eq2200, parameters.eq6600];
  for (const band of bands) {
    testParameters.set(band.info.id, 0);
    const fader = screen.getByRole('adjustable', { name: band.info.label });
    fader.focus();
    await user.keyboard('{ArrowUp}');
    expect(band.get()).toBeGreaterThan(0);
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(band.get()).toBeLessThan(0);
    testParameters.set(band.info.id, -6.4);
    expect(screen.getByRole('adjustable', { name: band.info.label }).accessibility.value?.text).toBe('-6.4');
  }
});

test('keyboard, wheel, accessibility actions and host automation share Lead Drive', async () => {
  await render(<App />);
  testParameters.set('leadDrive', 5);
  const dial = screen.getByRole('adjustable', { name: 'Lead Drive' });
  const user = userEvent.setup();
  dial.focus();
  await user.keyboard('{ArrowUp}');
  expect(parameters.leadDrive.get()).toBeGreaterThan(5);
  const previous = parameters.leadDrive.get();
  await user.wheel(dial, { deltaY: -1 });
  expect(parameters.leadDrive.get()).toBeGreaterThan(previous);
  fireEvent.accessibilityAction(dial, { actionName: 'decrement' });
  expect(parameters.leadDrive.get()).toBeCloseTo(previous);
  await user.keyboard('{Home}');
  expect(parameters.leadDrive.get()).toBeCloseTo(parameters.leadDrive.info.default);
  testParameters.set('leadDrive', 6.3);
  expect(screen.getByText('6.3')).toBeDefined();
  expect(screen.getByRole('adjustable', { name: 'Lead Drive' }).accessibility.value?.text).toBe('6.3');
});

test('Reset restores every parameter in one undoable step', async () => {
  await render(<App />);
  const moved = all.map(parameter => [parameter, elsewhere(parameter.info)] as const);
  for (const [parameter, value] of moved) testParameters.set(parameter.info.id, value);
  for (const [parameter, value] of moved) expectValue(parameter.get(), value);

  await userEvent.setup().click(screen.getByRole('button', { name: 'Reset' }));
  for (const parameter of all) expectValue(parameter.get(), parameter.info.default);

  expect(history.undoLabel()).toBe('Reset amp');
  history.undo();
  for (const [parameter, value] of moved) expectValue(parameter.get(), value);
});
