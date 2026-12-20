import { advanceTime, fireEvent, publishStream, render, screen, testParameters, testState, userEvent, within } from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import { parameters, type ParameterInfo } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { state } from 'soundor:state';
import type { KeyboardEvent } from 'soundor:ui';
import { expect, onTestFinished, test, vi } from 'vitest';
import { App } from '../app';
import { onHistoryKey } from '../shortcuts';
import { inputSides, type InputSide } from '../input-sides';

const inputSideRadio = (side: InputSide) => within(screen.getByRole('radiogroup', { name: 'Input side' })).getByRole('radio', { name: side === 'left' ? 'L' : 'R' });
const inputValues = (side: InputSide) => Object.values(inputSides[side]).map(parameter => parameter.get());
const inactiveExplanation = 'Right input is inactive until Double is on.';

test('Input starts on Left and switching sides is local', async () => {
  const editor = await render(<App />);
  const user = userEvent.setup();
  await user.click(pageRadio('Input'));
  const snapshot = () => ({ parameters: all.map(parameter => parameter.get()), preset: presets.getSnapshot(),
    other: state.compareOther.get(), compare: state.compareSide.get(), history: history.snapshot() });
  const before = snapshot();
  expect(inputSideRadio('left')).toBeChecked();
  await user.click(inputSideRadio('right'));
  expect(inputSideRadio('right')).toBeChecked();
  expect(screen.queryByRole('adjustable', { name: 'Boost Level', exact: true })).toBeNull();
  expect(screen.getByRole('adjustable', { name: 'Boost Level R', exact: true })).toBeDefined();
  await user.click(pageRadio('Amp')); await user.click(pageRadio('Input'));
  expect(inputSideRadio('right')).toBeChecked();
  expect(snapshot()).toEqual(before);
  await editor.unmount(); await render(<App />);
  await user.click(pageRadio('Input'));
  expect(inputSideRadio('left')).toBeChecked();
});

test('Right remains editable while Double is off', async () => {
  await render(<App />); const user = userEvent.setup();
  await user.click(pageRadio('Input'));
  fireEvent.accessibilityAction(inputSideRadio('right'), { actionName: 'activate' });
  expect(inputSideRadio('right')).toBeChecked();
  expect(inputSideRadio('right').accessibility.hint).toContain('Heard when Double is on');
  expect(inputSideRadio('right').accessibility.state?.disabled).not.toBe(true);
  expect(screen.getByText(inactiveExplanation)).toBeDefined();
  const dial = screen.getByRole('adjustable', { name: 'Boost Level R' });
  dial.focus(); await user.keyboard('{ArrowUp}'); await advanceTime(300);
  expect(parameters.rightBoostLevel.get()).toBeGreaterThan(12);
  const edited = parameters.rightBoostLevel.get();
  await user.click(screen.getByRole('togglebutton', { name: 'Double' }));
  expect(inputSideRadio('right')).toBeChecked();
  expect(parameters.rightBoostLevel.get()).toBe(edited);
});

test('the inactive explanation follows Double independently of selection', async () => {
  await render(<App />); const user = userEvent.setup();
  await user.click(pageRadio('Input'));
  for (const side of ['left', 'right'] as const) {
    await user.click(inputSideRadio(side));
    const slot = screen.getByText(inactiveExplanation).parent;
    const column = slot?.parent;
    expect(slot).toBeDefined();
    const slotHeight = slot?.style.height;
    expect(Number(slotHeight)).toBeGreaterThan(0);
    for (const double of [false, true, false]) {
      testParameters.set('double', double);
      expect(Boolean(screen.queryByText(inactiveExplanation))).toBe(!double);
      expect(slot?.parent).toBe(column);
      expect(slot?.style.height).toBe(slotHeight);
      const boost = screen.getByRole('togglebutton', { name: side === 'left' ? 'Input Boost' : 'Input Boost R', exact: true });
      expect(Number(boost.parent?.style.opacity ?? 1) < 1).toBe(side === 'right' && !double);
    }
  }
});

