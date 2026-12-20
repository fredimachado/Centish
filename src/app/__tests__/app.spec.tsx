import { advanceTime, fireEvent, publishStream, render, screen, testParameters, testState, userEvent, within } from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import { parameters, type ParameterInfo } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { state } from 'soundor:state';
import type { KeyboardEvent } from 'soundor:ui';
import { expect, onTestFinished, test, vi } from 'vitest';
import { App } from '../app';
import { onHistoryKey } from '../shortcuts';

const knobs = ['Input', 'Gate', 'Volume', 'Treble', 'Bass', 'Middle', 'Lead Drive', 'Lead Master', 'Master', 'Output'];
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
  for (const name of [...knobs, ...faders, 'Spread']) {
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
  expect(screen.getByRole('adjustable', { name: 'Gate' }).accessibility.value?.text).toBe('-40.0 dB');
  expect(screen.getByText('-40.0 dB')).toBeDefined();
  for (const parameter of all) expectValue(parameter.get(), parameter.info.default);
});

test('the keyboard goes through the header, then the toolbar left to right', async () => {
  await render(<App />);
  const user = userEvent.setup();
  const order = [
    ['togglebutton', 'Bypass'], ['togglebutton', 'Cab'], ['togglebutton', 'Double'], ['adjustable', 'Spread'],
    ['button', 'Previous preset'], ['button', `Preset menu: ${presets.list()[0]!.name}`], ['button', 'Next preset'],
    ['button', 'Save preset'], ['radio', 'A'], ['button', 'Copy A to B'], ['button', 'Reset'],
  ] as const;
  for (const [role, name] of order) {
    await user.tab();
    expect(screen.getByRole(role, { name })).toHaveFocus();
  }
  // Undo and Redo join once there is something to undo or redo.
  await user.click(screen.getByRole('togglebutton', { name: 'Lead Fat' }));
  screen.getByRole('button', { name: 'Copy A to B' }).focus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Undo' })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Reset' })).toHaveFocus();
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

const button = (name: string) => screen.getByRole('button', { name });
const disabled = (name: string) => Boolean(button(name).accessibility.state?.disabled);
const tip = (name: string) => button(name).accessibility.hint;

test('every control of the editor records its edit for undo, once', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />);
  const user = userEvent.setup();
  const edits: [string, () => Promise<void>][] = [
    ['Volume', async () => { screen.getByRole('adjustable', { name: 'Volume' }).focus(); await user.keyboard('{ArrowUp}{ArrowUp}'); }],
    ['Input', async () => { await user.wheel(screen.getByRole('adjustable', { name: 'Input' }), { deltaY: -1 }); }],
    ['Gate', async () => { screen.getByRole('adjustable', { name: 'Gate' }).focus(); await user.keyboard('{ArrowUp}'); }],
    ['EQ 750', async () => { screen.getByRole('adjustable', { name: 'EQ 750' }).focus(); await user.keyboard('{ArrowDown}'); }],
    ['Volume', async () => { screen.getByRole('adjustable', { name: 'Volume' }).focus(); await user.keyboard('{Home}'); }],
    ['Lead', () => user.click(screen.getByRole('togglebutton', { name: 'Lead' }))],
    ['Cab', () => user.click(screen.getByRole('togglebutton', { name: 'Cab' }))],
    ['EQ', () => user.click(within(screen.getByRole('radiogroup', { name: 'EQ' })).getByRole('radio', { name: 'Out' }))],
    ['Oversampling', () => user.click(screen.getByRole('radio', { name: '16x' }))],
  ];
  const snapshots = [all.map(parameter => parameter.get())];
  for (const [label, edit] of edits) {
    await edit();
    // The arrow keys and the wheel close their edit 250 ms after the last step.
    await advanceTime(300);
    expect(history.undoLabel()).toBe(`Change ${label}`);
    snapshots.push(all.map(parameter => parameter.get()));
  }
  // One step per edit: undo walks back through each.
  for (const snapshot of snapshots.reverse().slice(1)) {
    history.undo();
    expect(all.map(parameter => parameter.get())).toEqual(snapshot);
  }
  expect(history.canUndo()).toBe(false);
});