test('Input keyboard order includes selector and both copy actions', async () => {
  await render(<App />); const user = userEvent.setup();
  await user.click(pageRadio('Input')); pageRadio('Input').focus();
  await user.tab(); expect(inputSideRadio('left')).toHaveFocus();
  await user.keyboard('{End}'); expect(inputSideRadio('right')).toHaveFocus();
  await user.keyboard('{Home}'); expect(inputSideRadio('left')).toHaveFocus();
  await user.keyboard('{ArrowRight}'); expect(inputSideRadio('right')).toHaveFocus();
  const order = [['button', 'Copy L to R'], ['button', 'Copy R to L'], ['togglebutton', 'Input Boost R'],
    ['combobox', 'Boost Type R'], ['adjustable', 'Boost Level R'], ['togglebutton', 'Input EQ R'],
    ['radio', 'Peaking'], ['adjustable', 'EQ Frequency R'], ['adjustable', 'EQ Q R'], ['adjustable', 'EQ Gain R'],
    ['adjustable', 'Low Cut R'], ['adjustable', 'High Cut R'], ['adjustable', 'Definition R']] as const;
  for (const [role, name] of order) { await user.tab(); expect(screen.getByRole(role, { name, exact: true })).toHaveFocus(); }
  for (const [role, name] of order.slice(0, -1).reverse()) { await user.tab({ shift: true }); expect(screen.getByRole(role, { name, exact: true })).toHaveFocus(); }
  await user.tab({ shift: true }); expect(inputSideRadio('right')).toHaveFocus();
});

test('each Input control edits only the selected side', async () => {
  await render(<App />); const user = userEvent.setup(); await user.click(pageRadio('Input'));
  for (const side of ['left', 'right'] as const) {
    await user.click(inputSideRadio(side));
    const input = inputSides[side];
    const opposite: InputSide = side === 'left' ? 'right' : 'left';
    const before = inputValues(opposite);
    for (const parameter of [input.inputBoost, input.inEq]) {
      await user.click(screen.getByRole('togglebutton', { name: parameter.info.label, exact: true }));
      expect(parameter.get()).toBe(true);
    }
    await user.click(screen.getByRole('combobox', { name: input.boostType.info.label, exact: true }));
    await user.click(screen.getByRole('menuitem', { name: 'T808', exact: true }));
    expect(input.boostType.get()).toBe('t808');
    await user.click(within(screen.getByRole('radiogroup', { name: input.inEqType.info.label, exact: true })).getByRole('radio', { name: 'Low Shelf' }));
    expect(input.inEqType.get()).toBe('lowShelf');
    for (const parameter of [input.boostLevel, input.inEqFreq, input.inEqQ, input.inEqGain, input.inLowCut, input.inHighCut, input.definition]) {
      const dial = screen.getByRole('adjustable', { name: parameter.info.label, exact: true });
      const value = parameter.get(); dial.focus();
      await user.keyboard(parameter === input.inHighCut ? '{ArrowDown}' : '{ArrowUp}');
      await advanceTime(300); expect(parameter.get()).not.toBe(value);
      fireEvent.accessibilityAction(dial, { actionName: parameter === input.inHighCut ? 'increment' : 'decrement' });
      await advanceTime(300); expect(parameter.get()).toBeCloseTo(value, 2);
    }
    expect(inputValues(opposite)).toEqual(before);
    for (const from of ['left', 'right'] as const) {
      const source = inputValues(from);
      await user.click(screen.getByRole('button', { name: from === 'left' ? 'Copy L to R' : 'Copy R to L' }));
      expect(inputValues(from === 'left' ? 'right' : 'left')).toEqual(source);
      history.undo();
    }
  }
});

test('selected and hidden sides follow host automation', async () => {
  await render(<App />); const user = userEvent.setup(); await user.click(pageRadio('Input'));
  for (const side of ['left', 'right'] as const) {
    await user.click(inputSideRadio(side === 'left' ? 'right' : 'left'));
    await user.click(pageRadio('Amp'));
    const input = inputSides[side];
    for (const parameter of Object.values(input)) {
      const info = parameter.info;
      testParameters.set(info.id, side === 'right' && info.type !== 'boolean' && info.type !== 'choice'
        ? info.min + (info.max - info.min) * 0.37 : elsewhere(info));
    }
    await user.click(pageRadio('Input')); await user.click(inputSideRadio(side));
    for (const parameter of [input.boostLevel, input.inEqFreq, input.inEqQ, input.inEqGain, input.inLowCut, input.inHighCut, input.definition]) {
      expect(screen.getByRole('adjustable', { name: parameter.info.label, exact: true }).accessibility.value?.text).toBe(parameter.format(parameter.get()));
    }
    expect(screen.getByRole('togglebutton', { name: input.inputBoost.info.label, exact: true })).toBeChecked();
    expect(screen.getByRole('togglebutton', { name: input.inEq.info.label, exact: true })).toBeChecked();
    expect(history.canUndo()).toBe(false);
  }
});

test('presets A/B Reset and undo refresh the selected Input', async () => {
  await render(<App />); const user = userEvent.setup(); await user.click(pageRadio('Input')); await user.click(inputSideRadio('right'));
  testParameters.set('rightBoostLevel', 19); testParameters.set('boostLevel', 4);
  await user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(inputSideRadio('right')).toBeChecked();
  expect(parameters.rightBoostLevel.get()).toBe(12);
  history.undo(); expect(parameters.rightBoostLevel.get()).toBe(19); expect(parameters.boostLevel.get()).toBe(4);
  await user.click(within(screen.getByRole('radiogroup', { name: 'Compare A/B' })).getByRole('radio', { name: 'B' }));
  expect(inputSideRadio('right')).toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Next preset' }));
  expect(inputSideRadio('right')).toBeChecked();
  expect(screen.getByRole('adjustable', { name: 'Boost Level R' }).accessibility.value?.text).toBe(parameters.rightBoostLevel.format(parameters.rightBoostLevel.get()));
});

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
    ['Input Boost', async () => {
      await user.click(within(screen.getByRole('radiogroup', { name: 'Lower panel' })).getByRole('radio', { name: 'Input' }));
      await user.click(screen.getByRole('togglebutton', { name: 'Input Boost' }));
    }],
    ['Boost Type', async () => {
      await user.click(screen.getByRole('combobox', { name: 'Boost Type' }));
      await user.click(within(screen.getByRole('menu', { name: 'Boost Type' })).getByRole('menuitem', { name: 'T808' }));
    }],
    ['Boost Level', async () => {
      screen.getByRole('adjustable', { name: 'Boost Level' }).focus();
      await user.keyboard('{ArrowUp}{ArrowUp}');
    }],
    ['Input EQ', () => user.click(screen.getByRole('togglebutton', { name: 'Input EQ' }))],
    ['EQ Type', () => user.click(within(screen.getByRole('radiogroup', { name: 'EQ Type' })).getByRole('radio', { name: 'Low Shelf' }))],
    ['EQ Frequency', async () => {
      screen.getByRole('adjustable', { name: 'EQ Frequency' }).focus();
      await user.keyboard('{ArrowUp}{ArrowUp}');
    }],
    ['EQ Q', async () => {
      screen.getByRole('adjustable', { name: 'EQ Q' }).focus();
      await user.keyboard('{ArrowUp}');
    }],
    ['EQ Gain', async () => {
      screen.getByRole('adjustable', { name: 'EQ Gain' }).focus();
      await user.keyboard('{ArrowUp}');
    }],
    ['Low Cut', async () => {
      screen.getByRole('adjustable', { name: 'Low Cut' }).focus();
      await user.keyboard('{ArrowUp}');
    }],
    ['High Cut', async () => {
      screen.getByRole('adjustable', { name: 'High Cut' }).focus();
      await user.keyboard('{ArrowDown}');
    }],
    ['Definition', async () => {
      screen.getByRole('adjustable', { name: 'Definition' }).focus();
      await user.keyboard('{ArrowUp}');
    }],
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

const lowerPanel = () => screen.getByRole('radiogroup', { name: 'Lower panel' });
const pageRadio = (name: 'Amp' | 'Input') => within(lowerPanel()).getByRole('radio', { name });

function pageSvg(name: 'Amp' | 'Input') {
  const icons = pageRadio(name).children.filter(node => node.type === 'svg');
  expect(icons).toHaveLength(1);
  return icons[0]!;
}

// Soundor retains SVG geometry as float32 in both renderers.
function retainedSvg(value: unknown): unknown {
  if (typeof value === 'number') return Math.fround(value);
  if (Array.isArray(value)) return value.map(retainedSvg);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, retainedSvg(child)]));
  return value;
}