test('Undo and Redo are disabled with nothing to do, and say what they would do', async () => {
  await render(<App />);
  const user = userEvent.setup();
  expect([disabled('Undo'), disabled('Redo')]).toEqual([true, true]);
  expect([tip('Undo'), tip('Redo')]).toEqual(['Undo', 'Redo']);

  await user.click(screen.getByRole('togglebutton', { name: 'Lead Bright' }));
  expect([disabled('Undo'), disabled('Redo')]).toEqual([false, true]);
  expect(tip('Undo')).toBe('Undo: Change Lead Bright');

  await user.click(button('Undo'));
  expect(parameters.leadBright.get()).toBe(parameters.leadBright.info.default);
  expect([disabled('Undo'), disabled('Redo')]).toEqual([true, false]);
  expect(tip('Redo')).toBe('Redo: Change Lead Bright');

  await user.click(button('Redo'));
  expect(parameters.leadBright.get()).toBe(!parameters.leadBright.info.default);
  expect([disabled('Undo'), disabled('Redo')]).toEqual([false, true]);
});

test('Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo, and Cmd does what Ctrl does', async () => {
  await render(<App />);
  const user = userEvent.setup();
  const lead = screen.getByRole('togglebutton', { name: 'Lead' });
  await user.click(lead);
  const moved = parameters.lead.get();

  for (const [undo, redo] of [
    ['{Control>}z{/Control}', '{Control>}{Shift>}z{/Shift}{/Control}'],
    ['{Control>}z{/Control}', '{Control>}y{/Control}'],
    ['{Meta>}z{/Meta}', '{Meta>}{Shift>}Z{/Shift}{/Meta}'],
  ] as const) {
    await user.keyboard(undo);
    expect(parameters.lead.get()).toBe(!moved);
    await user.keyboard(redo);
    expect(parameters.lead.get()).toBe(moved);
  }
  // Alt is something else.
  await user.keyboard('{Control>}{Alt>}z{/Alt}{/Control}');
  expect(parameters.lead.get()).toBe(moved);
});

test('Ctrl+Z right after an arrow key undoes that step, not the one before', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('togglebutton', { name: 'Lead Fat' }));
  const treble = screen.getByRole('adjustable', { name: 'Treble' });
  treble.focus();
  await user.keyboard('{ArrowDown}{Control>}z{/Control}');
  expect(parameters.treble.get()).toBeCloseTo(parameters.treble.info.default);
  expect(parameters.leadFat.get()).toBe(!parameters.leadFat.info.default);
  expect(treble).toHaveFocus();
  expect(history.redoLabel()).toBe('Change Treble');
});

test('a text field keeps Ctrl+Z for its own text', () => {
  parameters.lead.set(false, { history: true });
  const event = {
    key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false,
    target: { type: 'input' }, preventDefault: vi.fn(),
  } as unknown as KeyboardEvent;
  onHistoryKey(event);
  expect(history.canUndo()).toBe(true);
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(parameters.lead.get()).toBe(false);
});

test('the preset menu lists the presets, loads one, and marks it modified until the edit is undone', async () => {
  await render(<App />);
  const user = userEvent.setup();
  const list = presets.list();
  const pick = list[3]!;
  await user.click(button(`Preset menu: ${list[0]!.name}`));
  const menu = screen.getByRole('menu', { name: 'Presets' });
  for (const entry of list) expect(within(menu).getByRole('menuitem', { name: entry.name })).toBeDefined();
  await user.click(within(menu).getByRole('menuitem', { name: pick.name }));
  expect(button(`Preset menu: ${pick.name}`)).toBeDefined();
  expect(screen.getByText('04')).toBeDefined();
  expect(tip('Undo')).toBe(`Undo: Load ${pick.name}`);

  await user.click(screen.getByRole('togglebutton', { name: 'Rhythm Bright' }));
  expect(button(`Preset menu: ${pick.name}, modified`)).toBeDefined();
  await user.keyboard('{Control>}z{/Control}');
  expect(button(`Preset menu: ${pick.name}`)).toBeDefined();

  // Previous and next wrap around the list.
  await user.click(button('Previous preset'));
  expect(button(`Preset menu: ${list[2]!.name}`)).toBeDefined();
  for (let i = 0; i < list.length - 2; i++) await user.click(button('Next preset'));
  expect(button(`Preset menu: ${list[0]!.name}`)).toBeDefined();
});