// Transcribed from the owner's approved SVG literals, independently of production artwork.
const approvedAmpShapes = [
  { type: 'path', d: 'M3 2V22', presentation: { strokeWidth: 1.4 } },
  { type: 'rect', x: 1.3, y: 3.3, width: 3.4, height: 2.6, rx: 0.8, presentation: { fill: 'currentColor', stroke: 'none' } },
  { type: 'path', d: 'M7.5 2V22', presentation: { strokeWidth: 1.4 } },
  { type: 'rect', x: 5.8, y: 11.1, width: 3.4, height: 2.6, rx: 0.8, presentation: { fill: 'currentColor', stroke: 'none' } },
  { type: 'path', d: 'M12 2V22', presentation: { strokeWidth: 1.4 } },
  { type: 'rect', x: 10.3, y: 17.1, width: 3.4, height: 2.6, rx: 0.8, presentation: { fill: 'currentColor', stroke: 'none' } },
  { type: 'path', d: 'M16.5 2V22', presentation: { strokeWidth: 1.4 } },
  { type: 'rect', x: 14.8, y: 15.1, width: 3.4, height: 2.6, rx: 0.8, presentation: { fill: 'currentColor', stroke: 'none' } },
  { type: 'path', d: 'M21 2V22', presentation: { strokeWidth: 1.4 } },
  { type: 'rect', x: 19.3, y: 5.1, width: 3.4, height: 2.6, rx: 0.8, presentation: { fill: 'currentColor', stroke: 'none' } },
];
const approvedPlugShapes = [
  { type: 'path', d: 'M-1.2 -7.6V-8.4L0 -9.6L1.2 -8.4V-7.6Z' },
  { type: 'rect', x: -1.5, y: -7.6, width: 3, height: 0.8, presentation: { fill: 'currentColor', stroke: 'none' } },
  { type: 'path', d: 'M-0.75 -6.8V-1.8M0.75 -6.8V-1.8' },
  { type: 'path', d: 'M-1.9 -1.8H1.9V4.4L1 5.8H-1L-1.9 4.4Z' },
  { type: 'path', d: 'M-1.9 0.1H1.9' },
];
const approvedCable = 'M7.4 13.6L5.2 15.8a3.2 3.2 0 0 0 4.52 4.52L16.8 13.2a2.4 2.4 0 0 1 3.4 3.4L14.6 22.2';

test('Amp shows the approved five-band EQ above its caption', async () => {
  await render(<App />);
  expect(pageSvg('Amp').svgScene?.children).toEqual(retainedSvg(approvedAmpShapes));
  expect(pageRadio('Amp').children.map(node => node.type)).toEqual(['svg', 'text']);
  expect(pageRadio('Amp').style).toMatchObject({ height: 56, alignItems: 'center', justifyContent: 'center', gap: 4 });
});

test('Input shows the approved diagonal mono guitar plug and looped cable', async () => {
  await render(<App />);
  const shapes = pageSvg('Input').svgScene?.children;
  expect(shapes).toHaveLength(2);
  const group = shapes![0]!;
  expect(group.type).toBe('g');
  if (group.type !== 'g') throw new Error('Missing plug group');
  expect(group.children).toEqual(retainedSvg(approvedPlugShapes));
  const matrix = group.presentation?.transform;
  expect(matrix).toHaveLength(6);
  [Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, 11.5, 9.5].forEach((value, index) => expect(matrix![index]).toBeCloseTo(value, 6));
  expect(shapes![1]).toEqual({ type: 'path', d: approvedCable });
});

test('page icons keep their approved presentation and follow selection', async () => {
  await render(<App />); const user = userEvent.setup();
  for (const selected of ['Amp', 'Input', 'Amp'] as const) {
    await user.click(pageRadio(selected));
    for (const page of ['Amp', 'Input'] as const) {
      const icon = pageSvg(page), color = selected === page ? '#f0f2ea' : '#485047';
      expect(icon.style).toMatchObject({ width: 20, height: 20 });
      expect(icon.svgScene).toMatchObject({ viewBox: [0, 0, 24, 24], presentation: {
        color, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
      } });
      expect(pageRadio(page).children.find(node => node.type === 'text')?.style).toMatchObject({ color, fontSize: 12, fontWeight: 'bold' });
      expect(icon.accessibility.accessible).toBe(false);
    }
    expect(pageSvg('Amp').svgScene?.children).toEqual(retainedSvg(approvedAmpShapes));
  }
});

test('the Amp icon remains the approved default EQ drawing', async () => {
  await render(<App />); const user = userEvent.setup();
  for (const id of ['eq80', 'eq240', 'eq750', 'eq2200', 'eq6600']) testParameters.set(id, -10);
  expect(pageSvg('Amp').svgScene?.children).toEqual(retainedSvg(approvedAmpShapes));
  await user.click(button('Next preset'));
  expect(pageSvg('Amp').svgScene?.children).toEqual(retainedSvg(approvedAmpShapes));
});

test('Lower panel has exactly two radios and one Tab stop', async () => {
  await render(<App />); const user = userEvent.setup();
  expect(within(lowerPanel()).getAllByRole('radio')).toHaveLength(2);
  expect(within(lowerPanel()).queryAllByRole('image')).toHaveLength(0);
  expect(within(lowerPanel()).queryAllByRole('button')).toHaveLength(0);
  for (const page of ['Amp', 'Input'] as const) {
    expect(pageSvg(page).accessibility.accessible).toBe(false);
    await user.click(pageRadio(page));
    expect([pageRadio('Amp'), pageRadio('Input')].filter(node => node.tabStop)).toEqual([pageRadio(page)]);
    screen.getByRole('adjustable', { name: 'Output' }).focus(); await user.tab();
    expect(pageRadio(page)).toHaveFocus();
    if (page === 'Input') {
      await user.tab(); expect(inputSideRadio('left')).toHaveFocus();
      await user.tab({ shift: true }); expect(pageRadio('Input')).toHaveFocus();
    }
  }
});

test('arrows wrap and Home and End select and focus', async () => {
  await render(<App />); const user = userEvent.setup();
  for (const from of ['Amp', 'Input'] as const) for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']) {
    await user.click(pageRadio(from)); pageRadio(from).focus();
    const next = key === 'Home' ? 'Amp' : key === 'End' ? 'Input' : from === 'Amp' ? 'Input' : 'Amp';
    const event = fireEvent.keyDown(pageRadio(from), { key });
    expect(event.defaultPrevented).toBe(true);
    expect(pageRadio(next)).toBeChecked(); expect(pageRadio(next)).toHaveFocus();
    expect(Boolean(screen.queryByRole('adjustable', { name: 'EQ 80' }))).toBe(next === 'Amp');
  }
  await user.click(pageRadio('Input')); inputSideRadio('left').focus(); await user.keyboard('{ArrowRight}');
  expect(inputSideRadio('right')).toHaveFocus(); expect(pageRadio('Input')).toBeChecked();
});

test('pointer keyboard and accessibility activation share selection', async () => {
  await render(<App />); const user = userEvent.setup();
  for (const next of ['Input', 'Amp'] as const) for (const method of ['icon', 'face', 'Enter', ' ', 'activate']) {
    await user.click(pageRadio(next === 'Amp' ? 'Input' : 'Amp'));
    const radio = pageRadio(next); radio.focus();
    if (method === 'icon') await user.click(pageSvg(next));
    else if (method === 'face') await user.click(radio);
    else if (method === 'activate') await user.accessibilityAction(radio, 'activate');
    else await user.keyboard(method === ' ' ? ' ' : '{Enter}');
    expect(radio).toBeChecked(); expect(radio).toHaveFocus();
    expect(within(lowerPanel()).getAllByRole('radio', { checked: true })).toHaveLength(1);
    expect(radio.accessibility.actions?.filter(action => action.name === 'activate')).toHaveLength(1);
  }
  expect(history.canUndo()).toBe(false);
});

test('unhandled keys and page changes preserve the amp', async () => {
  const view = await render(<App />); const user = userEvent.setup();
  const values = all.map(parameter => parameter.get()), snapshot = history.snapshot(), other = state.compareOther.get();
  for (const key of ['a', 'PageDown', 'F2']) expect(fireEvent.keyDown(pageRadio('Amp'), { key }).defaultPrevented).toBe(false);
  await user.click(pageRadio('Amp')); await user.click(pageRadio('Input'));
  await user.click(inputSideRadio('right')); await user.click(pageRadio('Amp')); await user.click(pageRadio('Input'));
  expect(inputSideRadio('right')).toBeChecked();
  expect(all.map(parameter => parameter.get())).toEqual(values); expect(history.snapshot()).toEqual(snapshot);
  expect(state.compareOther.get()).toEqual(other);
  await user.click(pageRadio('Amp'));
  await user.click(screen.getByRole('togglebutton', { name: 'Lead' }));
  pageRadio('Amp').focus(); await user.keyboard('{Control>}z{/Control}');
  expect(parameters.lead.get()).toBe(parameters.lead.info.default);
  await view.unmount(); await render(<App />); expect(pageRadio('Amp')).toBeChecked();
});