test('A/B in the toolbar: B starts as A, each keeps its edits, and the copy button follows the side', async () => {
  await render(<App />);
  const user = userEvent.setup();
  const compare = screen.getByRole('radiogroup', { name: 'Compare A/B' });
  await user.click(screen.getByRole('togglebutton', { name: 'Lead Fat' }));
  await user.click(within(compare).getByRole('radio', { name: 'B' }));
  expect(state.compareSide.get()).toBe('b');
  expect(parameters.leadFat.get()).toBe(!parameters.leadFat.info.default);
  expect(button('Copy B to A')).toBeDefined();
  expect(screen.getByText('B → A')).toBeDefined();

  await user.click(screen.getByRole('togglebutton', { name: 'Lead Fat' }));
  await user.click(within(compare).getByRole('radio', { name: 'A' }));
  expect(parameters.leadFat.get()).toBe(!parameters.leadFat.info.default);
  await user.click(button('Copy A to B'));
  expect(tip('Undo')).toBe('Undo: Copy A to B');
  await user.click(within(compare).getByRole('radio', { name: 'B' }));
  expect(parameters.leadFat.get()).toBe(!parameters.leadFat.info.default);
  expect(tip('Undo')).toBe('Undo: Switch to B');
});

test('Gate follows the host, keyboard and Home', async () => {
  await render(<App />);
  const user = userEvent.setup();
  const dial = screen.getByRole('adjustable', { name: 'Gate' });

  testParameters.set('gate', -90);
  expect(screen.getByText('Off')).toBeDefined();
  expect(dial.accessibility.value?.text).toBe('Off');

  dial.focus();
  await user.keyboard('{ArrowUp}');
  expect(parameters.gate.get()).toBeCloseTo(-89.3);

  testParameters.set('gate', -90);
  await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
  expect(parameters.gate.get()).toBeCloseTo(-89.9);

  testParameters.set('gate', -89.9);
  expect(screen.getByText('-89.9 dB')).toBeDefined();
  expect(screen.getByRole('adjustable', { name: 'Gate' }).accessibility.value?.text).toBe('-89.9 dB');

  const beforeWheel = parameters.gate.get();
  await user.wheel(dial, { deltaY: -1 });
  expect(parameters.gate.get()).toBeGreaterThan(beforeWheel);

  await user.keyboard('{Home}');
  expect(parameters.gate.get()).toBe(-40);
  expect(dial.accessibility.value?.text).toBe('-40.0 dB');

  // Tab order: Input -> Gate -> Volume (light is not in tab order).
  screen.getByRole('adjustable', { name: 'Input' }).focus();
  await user.tab();
  expect(dial).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('adjustable', { name: 'Volume' })).toHaveFocus();
});

test('the gate light follows gain only while Gate is enabled', async () => {
  await render(<App />);
  const light = () => screen.getByRole('image', { name: /^Gate (open|closed|off)$/ });
  const bg = () => light().style.backgroundColor;

  // Before the first publication: dark, Gate closed.
  expect(light().accessibility.label).toBe('Gate closed');
  const darkColor = bg();
  expect(light().style.pointerEvents).toBe('none');

  publishStream('gateGain', 0);
  expect(light().accessibility.label).toBe('Gate closed');
  expect(bg()).toBe(darkColor);

  publishStream('gateGain', 0.5);
  expect(light().accessibility.label).toBe('Gate closed');
  expect(bg()).toBe(darkColor);

  publishStream('gateGain', 0.5001);
  expect(light().accessibility.label).toBe('Gate open');
  const litColor = bg();
  expect(litColor).not.toBe(darkColor);

  publishStream('gateGain', 1);
  expect(light().accessibility.label).toBe('Gate open');
  expect(bg()).toBe(litColor);

  // Off while gain is high: dark, Gate off.
  testParameters.set('gate', -90);
  expect(light().accessibility.label).toBe('Gate off');
  expect(bg()).toBe(darkColor);

  // Another high publication during Off stays dark.
  publishStream('gateGain', 0.9);
  expect(light().accessibility.label).toBe('Gate off');
  expect(bg()).toBe(darkColor);

  // Re-enabling uses the latest stream value.
  testParameters.set('gate', -40);
  expect(light().accessibility.label).toBe('Gate open');
  expect(bg()).toBe(litColor);

  publishStream('gateGain', 0.49);
  expect(light().accessibility.label).toBe('Gate closed');
  expect(bg()).toBe(darkColor);

  // Restoring an old document without Gate while mounted defaults Gate to -40
  // and keeps the indicator responsive to new gain publications.
  testParameters.set('gate', -20);
  testState.restore({ version: 1, schema: 1, parameters: { input: 3 }, state: {} });
  expect(screen.getByRole('adjustable', { name: 'Gate' }).accessibility.value?.text).toBe('-40.0 dB');
  expect(screen.getByRole('adjustable', { name: 'Input' }).accessibility.value?.text).toBe('3.0 dB');
  publishStream('gateGain', 0.8);
  expect(light().accessibility.label).toBe('Gate open');
});