test('the lower panel starts on Amp and shows one page at a time', async () => {
  await render(<App />);
  const user = userEvent.setup();

  expect(pageRadio('Amp').accessibility.state?.checked).toBe(true);
  expect(pageRadio('Input').accessibility.state?.checked).toBe(false);
  expect(screen.getByRole('togglebutton', { name: 'Lead' })).toBeDefined();
  expect(screen.getByRole('adjustable', { name: 'EQ 80' })).toBeDefined();
  expect(screen.queryByRole('togglebutton', { name: 'Input Boost' })).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Boost Type' })).toBeNull();
  expect(screen.queryByRole('adjustable', { name: 'Boost Level' })).toBeNull();

  await user.click(pageRadio('Input'));
  expect(pageRadio('Input').accessibility.state?.checked).toBe(true);
  expect(pageRadio('Amp').accessibility.state?.checked).toBe(false);
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' })).toBeDefined();
  expect(screen.getByRole('combobox', { name: 'Boost Type' })).toBeDefined();
  expect(screen.getByRole('adjustable', { name: 'Boost Level' })).toBeDefined();
  expect(screen.queryByRole('togglebutton', { name: 'Lead' })).toBeNull();
  expect(screen.queryByRole('adjustable', { name: 'EQ 80' })).toBeNull();

  await user.click(pageRadio('Amp'));
  expect(pageRadio('Amp').accessibility.state?.checked).toBe(true);
  expect(screen.getByRole('togglebutton', { name: 'Lead' })).toBeDefined();
  expect(screen.queryByRole('togglebutton', { name: 'Input Boost' })).toBeNull();
});

test('page changes do not edit the amp or its history', async () => {
  const first = await render(<App />);
  const user = userEvent.setup();
  const snapshot = () => ({
    values: all.map(parameter => parameter.get()),
    compareSide: state.compareSide.get(),
    compareOther: state.compareOther.get(),
    preset: presets.getSnapshot(),
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
  });
  const before = snapshot();

  await user.click(pageRadio('Input'));
  await user.click(pageRadio('Input'));
  pageRadio('Input').focus();
  await user.keyboard('{ArrowUp}');
  expect(pageRadio('Amp').accessibility.state?.checked).toBe(true);
  await user.keyboard('{ArrowDown}');
  expect(pageRadio('Input').accessibility.state?.checked).toBe(true);
  expect(snapshot()).toEqual(before);

  // Remounting an editor starts on Amp.
  await first.unmount();
  await render(<App />);
  expect(pageRadio('Amp').accessibility.state?.checked).toBe(true);
});

test('Input exposes the boost switch, five types and dB level', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await user.click(pageRadio('Input'));

  const toggle = screen.getByRole('togglebutton', { name: 'Input Boost' });
  const combo = screen.getByRole('combobox', { name: 'Boost Type' });
  const level = screen.getByRole('adjustable', { name: 'Boost Level' });
  expect(toggle.accessibility.state?.checked).toBe(false);
  expect(combo.accessibility.value?.text).toBe('Neutral');
  expect(level.accessibility.value?.text).toBe('12.0 dB');

  const expected = [
    ['neutral', 'Neutral'],
    ['t808', 'T808'],
    ['superOd', 'Super OD'],
    ['acBoost', 'AC Boost'],
    ['trebleBoost', 'Treble Boost'],
  ] as const;

  await user.click(combo);
  const menu = screen.getByRole('menu', { name: 'Boost Type' });
  const items = within(menu).getAllByRole('menuitem');
  expect(items.map(item => item.accessibility.label)).toEqual(expected.map(([, label]) => label));
  await user.keyboard('{Escape}');

  for (const [value, label] of expected) {
    await user.click(combo);
    await user.click(within(screen.getByRole('menu', { name: 'Boost Type' })).getByRole('menuitem', { name: label }));
    expect(parameters.boostType.get()).toBe(value);
    expect(combo.accessibility.value?.text).toBe(label);
  }

  await user.click(toggle);
  expect(parameters.inputBoost.get()).toBe(true);
  expect(toggle.accessibility.state?.checked).toBe(true);
});

test('the boost can be set while off and follows automation while hidden', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await user.click(pageRadio('Input'));

  // Editable while off.
  expect(parameters.inputBoost.get()).toBe(false);
  await user.click(screen.getByRole('combobox', { name: 'Boost Type' }));
  await user.click(within(screen.getByRole('menu', { name: 'Boost Type' })).getByRole('menuitem', { name: 'T808' }));
  const level = screen.getByRole('adjustable', { name: 'Boost Level' });
  level.focus();
  await user.keyboard('{ArrowUp}');
  expect(parameters.inputBoost.get()).toBe(false);
  expect(parameters.boostType.get()).toBe('t808');
  expect(parameters.boostLevel.get()).toBeGreaterThan(12);

  await user.click(screen.getByRole('togglebutton', { name: 'Input Boost' }));
  expect(parameters.inputBoost.get()).toBe(true);

  // Automate while Input is unmounted, then return.
  await user.click(pageRadio('Amp'));
  testParameters.set('inputBoost', false);
  testParameters.set('boostType', 'acBoost');
  testParameters.set('boostLevel', 17.3);

  await user.click(pageRadio('Input'));
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' }).accessibility.state?.checked).toBe(false);
  expect(screen.getByRole('combobox', { name: 'Boost Type' }).accessibility.value?.text).toBe('AC Boost');
  expect(screen.getByRole('adjustable', { name: 'Boost Level' }).accessibility.value?.text).toBe('17.3 dB');
});

test('the boost list cancels without changing the type', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await user.click(pageRadio('Input'));

  const combo = screen.getByRole('combobox', { name: 'Boost Type' });
  combo.focus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('menu', { name: 'Boost Type' })).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu', { name: 'Boost Type' })).toBeNull();
  expect(combo).toHaveFocus();
  expect(parameters.boostType.get()).toBe('neutral');
  expect(history.canUndo()).toBe(false);

  // Choosing the already-selected option creates no history entry.
  await user.click(combo);
  await user.click(within(screen.getByRole('menu', { name: 'Boost Type' })).getByRole('menuitem', { name: 'Neutral' }));
  expect(parameters.boostType.get()).toBe('neutral');
  expect(history.canUndo()).toBe(false);
});

test('the lower panel supports keyboard navigation and level reset', async () => {
  await render(<App />);
  const user = userEvent.setup();

  // Tab from Output reaches the Lower panel selector.
  screen.getByRole('adjustable', { name: 'Output' }).focus();
  await user.tab();
  expect(pageRadio('Amp')).toHaveFocus();

  // ArrowDown moves to Input and keeps focus on the mounted radio.
  await user.keyboard('{ArrowDown}');
  expect(pageRadio('Input')).toHaveFocus();
  expect(pageRadio('Input').accessibility.state?.checked).toBe(true);

  await user.tab();
  expect(inputSideRadio('left')).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Copy L to R' })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Copy R to L' })).toHaveFocus();
  // Continue through the existing Boost controls.
  await user.tab();
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(parameters.inputBoost.get()).toBe(true);

  await user.tab();
  expect(screen.getByRole('combobox', { name: 'Boost Type' })).toHaveFocus();
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
  expect(parameters.boostType.get()).toBe('t808');

  await user.tab();
  const level = screen.getByRole('adjustable', { name: 'Boost Level' });
  expect(level).toHaveFocus();
  await user.keyboard('{ArrowUp}{ArrowUp}');
  expect(parameters.boostLevel.get()).toBeGreaterThan(12);
  await user.keyboard('{Home}');
  expect(parameters.boostLevel.get()).toBe(12);
  expect(level.accessibility.value?.text).toBe('12.0 dB');

  // Switching back to Amp keeps focus on the Amp radio.
  pageRadio('Input').focus();
  await user.keyboard('{ArrowUp}');
  expect(pageRadio('Amp')).toHaveFocus();
});

test('boost edits are individually undoable and a level gesture is one edit', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />);
  const user = userEvent.setup();
  await user.click(pageRadio('Input'));

  await user.click(screen.getByRole('togglebutton', { name: 'Input Boost' }));
  expect(history.undoLabel()).toBe('Change Input Boost');

  await user.click(screen.getByRole('combobox', { name: 'Boost Type' }));
  await user.click(within(screen.getByRole('menu', { name: 'Boost Type' })).getByRole('menuitem', { name: 'Super OD' }));
  expect(history.undoLabel()).toBe('Change Boost Type');

  const level = screen.getByRole('adjustable', { name: 'Boost Level' });
  level.focus();
  await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
  await advanceTime(300);
  const raised = parameters.boostLevel.get();
  expect(raised).toBeGreaterThan(12);
  expect(history.undoLabel()).toBe('Change Boost Level');

  await user.keyboard('{Home}');
  await advanceTime(300);
  expect(parameters.boostLevel.get()).toBe(12);
  expect(history.undoLabel()).toBe('Change Boost Level');

  // Undo walks back through each edit one by one.
  history.undo();
  expect(parameters.boostLevel.get()).toBe(raised);
  history.undo();
  expect(parameters.boostLevel.get()).toBe(12);
  history.undo();
  expect(parameters.boostType.get()).toBe('neutral');
  history.undo();
  expect(parameters.inputBoost.get()).toBe(false);
  expect(history.canUndo()).toBe(false);

  // Redo replays them cleanly.
  history.redo();
  expect(parameters.inputBoost.get()).toBe(true);
  history.redo();
  expect(parameters.boostType.get()).toBe('superOd');
  history.redo();
  expect(parameters.boostLevel.get()).toBe(raised);
  history.redo();
  expect(parameters.boostLevel.get()).toBe(12);

  // Leaving the Input page mid-edit does not leave an open gesture blocking later edits/undo.
  level.focus();
  await user.keyboard('{ArrowUp}');
  const nudged = parameters.boostLevel.get();
  await user.click(pageRadio('Amp'));
  await advanceTime(300);
  await user.click(pageRadio('Input'));
  await user.click(screen.getByRole('togglebutton', { name: 'Input Boost' }));
  expect(history.undoLabel()).toBe('Change Input Boost');
  history.undo();
  expect(parameters.inputBoost.get()).toBe(true);
  expect(parameters.boostLevel.get()).toBe(nudged);
});

test('the Input page follows presets A/B and Reset', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await user.click(pageRadio('Input'));

  const compare = screen.getByRole('radiogroup', { name: 'Compare A/B' });
  await user.click(screen.getByRole('togglebutton', { name: 'Input Boost' }));
  await user.click(screen.getByRole('combobox', { name: 'Boost Type' }));
  await user.click(within(screen.getByRole('menu', { name: 'Boost Type' })).getByRole('menuitem', { name: 'T808' }));
  testParameters.set('boostLevel', 17.3);

  await user.click(within(compare).getByRole('radio', { name: 'B' }));
  await user.click(screen.getByRole('togglebutton', { name: 'Input Boost' }));
  await user.click(screen.getByRole('combobox', { name: 'Boost Type' }));
  await user.click(within(screen.getByRole('menu', { name: 'Boost Type' })).getByRole('menuitem', { name: 'Treble Boost' }));
  testParameters.set('boostLevel', 0);

  await user.click(within(compare).getByRole('radio', { name: 'A' }));
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' }).accessibility.state?.checked).toBe(true);
  expect(screen.getByRole('combobox', { name: 'Boost Type' }).accessibility.value?.text).toBe('T808');
  expect(screen.getByRole('adjustable', { name: 'Boost Level' }).accessibility.value?.text).toBe('17.3 dB');

  await user.click(button('Copy A to B'));
  await user.click(within(compare).getByRole('radio', { name: 'B' }));
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' }).accessibility.state?.checked).toBe(true);
  expect(screen.getByRole('combobox', { name: 'Boost Type' }).accessibility.value?.text).toBe('T808');
  expect(screen.getByRole('adjustable', { name: 'Boost Level' }).accessibility.value?.text).toBe('17.3 dB');

  // Undo switch and copy: B returns to Off / Treble Boost / 0.0 dB.
  await user.click(button('Undo'));
  await user.click(button('Undo'));
  await user.click(within(compare).getByRole('radio', { name: 'B' }));
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' }).accessibility.state?.checked).toBe(false);
  expect(screen.getByRole('combobox', { name: 'Boost Type' }).accessibility.value?.text).toBe('Treble Boost');
  expect(screen.getByRole('adjustable', { name: 'Boost Level' }).accessibility.value?.text).toBe('0.0 dB');

  // Loading a factory preset restores Off / Neutral / 12.0 dB.
  await user.click(button('Next preset'));
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' }).accessibility.state?.checked).toBe(false);
  expect(screen.getByRole('combobox', { name: 'Boost Type' }).accessibility.value?.text).toBe('Neutral');
  expect(screen.getByRole('adjustable', { name: 'Boost Level' }).accessibility.value?.text).toBe('12.0 dB');

  // Reset restores Off / Neutral / 12.0 dB as well.
  await user.click(screen.getByRole('togglebutton', { name: 'Input Boost' }));
  testParameters.set('boostLevel', 22);
  await user.click(button('Reset'));
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' }).accessibility.state?.checked).toBe(false);
  expect(screen.getByRole('combobox', { name: 'Boost Type' }).accessibility.value?.text).toBe('Neutral');
  expect(screen.getByRole('adjustable', { name: 'Boost Level' }).accessibility.value?.text).toBe('12.0 dB');
});
